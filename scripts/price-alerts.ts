// "Avise-me se o preco baixar": processa PriceAlert (email+productId).
// Migracao one-shot: Subscriber.productId legado -> PriceAlert.
// Para cada alerta:
//   - baseline = preco vigente na data da inscricao (PriceHistory
//     mais proximo anterior a createdAt; fallback = preco atual,
//     nesse caso nunca alerta)
//   - preco atual < baseline * (1 - DROP_MIN)  -> dispara email e
//     reseta baseline p/ o preco atual
//   - preco subiu -> baseline acompanha o preco atual (re-arma)
// Estado por alerta em ScriptState key `pal:{priceAlertId}`.
// Roda via cron diario (ver scripts/price-alerts-cron.sh).
//
// Env:
//   PRICE_ALERTS_DROP_MIN  queda minima p/ alertar (default 0.02 = 2%)

import { prisma } from "../src/lib/db";
import { formatPrice } from "../src/lib/format";
import { siteUrl } from "../src/lib/site";

const DROP_MIN = Number(process.env.PRICE_ALERTS_DROP_MIN ?? 0.02);
const SITE = siteUrl();
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM =
  process.env.RESEND_FROM ?? "Ofertaço Radar <kit@ofertacoradar.com.br>";

type Sub = {
  id: number;
  email: string;
  productId: number;
  targetPrice: number | null;
  createdAt: Date;
};

type PalState = { baseline: number; at: string };

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      c
    ]!,
  );
}

async function priceAt(productId: number, when: Date): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ price: number }[]>`
    SELECT price FROM "ofertacoradar"."PriceHistory"
    WHERE "productId" = ${productId} AND "recordedAt" <= ${when}
    ORDER BY "recordedAt" DESC, id DESC LIMIT 1
  `;
  return rows[0]?.price ?? null;
}

async function getState(id: number): Promise<PalState | null> {
  const row = await prisma.scriptState.findUnique({
    where: { key: `pal:${id}` },
  });
  const v = row?.value as PalState | null;
  return v && typeof v.baseline === "number" ? v : null;
}

async function setState(id: number, baseline: number) {
  const value = { baseline, at: new Date().toISOString() };
  await prisma.scriptState.upsert({
    where: { key: `pal:${id}` },
    create: { key: `pal:${id}`, value },
    update: { value },
  });
}

