import { prisma } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { memoTtl } from "@/lib/memo";
import { searchTerms, foldTerm } from "@/lib/search-terms";

export const dynamic = "force-dynamic";

// GET /api/search?q=termo[&categoria=slug][&max=100][&sort=preco]
// - autocomplete da busca: produtos + lojas (mesma logica da home)
// - categoria: filtra Product.category (contains) — browse por categoria
// - max: teto de preco; sort=preco ordena do mais barato
// Usado pelo site (autocomplete) e pelo bot de atendimento.
export async function GET(request: Request) {
  if (!rateLimit(`search:${clientIp(request)}`, 120)) {
    return Response.json({ products: [], merchants: [] });
  }
  const sp = new URL(request.url).searchParams;
  const q = sp.get("q")?.trim() ?? "";
  const categoria = sp.get("categoria")?.trim().slice(0, 40) || null;
  const maxPrice = Math.min(Math.max(Number(sp.get("max")) || 0, 0), 1_000_000);
  const sortPreco = sp.get("sort") === "preco";

  const qTerms = searchTerms(q).map(foldTerm);
  if (q.length < 2 && !categoria) {
    return Response.json({ products: [], merchants: [] });
  }

  const cacheKey = `search:${q.toLowerCase().replace(/\s+/g, " ").slice(0, 80)}|${categoria || ""}|${maxPrice}|${sortPreco ? "p" : ""}`;
  const payload = JSON.parse(
    await memoTtl(cacheKey, 60_000, async () => {
      const like = `%${q.slice(0, 80)}%`;
      const terms = searchTerms(q);
      const [products, merchants] = await Promise.all([
        prisma.product.findMany({
          where: {
            active: true,
            isRx: false,
            imageUrl: { not: null },
            AND: [
              // So ofertas vivas: sem expiradas/zeradas no autocomplete
              // (retention purga semanal — sem isso sugestao aponta
              // p/ oferta morta por dias).
              { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
              { OR: [{ price: null }, { price: { not: 0 } }] },
              ...(maxPrice > 0 ? [{ price: { lte: maxPrice } }] : []),
              ...(categoria
                ? [{ category: { contains: categoria, mode: "insensitive" as const } }]
                : []),
              // Recall: todos os termos no searchText OU o termo bater na
              // categoria. Sem q (browse puro por categoria), OR some.
              ...(qTerms.length
                ? [
                    {
                      OR: [
                        {
                          AND: qTerms.map((t) => ({
                            searchText: { contains: t, mode: "insensitive" as const },
                          })),
                        },
                        ...qTerms.map((t) => ({
                          category: { contains: t, mode: "insensitive" as const },
                        })),
                      ],
                    },
                  ]
                : []),
            ],
          },
          select: {
            id: true,
            title: true,
            price: true,
            oldPrice: true,
            imageUrl: true,
            merchant: true,
            discountPct: true,
            category: true,
          },
          orderBy: sortPreco
            ? { price: "asc" }
            : { discountPct: { sort: "desc", nulls: "last" } },
          take: 24,
        }),
        qTerms.length
          ? prisma.product.findMany({
              where: {
                active: true,
                AND: [
                  { merchant: { not: null } },
                  {
                    OR: terms.length
                      ? terms.map((t) => ({
                          merchant: { contains: t, mode: "insensitive" as const },
                        }))
                      : [{ merchant: { contains: like } }],
                  },
                ],
              },
              select: { merchant: true },
              distinct: ["merchant"],
              take: 5,
            })
          : Promise.resolve([]),
      ]);

      if (!qTerms.length) {
        // Browse puro por categoria: sem scoring, ordem = orderBy.
        // Sem categoria tambem = sem filtro = nada a devolver.
        if (!categoria) return JSON.stringify({ products: [], suggestions: [], merchants: [] });
        return JSON.stringify({
          products: products.slice(0, 12),
          suggestions: [],
          merchants: [],
        });
      }

      // Separa match FORTE de relacionado (mesma logica de antes).
      const wordRe = (term: string) =>
        new RegExp(`(^|[^a-z0-9])${term}s?([^a-z0-9]|$)`);
      const CATEGORY_TERMS: Record<string, string[]> = {
        games: ["game", "games", "jogo", "jogos", "videogame", "console", "playstation", "xbox", "nintendo"],
      };
      const scored = products.map((p) => {
        const t = foldTerm(p.title ?? "");
        const catTerms = CATEGORY_TERMS[foldTerm(p.category ?? "")] ?? [];
        const catHit = (term: string) =>
          catTerms.includes(term) || catTerms.includes(term.replace(/s$/, ""));
        const res = qTerms.map((term) => ({ term, re: wordRe(term) }));
        const hits = res.filter(({ term, re }) => re.test(t) || catHit(term)).length;
        const head = res.some(({ term, re }) => re.test(t.slice(0, 60)) || catHit(term));
        const earliest = Math.min(
          ...res.map(({ term, re }) => {
            const m = t.match(re);
            if (m) return m.index! + m[1].length;
            return catHit(term) ? 0 : 9999;
          }),
        );
        const strong = hits === qTerms.length && earliest <= 45;
        return { p, score: hits * 10 + (head ? 5 : 0), strong };
      });
      scored.sort(
        (a, b) =>
          Number(b.strong) - Number(a.strong) ||
          b.score - a.score ||
          (b.p.discountPct ?? -1) - (a.p.discountPct ?? -1),
      );
      const strong = scored.filter((s) => s.strong).slice(0, 6).map((s) => s.p);
      const related = scored.filter((s) => !s.strong).slice(0, 3).map((s) => s.p);
      return JSON.stringify({
        products: strong,
        suggestions: related,
        merchants: merchants
          .map((m) => m.merchant)
          .filter((m): m is string => !!m),
      });
    }),
  ) as { products: unknown[]; merchants: string[] };

  return Response.json(payload);
}
