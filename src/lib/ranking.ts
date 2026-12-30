import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import type { CardProduct } from "@/lib/card-select";

// Ranking de produtos mais clicados nos ultimos 30 dias (intencao
// real de compra — Click so grava no /ir/). GROUP BY no Click uma
// unica vez e join com Product: muito mais barato que subquery
// correlacionada por linha. Cache 5min por pagina — ranking muda
// devagar e a query varre o Click inteiro.

export type RankedProduct = CardProduct & { clicks: number };

type Row = Omit<CardProduct, "endsAt"> & {
  endsAt: string | null;
  clicks: number;
  total: number;
};

export async function topClicked(opts: {
  limit?: number;
  offset?: number;
}): Promise<{ items: RankedProduct[]; total: number }> {
  const limit = opts.limit ?? 24;
  const offset = opts.offset ?? 0;
  const raw = await memoTtl(`ranking:${limit}:${offset}`, 5 * 60_000, async () => {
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
        COALESCE(cc.n, 0)::int AS clicks,
        COUNT(*) OVER()::int AS total
      FROM "Product" p
      JOIN (
        SELECT "productId", COUNT(*) AS n
        FROM "Click"
        WHERE "createdAt" >= now() - interval '30 days'
        GROUP BY "productId"
      ) cc ON cc."productId" = p.id
      WHERE p.active
        AND NOT p."isRx"
        AND p."imageUrl" IS NOT NULL
        AND p.price IS NOT NULL AND p.price > 0
        AND (p."endsAt" IS NULL OR p."endsAt" >= now())
        AND (
          p."externalId" LIKE 'prod-lomadee:%'
          OR p."externalId" LIKE 'camp-lomadee:%'
          OR p."externalId" LIKE 'ml:%'
          OR p."externalId" LIKE 'aw:%'
          OR p."externalId" LIKE 'amz:%'
        )
      ORDER BY clicks DESC, p."discountPct" DESC NULLS LAST, p.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    return JSON.stringify(rows);
  }).catch(() => "[]");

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
      clicks: r.clicks,
    })),
    total: rows[0]?.total ?? 0,
  };
}
