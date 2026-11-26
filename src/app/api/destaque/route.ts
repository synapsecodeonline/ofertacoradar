import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";

export const dynamic = "force-dynamic";

type Destaque = {
  id: number;
  title: string;
  price: unknown;
  oldPrice: unknown;
  discountPct: number | null;
  merchant: string | null;
  currency: string | null;
};

// GET /api/destaque — 1 produto em destaque para o widget Chatwoot
// (o front injeta titulo/preco/link como custom attributes do contato;
// a campanha do Chatwoot renderiza via Liquid). O pool dos top descontos
// fica em cache 5min; o sorteio e por request, barato.
export async function GET() {
  const pool = JSON.parse(
    await memoTtl("destaque:pool", 300_000, async () => {
      const rows = await prisma.product.findMany({
        where: {
          active: true,
          imageUrl: { not: null },
          price: { gt: 0 },
        },
        select: {
          id: true,
          title: true,
          price: true,
          oldPrice: true,
          discountPct: true,
          merchant: true,
          currency: true,
        },
        orderBy: { discountPct: { sort: "desc", nulls: "last" } },
        take: 400,
      });
      return JSON.stringify(rows);
    }),
  ) as Destaque[];

  if (!pool.length) return Response.json({ product: null });
  return Response.json({
    product: pool[Math.floor(Math.random() * pool.length)],
  });
}