// Modo preco-alvo: dispara UMA vez quando o preco atinge o valor
// pedido e apaga o alerta (cumprido). Template separado — a mensagem
// e "chegou no preco que voce queria", nao "caiu X%".
async function sendTargetEmails(
  product: {
    id: number;
    title: string;
    imageUrl: string | null;
    merchant: string | null;
    currency: string;
  },
  price: number,
  target: number,
  emails: string[],
) {
  if (!RESEND_API_KEY) {
    console.log(
      `[price-alerts] sem RESEND_API_KEY — nao envia p/ ${emails.length} email(s) do produto ${product.id}`,
    );
    return;
  }
  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px">
    <h2 style="margin:0 0 4px">🎯 Chegou no preço que você queria!</h2>
    <p style="color:#52525b;margin:0 0 16px">Um produto que você pediu para acompanhar atingiu o preço-alvo:</p>
    <a href="${SITE}/produto/${product.id}" style="display:block;text-decoration:none;color:inherit;border:1px solid #e4e4e7;border-radius:12px;padding:12px;margin:0 0 16px">
      <table role="presentation" width="100%"><tr>
        <td width="90" style="vertical-align:top"><img src="${esc(product.imageUrl ?? "")}" width="80" height="80" alt="" style="border-radius:8px;object-fit:cover" /></td>
        <td style="vertical-align:top;padding-left:10px">
          <div style="font-size:14px;font-weight:600;line-height:1.35">${esc(product.title)}</div>
          <div style="margin-top:4px"><span style="color:#a1a1aa">alvo</span>
          <strong style="color:#059669;font-size:16px;margin-left:6px">${formatPrice(target, product.currency)}</strong>
          <span style="color:#a1a1aa;margin-left:8px">agora por</span>
          <strong style="color:#059669;font-size:16px;margin-left:4px">${formatPrice(price, product.currency)}</strong></div>
          ${product.merchant ? `<div style="font-size:11px;color:#a1a1aa;margin-top:2px">${esc(product.merchant)}</div>` : ""}
        </td>
      </tr></table>
    </a>
    <a href="${SITE}/produto/${product.id}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px;font-weight:700;font-size:14px">Aproveitar oferta</a>
    <p style="color:#a1a1aa;font-size:12px;margin-top:24px">Você recebeu este e-mail porque pediu para ser avisado sobre quedas de preço em ofertacoradar.com.br.<br/>
    <a href="${SITE}/api/unsubscribe?email=${encodeURIComponent(emails[0])}" style="color:#a1a1aa">Descadastrar</a></p>
  </div>`;

  for (let i = 0; i < emails.length; i += 50) {
    const batch = emails.slice(i, i + 50);
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: batch,
        subject: `🎯 Preço-alvo atingido: ${product.title.slice(0, 55)}`,
        html,
      }),
    });
    if (!r.ok) {
      console.error(
        `[price-alerts] Resend falhou (${r.status}):`,
        (await r.text()).slice(0, 200),
      );
    }
  }
}

async function sendDropEmails(
  product: {
    id: number;
    title: string;
    imageUrl: string | null;
    oldPrice: number | null;
    merchant: string | null;
    currency: string;
  },
  price: number,
  baseline: number,
  emails: string[],
) {
  if (!RESEND_API_KEY) {
    console.log(
      `[price-alerts] sem RESEND_API_KEY — nao envia p/ ${emails.length} email(s) do produto ${product.id}`,
    );
    return;
  }
  const dropPct = Math.round(((baseline - price) / baseline) * 100);
  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px">
    <h2 style="margin:0 0 4px">📉 O preço baixou!</h2>
    <p style="color:#52525b;margin:0 0 16px">Um produto que você pediu para acompanhar caiu de preço:</p>
    <a href="${SITE}/produto/${product.id}" style="display:block;text-decoration:none;color:inherit;border:1px solid #e4e4e7;border-radius:12px;padding:12px;margin:0 0 16px">
      <table role="presentation" width="100%"><tr>
        <td width="90" style="vertical-align:top"><img src="${esc(product.imageUrl ?? "")}" width="80" height="80" alt="" style="border-radius:8px;object-fit:cover" /></td>
        <td style="vertical-align:top;padding-left:10px">
          <div style="font-size:14px;font-weight:600;line-height:1.35">${esc(product.title)}</div>
          <div style="margin-top:4px"><span style="color:#a1a1aa;text-decoration:line-through;font-size:13px">${formatPrice(baseline, product.currency)}</span>
          <strong style="color:#059669;font-size:16px;margin-left:6px">${formatPrice(price, product.currency)}</strong>
          <b style="color:#dc2626;font-size:13px;margin-left:6px">-${dropPct}%</b></div>
          ${product.merchant ? `<div style="font-size:11px;color:#a1a1aa;margin-top:2px">${esc(product.merchant)}</div>` : ""}
        </td>
      </tr></table>
    </a>
    <a href="${SITE}/produto/${product.id}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px;font-weight:700;font-size:14px">Aproveitar oferta</a>
    <p style="color:#a1a1aa;font-size:12px;margin-top:24px">Você recebeu este e-mail porque pediu para ser avisado sobre quedas de preço em ofertacoradar.com.br.<br/>
    <a href="${SITE}/api/unsubscribe?email=${encodeURIComponent(emails[0])}" style="color:#a1a1aa">Descadastrar</a></p>
  </div>`;

  for (let i = 0; i < emails.length; i += 50) {
    const batch = emails.slice(i, i + 50);
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: batch,
        subject: `📉 Preço baixou: ${product.title.slice(0, 60)}`,
        html,
      }),
    });
    if (!r.ok) {
      console.error(
        `[price-alerts] Resend falhou (${r.status}):`,
        (await r.text()).slice(0, 200),
      );
    }
  }
}

