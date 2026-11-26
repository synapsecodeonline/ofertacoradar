import { prisma } from "./db";

// Dispara scrape direcionado NA HORA para termo de busca sem resultado.
// O dispatcher local (scripts/scrape-dispatch.sh, cron 1min) le
// "scrape-request:{src}" e roda o scraper com --queries termo — os
// produtos entram no catalogo em ~10-20min e o job diario de alertas
// (search-alerts.ts, 11h) acha no catalogo e manda o email.
//
// Anti-abuso (sessao ML/Amazon e sensivel a volume):
//  - max SEARCH_ALERTS_AUTOSCRAPE_MAX termos/dia (default 3),
//    contado em ScriptState "search-alerts-autoscrape";
//  - nao mexe em scrape "running" — o job das 11h cobre o termo;
//  - se ja ha pedido "queued", so acrescenta o termo nas queries
//    (carona — nao cria segundo scrape nem mexe no maxNew);
//  - termo novo no maximo 1x/dia (dedupe pela lista do dia).
const MAX_AUTOSCRAPE = Number(process.env.SEARCH_ALERTS_AUTOSCRAPE_MAX ?? 3);
const SRCS = ["ml", "amz"] as const;

export async function maybeQueueAlertScrape(rawTerm: string) {
  try {
    const term = rawTerm.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);
    if (term.length < 3) return;

    const today = new Date().toISOString().slice(0, 10);
    const key = "search-alerts-autoscrape";
    const row = await prisma.scriptState.findUnique({ where: { key } });
    const st = (row?.value ?? {}) as { date?: string; terms?: string[] };
    const terms = st.date === today ? (st.terms ?? []) : [];
    if (terms.includes(term) || terms.length >= MAX_AUTOSCRAPE) return;

    await prisma.scriptState.upsert({
      where: { key },
      create: { key, value: { date: today, terms: [...terms, term] } },
      update: { value: { date: today, terms: [...terms, term] } },
    });

    for (const src of SRCS) {
      const rkey = `scrape-request:${src}`;
      const req = await prisma.scriptState.findUnique({ where: { key: rkey } });
      const rv = req?.value as
        | { status?: string; queries?: string[] }
        | undefined;
      if (rv?.status === "running") continue;
      if (rv?.status === "queued") {
        const qs = Array.isArray(rv.queries) ? rv.queries : [];
        if (qs.length < 20 && !qs.some((x) => x.toLowerCase() === term)) {
          await prisma.scriptState
            .update({
              where: { key: rkey },
              data: { value: { ...rv, queries: [...qs, term] } },
            })
            .catch(() => {});
        }
        continue;
      }
      // Sem pedido: cria um so com este termo — maxNew baixo porque e
      // busca de usuario, nao rodada completa do catalogo.
      const value = {
        at: new Date().toISOString(),
        status: "queued",
        queries: [term],
        maxNew: src === "ml" ? 15 : 10,
      };
      await prisma.scriptState.upsert({
        where: { key: rkey },
        create: { key: rkey, value },
        update: { value },
      });
    }
  } catch {
    /* nunca quebra o /api/notify por causa do scrape */
  }
}
