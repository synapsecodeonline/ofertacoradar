import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import { searchTerms } from "@/lib/search-terms";

// Termos mais buscados: os pageviews ja gravam path="/?q=termo" —
// extrai o param q dos Events dos ultimos 30d e conta. Decode URI +
// fold p/ agrupar variantes ("IPhone" = "iphone"). Cache 15min —
// varre o slice de pageviews do mes uma vez por janela.

export type TopSearch = { term: string; count: number };

export async function topSearches(limit = 40): Promise<TopSearch[]> {
  const raw = await memoTtl(`searches:top:${limit}`, 15 * 60_000, async () => {
    const rows = await prisma.$queryRaw<{ term: string; n: number }[]>`
      SELECT term, COUNT(*)::int AS n
      FROM (
        SELECT substring(e.path from '[?&]q=([^&]+)') AS term
        FROM "Event" e
        WHERE e.type = 'pageview'
          AND e."createdAt" >= now() - interval '30 days'
          AND e.path LIKE '%?%'
      ) t
      WHERE term IS NOT NULL AND length(term) >= 2
      GROUP BY term
      ORDER BY n DESC
      LIMIT 400
    `;
    return JSON.stringify(rows);
  }).catch(() => "[]");

  const counts = new Map<string, { display: string; count: number }>();
  for (const r of JSON.parse(raw) as { term: string; n: number }[]) {
    let decoded = r.term;
    try {
      decoded = decodeURIComponent(decoded.replace(/\+/g, " "));
    } catch {
      /* termo malformado — usa cru */
    }
    const display = decoded.replace(/\s+/g, " ").trim().slice(0, 80);
    if (display.length < 2) continue;
    // chave normalizada: minuscula + sem acento via searchTerms/fold
    const key = searchTerms(display).join(" ") || display.toLowerCase();
    const cur = counts.get(key);
    if (cur) cur.count += r.n;
    else counts.set(key, { display, count: r.n });
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((t) => ({ term: t.display, count: t.count }));
}
