import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import { CARD_SELECT, type CardProduct } from "@/lib/card-select";

// Produtos com queda de preco recente: comparado os DOIS registros
// mais novos de PriceHistory (que so grava quando o preco muda),
// o atual e mais barato que o anterior — e a medicao mais recente
// tem no maximo 7 dias. JOIN LATERAL usa o indice
// (productId, recordedAt): ~2 probes por produto, sem window
// function na tabela inteira. Cache 10min — rail da home.

export type PriceDrop = CardProduct & { dropPct: number; prevPrice: number };

type Row = Omit<CardProduct, "endsAt"> & {
  endsAt: string | null;
  prevPrice: number;
  dropPct: number;
};

export async function recentPriceDrops(limit = 24): Promise<PriceDrop[]> {
  const raw = await memoTtl("price-drops", 10 * 60_000, async () => {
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
        ROUND(((prev.price - latest.price) / prev.price) * 100, 1)::float AS "dropPct"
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
        AND latest."recordedAt" >= now() - interval '7 days'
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
      LIMIT ${limit}
    `;
    return JSON.stringify(rows);
  }).catch(() => "[]");

  const rows = JSON.parse(raw) as Row[];
  return rows.map((r) => ({
    ...r,
    endsAt: r.endsAt ? new Date(r.endsAt) : null,
  }));
}
