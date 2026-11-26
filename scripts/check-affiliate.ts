// Valida que os links de afiliado ML e Amazon chegam na loja COM os
// parametros de comissao — simulacao do clique /ir/ -> destino final.
// Roda diario (cron). Reporta em ScriptState "affiliate-check" e manda
// email de alerta se algo quebrar.
//
// O que da pra garantir automaticamente:
//   - envs de comissao presentes e bem formadas
//   - todo produto ativo tem o mecanismo de comissao correto
//   - a URL final responde e MANTEM matt_tool_id/matt_tool (ML) ou
//     matt_tool_id/matt_tool (ML) ou tag/linkCode (Amazon) apos os redirects da loja
// O que NAO da (so o painel da loja confirma): se a conta segue ativa
// e se a compra gera credito de verdade.

import { prisma } from "../src/lib/db";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br";
const ML_TOOL = process.env.ML_AFFILIATE_TOOL ?? "";
const ML_WORD = process.env.ML_AFFILIATE_WORD ?? "";
const AMZ_TAG = process.env.AMZ_TAG ?? "synapsecodeon-20";
const SAMPLE = Number(process.env.AFF_CHECK_SAMPLE ?? 15);
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS ?? process.env.KIT_EMAIL ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Mesma logica do /ir/[id] — se mudar la, mudar aqui.
function mlTarget(externalId: string) {
  const catalogId = externalId.slice(3);
  const u = new URL(`https://www.mercadolivre.com.br/p/${catalogId}`);
  u.searchParams.set("matt_tool_id", ML_TOOL);
  u.searchParams.set("matt_event_ts", String(Date.now()));
  u.searchParams.set("matt_d2id", crypto.randomUUID());
  u.searchParams.set("matt_tracing_id", crypto.randomUUID());
  u.searchParams.set("tracking_id", crypto.randomUUID());
  u.searchParams.set("matt_tool", ML_TOOL);
  if (ML_WORD) u.searchParams.set("matt_word", ML_WORD);
  return u;
}
function amzTarget(affiliateUrl: string | null, url: string) {
  const u = new URL(affiliateUrl ?? url);
  u.searchParams.set("tag", AMZ_TAG);
  u.searchParams.set("linkCode", "ogi");
  u.searchParams.set("th", "1");
  u.searchParams.set("psc", "1");
  return u;
}

// Caminha os redirects manualmente e ve se os parametros de comissao
// sobrevivem ate o fim. ML bloqueia datacenter com account-verification
// — nesse caso o que importa e o `go=` preservando matt_tool_id/matt_tool
// (apos a verificacao o ML restaura a URL com os params = comissao OK).
async function checkChain(u: URL, mustHave: string[]) {
  let url = u.href;
  const hops: string[] = [];
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": UA, "Accept-Language": "pt-BR,pt;q=0.9" },
        signal: AbortSignal.timeout(20_000),
      });
      const loc = r.headers.get("location");
      if (loc && r.status >= 300 && r.status < 400) {
        url = new URL(loc, url).href;
        hops.push(url);
        continue;
      }
      const finalOk = r.status < 400 && mustHave.every((p) => url.includes(p));
      // params sumiram no caminho? ve se ficaram preservados em algum hop
      const preserved = hops.some((h) => {
        try { return mustHave.every((p) => decodeURIComponent(h).includes(p)); }
        catch { return false; }
      });
      return {
        ok: finalOk || (r.status < 400 && preserved),
        status: r.status,
        final: url.slice(0, 200),
        preserved,
        hops: hops.length,
      };
    } catch (e) {
      return { ok: false, status: 0, final: url.slice(0, 200), preserved: false, hops: hops.length, erro: String(e).slice(0, 120) };
    }
  }
  return { ok: false, status: 0, final: url.slice(0, 200), preserved: false, hops: hops.length, erro: "redirects demais" };
}

