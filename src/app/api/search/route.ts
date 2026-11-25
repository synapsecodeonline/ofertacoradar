import { prisma } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { termGroups, searchTerms } from "@/lib/search-terms";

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

  const groups = termGroups(q);
  if (!groups.length) return Response.json({ products: [], merchants: [] });
  const like = `%${q.slice(0, 80)}%`;
  const terms = searchTerms(q);

  const [products, merchants] = await Promise.all([
    prisma.product.findMany({
      where: {
        active: true,
        imageUrl: { not: null },
        AND: groups.map((variants) => ({
          OR: variants.flatMap((v) => [
            { title: { contains: v, mode: "insensitive" as const } },
            { description: { contains: v, mode: "insensitive" as const } },
            { merchant: { contains: v, mode: "insensitive" as const } },
          ]),
        })),
      },
      select: {
        id: true,
        title: true,
        price: true,
        imageUrl: true,
        merchant: true,
        discountPct: true,
      },
      orderBy: { discountPct: { sort: "desc", nulls: "last" } },
      take: 6,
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

  return Response.json({
    products,
    merchants: merchants
      .map((m) => m.merchant)
      .filter((m): m is string => !!m),
  });
}
