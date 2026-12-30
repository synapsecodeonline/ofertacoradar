import { siteUrl } from "@/lib/site";
import {
  CATEGORY_ORDER,
  canonicalCategory,
  subtypesFor,
} from "@/lib/categories";
import { listLojas } from "@/lib/lojas";
import { topSearches } from "@/lib/searches";
import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";

export const dynamic = "force-dynamic";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Combos categoria+subtipo com catalogo real. groupBy traz o valor
// bruto de category — canonicalCategory resolve aliases; subtype so
// vale se for um slug definido p/ a categoria canonica.
async function subtypeUrls(
  base: string,
): Promise<{ loc: string; changefreq: string; priority: number }[]> {
  const rows = await prisma.product.groupBy({
    by: ["category", "subtype"],
    where: {
      active: true,
      isRx: false,
      subtype: { not: null },
      imageUrl: { not: null },
      AND: [
        { OR: [{ price: null }, { price: { not: 0 } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
      ],
    },
    _count: { _all: true },
  });
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (!r.category || !r.subtype) continue;
    const cat = canonicalCategory(r.category);
    const n = r._count._all;
    if (n < 5) continue;
    if (!subtypesFor(cat).some((d) => d.slug === r.subtype)) continue;
    const key = `${cat}/${r.subtype}`;
    seen.set(key, (seen.get(key) ?? 0) + n);
  }
  return [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 150)
    .map(([key]) => ({
      loc: `${base}/categoria/${key}`,
      changefreq: "daily",
      priority: 0.6,
    }));
}

// Sub-sitemap das rotas estaticas + landing pages de categoria.
export async function GET() {
  const xml = await memoTtl("sitemap-pages", 60 * 60_000, async () => {
  const base = siteUrl();
  const urls: { loc: string; changefreq: string; priority: number }[] = [
    { loc: `${base}/`, changefreq: "hourly", priority: 0.9 },
    { loc: `${base}/?aba=cupons`, changefreq: "hourly", priority: 0.8 },
    { loc: `${base}/ofertas`, changefreq: "hourly", priority: 0.7 },
    { loc: `${base}/queda`, changefreq: "daily", priority: 0.7 },
    { loc: `${base}/ranking`, changefreq: "daily", priority: 0.7 },
    { loc: `${base}/buscas`, changefreq: "daily", priority: 0.6 },
    { loc: `${base}/categorias`, changefreq: "daily", priority: 0.6 },
    { loc: `${base}/sobre`, changefreq: "yearly", priority: 0.4 },
    { loc: `${base}/termos`, changefreq: "yearly", priority: 0.3 },
    { loc: `${base}/politica-de-devolucao`, changefreq: "yearly", priority: 0.3 },
    { loc: `${base}/politica-de-privacidade`, changefreq: "yearly", priority: 0.3 },
    ...CATEGORY_ORDER.map((c) => ({
      loc: `${base}/categoria/${c}`,
      changefreq: "daily",
      priority: 0.7,
    })),
    // Landings de subtipo (/categoria/x/tipo): so combos que existem
    // no catalogo (subtype e slug definido em categories.ts) e com
    // catalogo minimo — evita milhares de URLs finas.
    ...(await subtypeUrls(base)),
    // Landings de busca (/busca/termo): so os termos com demanda real
    // (topSearches vem dos pageviews ?q= dos ultimos 30d).
    ...(await topSearches(40)).map((t) => ({
      loc: `${base}/busca/${encodeURIComponent(t.term)}`,
      changefreq: "weekly",
      priority: 0.5,
    })),
    // Landing pages de loja (SEO): so as com catalogo minimo p/ nao
    // inflar o sitemap com paginas vazias/finas.
    ...(await listLojas())
      .filter((l) => l.count >= 10)
      .slice(0, 120)
      .map((l) => ({
        loc: `${base}/loja/${l.slug}`,
        changefreq: "daily",
        priority: 0.6,
      })),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${esc(u.loc)}</loc>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`,
  )
  .join("\n")}
</urlset>`;
  return xml;
  });
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
}
