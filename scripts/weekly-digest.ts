// Digest semanal de ofertas por e-mail — envia o top de descontos
// para a lista Subscriber (capturada pelo NewsletterForm/AlertSignup
// via POST /api/notify). Um e-mail por destinatario (nunca `to`
// coletivo — vaza a lista). Roda via cron domingo ~19h.
//
//   DIGEST_MAX   — teto de destinatarios por execucao (default 90,
//                  Resend free = 100/dia; o kit das 8h ja gasta 1)
//   RESEND_API_KEY / RESEND_FROM — mesmas do kit diario
//   SITE_HEALTHCHECK_URL — healthchecks.io (opcional)
//
// Uso: npm run digest:weekly  (tsx --env-file=.env scripts/weekly-digest.ts)
import { prisma } from "../src/lib/db";
import { siteUrl, SITE_NAME, SITE_TAGLINE } from "../src/lib/site";
import { formatPrice } from "../src/lib/format";
import { recentPriceDrops } from "../src/lib/price-drops";
import { topClicked } from "../src/lib/ranking";
import type { CardProduct } from "../src/lib/card-select";

const DIGEST_MAX = Math.max(
  1,
  Number(process.env.DIGEST_MAX ?? 90) || 90,
);
const HC_URL = process.env.SITE_HEALTHCHECK_URL;

