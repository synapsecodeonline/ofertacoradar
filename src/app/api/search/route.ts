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
        isRx: false,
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
      // Separa match FORTE de relacionado: forte = TODOS os termos
      // da busca aparecem no titulo E o primeiro termo esta no comeco
      // ("Celular Samsung..." ok; "...compatível no celular" nao —
      // acessorio nao pode se misturar com resultado real). Relacionado
      // vai em `suggestions`, nunca em `products`.
      // Match por PALAVRA inteira (plural opcional): "game" nao pode
      // casar dentro de "Gamer" nem "video" dentro de "Videogame" —
      // era o que fazia "tem video game?" retornar headset gamer
      // como se fosse o produto pedido.
      const wordRe = (term: string) =>
        new RegExp(`(^|[^a-z0-9])${term}s?([^a-z0-9]|$)`);
      const scored = products.map((p) => {
        const t = foldTerm(p.title ?? "");
        const res = qTerms.map((term) => wordRe(term));
        const hits = res.filter((re) => re.test(t)).length;
        const head = res.some((re) => re.test(t.slice(0, 60)));
        const earliest = Math.min(
          ...res.map((re) => {
            const m = t.match(re);
            return m ? m.index! + m[1].length : 9999;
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