async function main() {
  // Migracao one-shot: quem se inscreveu antes do PriceAlert existir
  // esta em Subscriber.productId — copia p/ a tabela nova (idempotente
  // via skipDuplicates) e limpa o campo legado.
  const legacy = await prisma.subscriber.findMany({
    where: { productId: { not: null } },
    select: { email: true, productId: true, createdAt: true },
  });
  if (legacy.length) {
    await prisma.priceAlert.createMany({
      data: legacy.map((s) => ({
        email: s.email,
        productId: s.productId!,
        createdAt: s.createdAt,
      })),
      skipDuplicates: true,
    });
    await prisma.subscriber.updateMany({
      where: { productId: { not: null } },
      data: { productId: null },
    });
    console.log(`[price-alerts] migrados ${legacy.length} alerta(s) legado(s)`);
  }

  const subs = (await prisma.priceAlert.findMany({
    select: {
      id: true, email: true, productId: true,
      targetPrice: true, createdAt: true,
    },
  })) as Sub[];
  console.log(`[price-alerts] ${subs.length} alerta(s) de produto`);
  if (!subs.length) return;

  // agrupa por produto — estado e checado 1x por produto; o email
  // sai por inscrito (link de descadastro e individual). Sequencial
  // de proposito: volume baixo e Resend free tem teto de req/s.
  const byProduct = new Map<number, Sub[]>();
  for (const s of subs) {
    const g = byProduct.get(s.productId) ?? [];
    g.push(s);
    byProduct.set(s.productId, g);
  }

  let sent = 0;
  let alertedProducts = 0;
  for (const [productId, group] of byProduct) {
    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true, title: true, imageUrl: true, price: true,
        oldPrice: true, merchant: true, currency: true, active: true,
      },
    });
    // produto sumiu/inativo/preco zerado: limpa estado p/ nao alertar depois
    if (!product || !product.active || product.price == null || product.price <= 0) {
      await Promise.all(group.map((s) => setState(s.id, 0).catch(() => {})));
      continue;
    }

    for (const s of group) {
      try {
        // Modo preco-alvo: dispara uma vez e apaga o alerta.
        if (s.targetPrice != null && s.targetPrice > 0) {
          if (product.price <= s.targetPrice) {
            await sendTargetEmails(
              product, product.price, s.targetPrice, [s.email],
            );
            await prisma.priceAlert
              .delete({ where: { id: s.id } })
              .catch(() => {});
            sent++;
          }
          continue;
        }

        let st = await getState(s.id);
        if (!st) {
          // primeira vez: baseline = preco na inscricao (ou atual)
          const base =
            (await priceAt(productId, s.createdAt)) ?? product.price;
          st = { baseline: base, at: new Date().toISOString() };
          await setState(s.id, base);
          continue; // nunca alerta na calibracao inicial
        }

        const baseline = st.baseline;
        if (baseline <= 0) {
          await setState(s.id, product.price);
          continue;
        }

        if (product.price < baseline * (1 - DROP_MIN)) {
          // queda real: email e reseta baseline p/ o preco atual
          await sendDropEmails(product, product.price, baseline, [s.email]);
          await setState(s.id, product.price);
          sent++;
        } else if (product.price > baseline) {
          // preco subiu: re-arma no preco atual
          await setState(s.id, product.price);
        }
        // dentro da faixa (+-DROP_MIN): mantem baseline
      } catch (e) {
        console.error(`[price-alerts] alerta ${s.id} falhou:`, e);
      }
    }
    alertedProducts++;
  }

  await prisma.scriptState.upsert({
    where: { key: "price-alerts" },
    create: {
      key: "price-alerts",
      value: {
        at: new Date().toISOString(), ok: true,
        alertas: subs.length, produtos: byProduct.size,
        emails: sent,
      },
    },
    update: {
      value: {
        at: new Date().toISOString(), ok: true,
        alertas: subs.length, produtos: byProduct.size,
        emails: sent,
      },
    },
  }).catch(() => {});
  console.log(`[price-alerts] fim — ${sent} email(s) de queda enviados`);
}

main()
  .catch((e) => {
    console.error("[price-alerts] erro fatal:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
