// "Avise-me quando tiver": processa SearchAlert pendente.
// Para cada termo buscado sem resultado:
//   1. procura no catalogo — achou, dispara email p/ quem pediu
//   2. nao achou, roda scrape direcionado (ML + Amazon) com o termo
//      e reprocura — achou, dispara email; senao incrementa attempts
// Roda via cron diario (ver scripts/search-alerts-cron.sh).
//
// Env:
//   SEARCH_ALERTS_MAX   termos c/ scrape por execucao (default 4)
//   SEARCH_ALERTS_TRIES tentativas maximas por termo (default 5)

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { prisma } from "../src/lib/db";
import { formatPrice } from "../src/lib/format";

const run = promisify(execFile);

const MAX_TERMS = Number(process.env.SEARCH_ALERTS_MAX ?? 4);
const MAX_TRIES = Number(process.env.SEARCH_ALERTS_TRIES ?? 5);
const SITE =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br";
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM =
  process.env.RESEND_FROM ?? "Ofertaço Radar <kit@ofertacoradar.com.br>";

// Normalizacao p/ match de titulo: une "air fryer"/"air-fryer" em
// "airfryer", padroniza unidades de volume ("15 litros"/"15 l"/"15L"
// -> "15l"), remove pontuacao. Aplicada igual em query e titulo.
const normText = (s: string) =>
  s.toLowerCase()
    .replace(/air[\s-]?fryer/g, "airfryer")
    .replace(/(\d)[\s.,]*(?:litros?|lt)\b/g, "$1l")
    .replace(/(\d)\s*l\b/g, "$1l")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Capacidade em litros no texto ("12 Litros", "6,2L", "8l")
const capOf = (s: string) => {
  const m = /(\d+(?:[.,]\d+)?)\s*(?:l|litros?|lt)\b/i.exec(s);
  return m ? parseFloat(m[1].replace(",", ".")) : null;
};

// Match tolerante: todos os tokens da query precisam aparecer no
// titulo (token exato ou prefixo p/ termos >=3 chars). Token de
// capacidade ("15l") casa por proximidade: ±25% ou ±1.5L — assim
// "airfryer 15l" encontra "Airfryer 12 Litros" mas nao "6,2L".
const CAP_TOL_ABS = 1.5;
const CAP_TOL_REL = 0.25;

function titleMatches(title: string, qTokens: string[], qCap: number | null) {
  const tTokens = normText(title).split(" ").filter(Boolean);
  const tSet = new Set(tTokens);
  for (const qt of qTokens) {
    if (/^\d+(?:\.\d+)?l$/.test(qt)) continue; // capacidade: validada abaixo
    const ok =
      tSet.has(qt) ||
      (qt.length >= 3 && tTokens.some((t) => t.startsWith(qt)));
    if (!ok) return false;
  }
  if (qCap != null) {
    const tCap = capOf(title);
    if (tCap == null) return false;
    const tol = Math.max(CAP_TOL_ABS, qCap * CAP_TOL_REL);
    if (Math.abs(tCap - qCap) > tol) return false;
  }
  return true;
}