async function main() {
  const problems: string[] = [];
  const stats: Record<string, unknown> = {};

  // 1) envs criticas
  if (!ML_TOOL) problems.push("ML_AFFILIATE_TOOL vazio — cliques ML saem SEM comissao");
  if (!AMZ_TAG) problems.push("AMZ_TAG vazio — cliques Amazon saem SEM comissao");

  // 2) cobertura no banco: todo ativo tem mecanismo de comissao?
  const [mlTotal, mlNoCat, amzTotal, amzSemTag] = await Promise.all([
    prisma.product.count({ where: { active: true, externalId: { startsWith: "ml:" } } }),
    prisma.product.count({
      where: {
        active: true, externalId: { startsWith: "ml:" },
        NOT: { externalId: { contains: "MLB" } },
      },
    }),
    prisma.product.count({ where: { active: true, externalId: { startsWith: "amz:" } } }),
    prisma.product.count({
      where: {
        active: true, externalId: { startsWith: "amz:" },
        OR: [
          { affiliateUrl: null },
          { affiliateUrl: { not: { contains: AMZ_TAG } } },
        ],
      },
    }),
  ]);
  stats.mlTotal = mlTotal; stats.amzTotal = amzTotal;
  if (mlNoCat) problems.push(`${mlNoCat} produto(s) ml: sem catalogId MLB valido`);
  if (amzSemTag) problems.push(`${amzSemTag} produto(s) amz: sem tag no affiliateUrl`);

  // 3) teste real: amostra rotativa de cada fonte, clique simulado
  const day = Math.floor(Date.now() / 86_400_000);
  const [mlSample, amzSample] = await Promise.all([
    prisma.product.findMany({
      where: { active: true, externalId: { startsWith: "ml:" } },
      select: { id: true, externalId: true, title: true },
      orderBy: { id: "asc" },
    }),
    prisma.product.findMany({
      where: { active: true, externalId: { startsWith: "amz:" } },
      select: { id: true, externalId: true, title: true, affiliateUrl: true, url: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const pick = <T,>(arr: T[], n: number) =>
    arr.filter((_, i) => (i + day) % Math.max(1, Math.ceil(arr.length / n)) === 0).slice(0, n);

  const mlFails: string[] = [];
  for (const p of pick(mlSample, SAMPLE)) {
    const u = mlTarget(p.externalId!);
    const r = await checkChain(u, ["matt_tool_id=", "matt_tool="]);
    await sleep(800);
    if (!r.ok) mlFails.push(`${p.externalId} → ${r.status} ${r.erro ?? r.final}`);
  }
  stats.mlTestados = Math.min(SAMPLE, mlSample.length);
  stats.mlFalhas = mlFails.length;
  if (mlFails.length)
    problems.push(`ML: ${mlFails.length}/${stats.mlTestados} link(s) sem parametros de comissao no destino\n  ${mlFails.slice(0, 5).join("\n  ")}`);

  const amzFails: string[] = [];
  for (const p of pick(amzSample, SAMPLE)) {
    const u = amzTarget(p.affiliateUrl, p.url);
    const r = await checkChain(u, [`tag=${AMZ_TAG}`]);
    await sleep(800);
    if (!r.ok) amzFails.push(`${p.externalId} → ${r.status} ${r.erro ?? r.final}`);
  }
  stats.amzTestados = Math.min(SAMPLE, amzSample.length);
  stats.amzFalhas = amzFails.length;
  if (amzFails.length)
    problems.push(`Amazon: ${amzFails.length}/${stats.amzTestados} link(s) sem tag no destino\n  ${amzFails.slice(0, 5).join("\n  ")}`);

  const ok = problems.length === 0;
  stats.ok = ok;
  stats.problemas = problems.length;

  await prisma.scriptState.upsert({
    where: { key: "affiliate-check" },
    create: { key: "affiliate-check", value: { at: new Date().toISOString(), ...stats } },
    update: { value: { at: new Date().toISOString(), ...stats } },
  }).catch(() => {});

  console.log(`[affcheck] ${ok ? "OK" : "FALHOU"} — ml:${mlTotal} amz:${amzTotal} testados ml:${stats.mlTestados} amz:${stats.amzTestados}`);
  if (!ok) console.log(problems.join("\n"));

  // alerta por email quando quebra
  if (!ok && RESEND_API_KEY && ADMIN_EMAILS.length) {
    const html = `
      <div style="font-family:system-ui,sans-serif;max-width:560px">
        <h2 style="color:#dc2626">⚠️ Links de afiliado com problema</h2>
        <pre style="background:#f4f4f5;padding:12px;border-radius:8px;font-size:12px;white-space:pre-wrap">${problems.join("\n\n")}</pre>
        <p style="color:#71717a;font-size:12px">Verificação automática ${SITE} — ${new Date().toISOString()}</p>
      </div>`;
    for (let i = 0; i < ADMIN_EMAILS.length; i += 50) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.RESEND_FROM ?? "Ofertaço Radar <kit@ofertacoradar.com.br>",
          to: ADMIN_EMAILS.slice(i, i + 50),
          subject: "🚨 Afiliado: links ML/Amazon sem comissão detectados",
          html,
        }),
      }).catch(() => {});
    }
  }
}

main()
  .catch((e) => { console.error("[affcheck] erro:", e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