async function hcPing(fail = false) {
  if (!HC_URL) return;
  try {
    await fetch(`${HC_URL}${fail ? "/fail" : ""}`, {
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    /* healthcheck nunca derruba o digest */
  }
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function main() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log("Sem RESEND_API_KEY — digest nao enviado.");
    await hcPing(true);
    process.exit(1);
  }

  const base = siteUrl();
  const now = new Date();

  // Top descontos da semana: ativos, com foto, desconto real (>0%),
  // sem data de expiracao vencida e FORA de farmacia de prescricao.
  const pool = await prisma.product.findMany({
    where: {
      active: true,
      isRx: false,
      imageUrl: { not: null },
      price: { gt: 0 },
      discountPct: { gt: 0 },
      OR: [{ endsAt: null }, { endsAt: { gte: now } }],
    },
    orderBy: { discountPct: "desc" },
    take: 60,
    select: {
      id: true,
      externalId: true,
      title: true,
      imageUrl: true,
      price: true,
      oldPrice: true,
      discountPct: true,
      currency: true,
      merchant: true,
      couponCode: true,
      endsAt: true,
    },
  });

  // Diversidade: 1 por loja primeiro; completa com os proximos se
  // nao houver lojas suficientes.
  const seen = new Set<string>();
  const picks: typeof pool = [];
  for (const p of pool) {
    const m = (p.merchant ?? "").toLowerCase();
    if (seen.has(m)) continue;
    seen.add(m);
    picks.push(p);
    if (picks.length >= 8) break;
  }
  for (const p of pool) {
    if (picks.length >= 8) break;
    if (!picks.includes(p)) picks.push(p);
  }
  if (picks.length === 0) {
    console.log("Nenhuma oferta elegivel — digest pulado.");
    await hcPing();
    return;
  }

  // Quedas de preco reais da semana (PriceHistory) — secao extra do
  // digest. Dedup contra os picks de desconto.
  const dropsAll = await recentPriceDrops(12);
  const pickIds = new Set(picks.map((p) => p.id));
  const drops = dropsAll.filter((d) => !pickIds.has(d.id)).slice(0, 3);

  // Mais procuradas da semana (cliques reais 30d) — prova social.
  const hot = (await topClicked({ limit: 8 })).items.filter(
    (p) => !pickIds.has(p.id) && !drops.some((d) => d.id === p.id),
  ).slice(0, 3);

  const subs = await prisma.subscriber.findMany({
    select: { email: true },
    orderBy: { id: "asc" },
    take: DIGEST_MAX,
  });
  // Nao manda o digest pra quem ja recebe o kit diario (emails
  // operacionais, nao publico).
  const kitEmails = new Set(
    (process.env.KIT_EMAIL ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
  const recipients = subs
    .map((s) => s.email.toLowerCase())
    .filter((e) => !kitEmails.has(e));
  if (recipients.length === 0) {
    console.log(`Sem subscribers (${subs.length} excluidos do kit) — nada a enviar.`);
    await hcPing();
    return;
  }

  const itemHtml = (p: (typeof picks)[number], i: number) => {
    const href = `${base}/ir/${p.id}?src=digest`;
    const price = formatPrice(p.price, p.currency) ?? "Ver oferta";
    const old =
      p.oldPrice != null && p.oldPrice > (p.price ?? 0)
        ? ` <s style="color:#a1a1aa">${formatPrice(p.oldPrice, p.currency)}</s>`
        : "";
    return `
    <tr><td style="padding:14px 0;border-bottom:1px solid #e4e4e7">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="72" style="vertical-align:top">
          ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" width="64" height="64" alt="" style="border-radius:10px;object-fit:contain;background:#f4f4f5">` : ""}
        </td>
        <td style="vertical-align:top;padding-left:12px">
          <p style="margin:0;font-size:12px;font-weight:700;color:#059669">${i + 1} · ${esc(p.merchant ?? "loja parceira")}</p>
          <p style="margin:2px 0 4px;font-size:14px;font-weight:700;color:#18181b;line-height:1.35">${esc(p.title)}</p>
          <p style="margin:0;font-size:14px"><b style="color:#059669">${price}</b>${old} ${p.discountPct ? `<b style="color:#dc2626"> · -${Math.round(p.discountPct)}%</b>` : ""}</p>
        </td>
        <td width="86" align="right" style="vertical-align:middle">
          <a href="${href}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;font-size:12px;font-weight:800;padding:9px 14px;border-radius:9px">Ver oferta</a>
        </td>
      </tr></table>
    </td></tr>`;
  };

  const subject = `${SITE_NAME} — ${picks.length} ofertas imperdíveis da semana`;
  const htmlFor = (email: string) => `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;color:#18181b">
      <h1 style="color:#059669;margin-bottom:4px">${SITE_NAME}</h1>
      <p style="color:#71717a;font-size:13px;margin-top:0">${SITE_TAGLINE}. As melhores ofertas da semana, direto das lojas oficiais:</p>
      <table width="100%" cellpadding="0" cellspacing="0">${picks.map(itemHtml).join("")}</table>
      ${drops.length ? `
      <h2 style="color:#18181b;font-size:16px;margin:26px 0 4px">📉 Preço caiu essa semana</h2>
      <p style="color:#71717a;font-size:12px;margin:0 0 8px">Quedas reais detectadas no histórico de preços — não é âncora inflada.</p>
      <table width="100%" cellpadding="0" cellspacing="0">${drops.map((d, i) => itemHtml(d, i)).join("")}</table>` : ""}
      ${hot.length ? `
      <h2 style="color:#18181b;font-size:16px;margin:26px 0 4px">🔥 O que todo mundo está comprando</h2>
      <p style="color:#71717a;font-size:12px;margin:0 0 8px">As ofertas mais clicadas nos últimos 30 dias.</p>
      <table width="100%" cellpadding="0" cellspacing="0">${hot.map((p, i) => itemHtml(p, i)).join("")}</table>` : ""}
      <p style="margin-top:20px;text-align:center">
        <a href="${base}/?src=digest" style="display:inline-block;background:#18181b;color:#fff;text-decoration:none;font-size:13px;font-weight:800;padding:12px 22px;border-radius:11px">Ver todas as ofertas →</a>
      </p>
      <p style="color:#a1a1aa;font-size:11px;margin-top:24px;line-height:1.6">
        Você recebeu este e-mail porque se cadastrou em ${SITE_NAME}.<br>
        <a href="${base}/api/unsubscribe?email=${encodeURIComponent(email)}" style="color:#71717a">Descadastrar</a> ·
        Preços e cupons podem mudar — confirme sempre na loja oficial.
      </p>
    </div>`;

  const from =
    process.env.RESEND_FROM ?? "Ofertaço Radar <onboarding@resend.dev>";
  let sent = 0;
  let failed = 0;
  for (const email of recipients) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject,
          html: htmlFor(email),
        }),
      });
      if (r.ok) sent++;
      else {
        failed++;
        console.error(`Resend ${email}:`, r.status, await r.text());
      }
      // Resend free ~2 req/s — respiro entre envios.
      await new Promise((res) => setTimeout(res, 600));
    } catch (e) {
      failed++;
      console.error(`Resend ${email}:`, e);
    }
  }

  console.log(
    `Digest enviado: ${sent} ok, ${failed} falhas (${recipients.length} destinatarios, ${picks.length} ofertas)`,
  );
  if (sent === 0 && recipients.length > 0) {
    await hcPing(true);
    process.exit(1);
  }
  await hcPing();
}

main().catch(async (e) => {
  console.error(e);
  await hcPing(true);
  process.exit(1);
});