// ---- busca no catalogo -------------------------------------------------
async function findMatches(query: string) {
  const qTokens = normText(query).split(" ").filter(Boolean);
  if (!qTokens.length) return [];
  const qCap = capOf(query);
  // pre-filtro no banco: primeiro token alfabetico (>=3 chars) —
  // "airfryer" tambem casa titulos com "air fryer" (espaco)
  const head = qTokens.find((t) => /\p{L}/u.test(t) && t.length >= 3) ?? qTokens[0];
  const heads = new Set([head]);
  if (head.includes("airfryer")) heads.add(head.replace(/airfryer/g, "air fryer"));
  const candidates = await prisma.product.findMany({
    where: {
      active: true,
      imageUrl: { not: null },
      price: { gt: 0 },
      OR: [...heads].map((h) => ({ title: { contains: h, mode: "insensitive" as const } })),
    },
    select: {
      id: true,
      title: true,
      price: true,
      oldPrice: true,
      imageUrl: true,
      merchant: true,
      externalId: true,
      discountPct: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 400,
  });
  const scored = candidates
    .filter((p) => p.title && titleMatches(p.title, qTokens, qCap))
    .sort(
      (a, b) =>
        (b.discountPct ?? 0) - (a.discountPct ?? 0) ||
        (b.price ?? 0) - (a.price ?? 0),
    )
    .slice(0, 3);
  return scored;
}


// ---- scrape direcionado ------------------------------------------------
async function dockerUp() {
  try {
    await run("docker", ["info"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

// Roda um scrape com timeout generoso (ML fundo pode levar ~10min).
// Retorna true se o processo saiu 0.
async function scrape(src: "ml" | "amz", query: string) {
  const q = query.replace(/["\\]/g, "").slice(0, 80);
  try {
    if (src === "ml") {
      if (await dockerUp()) {
        await run(
          "docker",
          [
            "compose", "-f", "deploy/ml/docker-compose.yml",
            "--profile", "scrape", "run", "--rm", "scrape",
            "bash", "deploy/ml/run-scrape.sh",
            "--queries", q, "--pages", "3", "--max-new", "15",
          ],
          { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024 },
        );
      } else {
        await run(
          "npx",
          [
            "tsx", "--env-file=.env", "scripts/ml-scrape.ts",
            "--queries", q, "--pages", "3", "--max-new", "15",
          ],
          { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024 },
        );
      }
    } else {
      if (await dockerUp()) {
        await run(
          "docker",
          [
            "compose", "-f", "deploy/amazon/docker-compose.yml",
            "--profile", "scrape", "run", "--rm", "scrape",
            "bash", "deploy/amazon/run-scrape.sh",
            "--queries", q, "--max-new", "10",
          ],
          { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024 },
        );
      } else {
        await run(
          "npx",
          [
            "tsx", "--env-file=.env", "scripts/amz-scrape.ts",
            "--queries", q, "--max-new", "10",
          ],
          { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024 },
        );
        await run("npx", ["tsx", "--env-file=.env", "scripts/amz-verify.ts"], {
          timeout: 20 * 60_000,
          maxBuffer: 8 * 1024 * 1024,
        });
      }
    }
    return true;
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    console.error(`[alerts] scrape ${src} "${q}" falhou:`,
      (err.stderr ?? err.message ?? "").slice(-300));
    return false;
  }
}

// ---- email -------------------------------------------------------------
type Match = Awaited<ReturnType<typeof findMatches>>[number];

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      c
    ]!,
  );
}

function priceHtml(p: Match) {
  if (p.price == null) return "";
  const now = formatPrice(p.price);
  const old = p.oldPrice != null && p.oldPrice > p.price
    ? `<span style="color:#a1a1aa;text-decoration:line-through;font-size:13px">${formatPrice(p.oldPrice)}</span>`
    : "";
  return `<strong style="color:#059669;font-size:16px">${now}</strong> ${old}`;
}

async function sendAlert(query: string, matches: Match[], emails: string[]) {
  if (!RESEND_API_KEY) {
    console.log(`[alerts] sem RESEND_API_KEY — nao envia p/ ${emails.length} email(s) de "${query}"`);
    return;
  }
  const cards = matches
    .map(
      (p) => `
      <a href="${SITE}/produto/${p.id}" style="display:block;text-decoration:none;color:inherit;border:1px solid #e4e4e7;border-radius:12px;padding:12px;margin:0 0 12px">
        <table role="presentation" width="100%"><tr>
          <td width="90" style="vertical-align:top"><img src="${esc(p.imageUrl ?? "")}" width="80" height="80" alt="" style="border-radius:8px;object-fit:cover" /></td>
          <td style="vertical-align:top;padding-left:10px">
            <div style="font-size:14px;font-weight:600;line-height:1.35">${esc(p.title)}</div>
            <div style="margin-top:4px">${priceHtml(p)}</div>
            ${p.merchant ? `<div style="font-size:11px;color:#a1a1aa;margin-top:2px">${esc(p.merchant)}</div>` : ""}
          </td>
        </tr></table>
      </a>`,
    )
    .join("");

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px">
    <h2 style="margin:0 0 4px">🛎️ Achei o que você procurava</h2>
    <p style="color:#52525b;margin:0 0 16px">Encontramos ofertas de <strong>"${esc(query)}"</strong> no Ofertaço Radar:</p>
    ${cards}
    <a href="${SITE}/?q=${encodeURIComponent(query)}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px;font-weight:700;font-size:14px">Ver todas as ofertas</a>
    <p style="color:#a1a1aa;font-size:12px;margin-top:24px">Você recebeu este e-mail porque buscou "${esc(query)}" em ofertacoradar.com.br e pediu para ser avisado.</p>
  </div>`;

  // Resend aceita ate 50 destinatarios por chamada — manda em lotes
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
        subject: `Achei "${query}" no Ofertaço Radar 🛎️`,
        html,
      }),
    });
    if (!r.ok) {
      console.error(`[alerts] Resend falhou (${r.status}):`, (await r.text()).slice(0, 200));
    }
  }
}

// ---- main --------------------------------------------------------------
async function main() {
  const pending = await prisma.searchAlert.findMany({
    where: { notifiedAt: null, attempts: { lt: MAX_TRIES } },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, query: true, attempts: true },
  });

  // agrupa por termo — um scrape atende todos que pediram o mesmo termo
  const byQuery = new Map<string, { ids: number[]; emails: Set<string> }>();
  for (const a of pending) {
    const g = byQuery.get(a.query) ?? { ids: [], emails: new Set<string>() };
    g.ids.push(a.id);
    g.emails.add(a.email);
    byQuery.set(a.query, g);
  }
  const terms = [...byQuery.entries()].slice(0, MAX_TERMS);
  console.log(`[alerts] ${pending.length} pendente(s), ${byQuery.size} termo(s), processando ${terms.length}`);

  let notified = 0;
  let scraped = 0;
  for (const [query, group] of terms) {
    let matches = await findMatches(query);

    if (!matches.length) {
      // tenta ML primeiro (catalogo maior p/ busca) e depois Amazon
      const mlOk = await scrape("ml", query);
      const amzOk = await scrape("amz", query);
      if (mlOk || amzOk) scraped++;
      matches = await findMatches(query);
      await new Promise((r) => setTimeout(r, 5_000));
    }

    if (matches.length) {
      await sendAlert(query, matches, [...group.emails]);
      await prisma.searchAlert.updateMany({
        where: { id: { in: group.ids } },
        data: { notifiedAt: new Date() },
      });
      notified += group.emails.size;
      console.log(`[alerts] "${query}" → ${matches.length} oferta(s), email p/ ${group.emails.size}`);
    } else {
      await prisma.searchAlert.updateMany({
        where: { id: { in: group.ids } },
        data: { attempts: { increment: 1 } },
      });
      console.log(`[alerts] "${query}" → nada encontrado (tentativa +1)`);
    }
  }

  // ultimo status p/ visibilidade (ScriptState e o canal host->site)
  await prisma.scriptState.upsert({
    where: { key: "search-alerts" },
    create: {
      key: "search-alerts",
      value: {
        at: new Date().toISOString(), ok: true,
        pendentes: pending.length, termos: terms.length,
        emails: notified, scrapes: scraped,
      },
    },
    update: {
      value: {
        at: new Date().toISOString(), ok: true,
        pendentes: pending.length, termos: terms.length,
        emails: notified, scrapes: scraped,
      },
    },
  }).catch(() => {});
  console.log(`[alerts] fim — ${notified} email(s) enviado(s), ${scraped} scrape(s)`);
}

main()
  .catch((e) => {
    console.error("[alerts] erro fatal:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
