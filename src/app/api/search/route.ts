import { prisma } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { memoTtl } from "@/lib/memo";
import { searchTerms, foldTerm } from "@/lib/search-terms";

export const dynamic = "force-dynamic";

// GET /api/search?q=termo — autocomplete da busca: produtos + lojas.
// Mesma logica de keywords da home: AND entre termos, variantes de
// acento OR, match em titulo/descricao/loja.
export async function GET(request: Request) {
  if (!rateLimit(`search:${clientIp(request)}`, 120)) {
    return Response.json({ products: [], merchants: [] });
  }
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return Response.json({ products: [], merchants: [] });

  // Mesma logica da home: AND entre termos sobre searchText (coluna
  // normalizada lower+sem acento) — 1 condicao por termo.
  const qTerms = searchTerms(q).map(foldTerm);
  if (!qTerms.length) return Response.json({ products: [], merchants: [] });
  const like = `%${q.slice(0, 80)}%`;
  const terms = searchTerms(q);

  // Cache 60s por termo normalizado — o autocomplete dispara a cada
  // tecla e buscas populares se repetem o dia inteiro.
  const cacheKey = `search:${q.toLowerCase().replace(/\s+/g, " ").slice(0, 80)}`;
  const payload = JSON.parse(
    await memoTtl(cacheKey, 60_000, async () => {
      const [products, merchants] = await Promise.all([
    prisma.product.findMany({
      where: {
        active: true,
        imageUrl: { not: null },
        AND: qTerms.map((t) => ({
          searchText: { contains: t, mode: "insensitive" as const },
        })),
      },
      select: {
        id: true,
        title: true,
        price: true,
        oldPrice: true,
        imageUrl: true,
        merchant: true,
        discountPct: true,
      },
      orderBy: { discountPct: { sort: "desc", nulls: "last" } },
      take: 24,
    }),
    prisma.product.findMany({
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
    }),
      ]);
      // Re-rank por relevancia do TITULO antes de cortar: produto que
      // comeca/fala sobre o termo ("Celular Samsung...") vem antes de
      // quem so menciona no meio ("...compatível no celular" — era o
      // caso da caixinha de som voltando na busca "celular").
      const ranked = products
        .map((p) => {
          const t = foldTerm(p.title ?? "");
          const hits = qTerms.filter((term) => t.includes(term)).length;
          const head = qTerms.some((term) => t.startsWith(term)) ? 1 : 0;
          return { p, score: hits * 10 + head * 5 };
        })
        .sort(
          (a, b) =>
            b.score - a.score ||
            (b.p.discountPct ?? -1) - (a.p.discountPct ?? -1),
        )
        .slice(0, 6)
        .map((s) => s.p);
      return JSON.stringify({
        products: ranked,
        merchants: merchants
          .map((m) => m.merchant)
          .filter((m): m is string => !!m),
      });
    }),
  ) as { products: unknown[]; merchants: string[] };

  return Response.json(payload);
}
