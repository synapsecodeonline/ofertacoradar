// Importacao pontual de produtos Lomadee por termo de busca.
// Uso: npx tsx --env-file=.env scripts/lomadee-search-import.ts "rovitex"
// Busca /affiliate/products?search=TERM e insere so produtos de orgs
// afiliadas (mesmo filtro do syncer continuo), com externalId prod-lomadee:.
import { syncPrisma as prisma } from "../src/lib/db";
import {
  normalizeLomadeeProduct,
  type LomadeeProduct,
} from "../src/lib/feed";
import { upsertByExternalId } from "../src/lib/upsert";

async function main() {
  const term = process.argv[2];
  if (!term) {
    console.error("uso: lomadee-search-import.ts <termo>");
    process.exit(1);
  }

  const apiKey = process.env.LOMADEE_API_KEY;
  const baseUrl = process.env.LOMADEE_API_URL || "https://api.lomadee.com.br";
  if (!apiKey) {
    console.error("LOMADEE_API_KEY ausente no .env");
    process.exit(1);
  }

  const orgs = await prisma.affiliatedOrg.findMany({
    select: { organizationId: true, name: true },
  });
  const orgIds = new Set(orgs.map((o) => o.organizationId));
  const orgNames = new Map(
    orgs.filter((o) => o.name).map((o) => [o.organizationId, o.name!]),
  );

  let created = 0;
  let updated = 0;
  let skipped = 0;
  let page = 1;

  for (;;) {
    const res = await fetch(
      `${baseUrl}/affiliate/products?search=${encodeURIComponent(term)}&page=${page}&limit=100&isAvailable=true`,
      {
        headers: { "x-api-key": apiKey },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!res.ok) {
      console.log(`pagina ${page}: HTTP ${res.status} — aguardando e tentando de novo`);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    const json = (await res.json()) as { data?: LomadeeProduct[] };
    const items = json.data ?? [];
    if (!items.length) break;

    for (const raw of items) {
      if (!raw.organizationId || !orgIds.has(raw.organizationId)) continue;
      const p = normalizeLomadeeProduct(raw);
      if (!p || p.price === 0 || !p.imageUrl) {
        skipped++;
        continue;
      }
      const result = await upsertByExternalId(
        { ...p, externalId: `prod-lomadee:${p.externalId}`, affiliateUrl: undefined },
        p.organizationId ? orgNames.get(p.organizationId) : undefined,
      ).catch(() => "skipped" as const);
      if (result === "created") created++;
      else if (result === "updated") updated++;
      else skipped++;
    }

    console.log(`pagina ${page}: ${items.length} itens processados`);
    if (items.length < 100) break;
    page++;
    await new Promise((r) => setTimeout(r, 1100)); // rate limit 60 req/min
  }

  console.log(`fim: ${created} criados, ${updated} atualizados, ${skipped} pulados`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
