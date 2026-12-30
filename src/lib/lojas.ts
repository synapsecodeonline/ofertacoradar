import { prisma } from "@/lib/db";
import { merchantSlug } from "@/lib/format";
import { memoTtl } from "@/lib/memo";

export { merchantSlug };

export type LojaInfo = { slug: string; merchant: string; count: number };

// Lojas com catalogo ativo, agrupadas por nome case-insensitive.
// Cache 10min — o conjunto de lojas muda devagar (sync 1x/dia).
export async function listLojas(): Promise<LojaInfo[]> {
  const raw = await memoTtl("lojas:list", 10 * 60_000, async () => {
    const rows = await prisma.$queryRaw<{ merchant: string; c: bigint }[]>`
      SELECT MIN("merchant") AS merchant, COUNT(*) AS c
      FROM "ofertacoradar"."Product"
      WHERE active
        AND "isRx" = false
        AND "merchant" IS NOT NULL AND "merchant" <> ''
        AND "imageUrl" IS NOT NULL
        AND ("price" IS NULL OR "price" <> 0)
        AND ("endsAt" IS NULL OR "endsAt" >= now())
        AND (
          "externalId" LIKE 'prod-lomadee:%' OR "externalId" LIKE 'camp-lomadee:%'
          OR "externalId" LIKE 'ml:%' OR "externalId" LIKE 'aw:%' OR "externalId" LIKE 'amz:%'
        )
      GROUP BY LOWER("merchant")
    `;
    // bigint nao serializa em JSON — converte p/ number aqui dentro
    return JSON.stringify(
      rows.map((r) => ({ merchant: r.merchant, c: Number(r.c) })),
    );
  });
  const rows = JSON.parse(raw) as { merchant: string; c: number }[];
  return rows
    .map((r) => ({
      slug: merchantSlug(r.merchant),
      merchant: r.merchant,
      count: Number(r.c),
    }))
    .filter((l) => l.slug)
    .sort((a, b) => b.count - a.count);
}

// Resolve /loja/<slug> -> nome real da loja. null se nao existe.
export async function lojaBySlug(slug: string): Promise<LojaInfo | null> {
  const lojas = await listLojas();
  return lojas.find((l) => l.slug === slug) ?? null;
}
