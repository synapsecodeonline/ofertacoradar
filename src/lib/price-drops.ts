import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import type { CardProduct } from "@/lib/card-select";

// Produtos com queda de preco: comparados os DOIS registros mais novos
// de PriceHistory (que so grava quando o preco muda), o atual e mais
// barato que o anterior — e a medicao mais recente tem no maximo
// `days` dias. JOIN LATERAL usa o indice (productId, recordedAt):
// ~2 probes por produto, sem window function na tabela inteira.
// Cache 10min — rail da home e pagina /queda.

export type PriceDrop = CardProduct & { dropPct: number; prevPrice: number };

type Row = Omit<CardProduct, "endsAt"> & {
  endsAt: string | null;
  prevPrice: number;
  dropPct: number;
  total: number;
};

export async function priceDrops(opts: {
  days?: number;
  limit?: number;
  offset?: number;
}): Promise<{ items: PriceDrop[]; total: number }> {
  const days = opts.days ?? 7;
  const limit = opts.limit ?? 24;
  const offset = opts.offset ?? 0;
  const raw = await memoTtl(
    `price-drops:${days}:${limit}:${offset}`,
    10 * 60_000,
    async () => {
      const rows = await prisma.$queryRaw<Row[]>`
        SELECT
          p.id,
          p."externalId",
          p.title,
          p."imageUrl",
          p.price,
          p."oldPrice",
          p."discountPct",
          p.currency,
          p.merchant,
          p."couponCode",
          p."endsAt",
          prev.price AS "prevPrice",
          ROUND(((prev.price - latest.price) / prev.price) * 100, 1)::float AS "dropPct",
          COUNT(*) OVER()::int AS total
        FROM "Product" p
        JOIN LATERAL (
          SELECT price, "recordedAt"
          FROM "PriceHistory"
          WHERE "productId" = p.id
          ORDER BY "recordedAt" DESC, id DESC
          LIMIT 1
        ) latest ON true
        JOIN LATERAL (
          SELECT price
          FROM "PriceHistory"
          WHERE "productId" = p.id
          ORDER BY "recordedAt" DESC, id DESC
          LIMIT 1 OFFSET 1
        ) prev ON true
        WHERE p.active
          AND NOT p."isRx"
          AND p."imageUrl" IS NOT NULL
          AND p.price IS NOT NULL AND p.price > 0
          AND (p."endsAt" IS NULL OR p."endsAt" >= now())
          AND latest."recordedAt" >= now() - make_interval(days => ${days})
          AND latest.price = p.price
          AND latest.price < prev.price
          AND (
            p."externalId" LIKE 'prod-lomadee:%'
            OR p."externalId" LIKE 'camp-lomadee:%'
            OR p."externalId" LIKE 'ml:%'
            OR p."externalId" LIKE 'aw:%'
            OR p."externalId" LIKE 'amz:%'
          )
        ORDER BY "dropPct" DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
      return JSON.stringify(rows);
    },
  ).catch(() => "[]");

  const rows = JSON.parse(raw) as Row[];
  return {
    items: rows.map((r) => ({
      id: r.id,
      externalId: r.externalId,
      title: r.title,
      imageUrl: r.imageUrl,
      price: r.price,
      oldPrice: r.oldPrice,
      discountPct: r.discountPct,
      currency: r.currency,
      merchant: r.merchant,
      couponCode: r.couponCode,
      endsAt: r.endsAt ? new Date(r.endsAt) : null,
      dropPct: r.dropPct,
      prevPrice: r.prevPrice,
    })),
    total: rows[0]?.total ?? 0,
  };
}

// Rail da home/ofertas: quedas das ultimas `days` dias (default 7),
// sem paginacao.
export async function recentPriceDrops(
  limit = 24,
  days = 7,
): Promise<PriceDrop[]> {
  return (await priceDrops({ days, limit })).items;
}
