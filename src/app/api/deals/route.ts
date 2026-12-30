import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// GET /api/deals — top ofertas por desconto real, diversificado por loja.
// Consumido pelo bot de atendimento (Chatwoot) p/ o intent "ofertas do dia".
// Cache 5min — os dados mudam devagar e o bot pode chamar muito.
export async function GET(request: Request) {
  if (!rateLimit(`deals:${clientIp(request)}`, 120)) {
    return Response.json({ products: [] });
  }

  const products = JSON.parse(
    await memoTtl("deals:top", 300_000, async () => {
      const rows = await prisma.product.findMany({
        where: {
          active: true,
          isRx: false,
          imageUrl: { not: null },
          price: { gt: 0 },
          discountPct: { gte: 5 },
          OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }],
        },
        select: {
          id: true,
          title: true,
          price: true,
          oldPrice: true,
          discountPct: true,
          merchant: true,
          imageUrl: true,
        },
        orderBy: { discountPct: { sort: "desc", nulls: "last" } },
        take: 80,
      });

      // Round-robin por loja: sem isso o top-12 seria 12 produtos da
      // mesma loja (maior desconto concentra numa categoria só).
      const byMerchant = new Map<string, typeof rows>();
      for (const r of rows) {
        const k = r.merchant || "";
        const list = byMerchant.get(k);
        if (list) list.push(r);
        else byMerchant.set(k, [r]);
      }
      const queues = [...byMerchant.values()];
      const out: typeof rows = [];
      while (out.length < 12 && queues.some((q) => q.length)) {
        for (const q of queues) {
          if (q.length && out.length < 12) out.push(q.shift()!);
        }
      }
      return JSON.stringify(out);
    }),
  ) as unknown[];

  return Response.json({ products });
}
