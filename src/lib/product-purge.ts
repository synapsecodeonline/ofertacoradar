import { syncPrisma as prisma } from "./db";
import type { Prisma } from "@prisma/client";

// "Desativar" produto = deletar a linha. A base so tem produtos ativos:
// Clicks saem em cascade (FK onDelete), PriceHistory nao tem FK e e
// apagado aqui antes. Event/Subscriber ficam orfaos de proposito
// (productId e Int? sem relacao — analytics/retencao cuidam deles).
//
// Link morto tambem grava tombstone em ScriptState ("dead-links"):
// sem isso o proximo ciclo do feed recriaria o produto e ele voltaria
// ao ar ate o validador de links demorar a rotação chegar nele de novo.

const DEAD_KEY = "dead-links";
const DEAD_CAP = 20000;
const CHUNK = 500;
const CACHE_TTL = 5 * 60_000;

let deadCache: { at: number; set: Set<string> } | null = null;

export async function deadLinkSet(): Promise<Set<string>> {
  if (deadCache && Date.now() - deadCache.at < CACHE_TTL) return deadCache.set;
  const row = await prisma.scriptState.findUnique({ where: { key: DEAD_KEY } });
  const arr = Array.isArray(row?.value) ? (row.value as string[]) : [];
  deadCache = { at: Date.now(), set: new Set(arr) };
  return deadCache.set;
}

export async function markDeadLinks(externalIds: (string | null)[]) {
  const clean = externalIds.filter((x): x is string => !!x);
  if (clean.length === 0) return;
  const row = await prisma.scriptState.findUnique({ where: { key: DEAD_KEY } });
  const arr = Array.isArray(row?.value) ? [...(row.value as string[])] : [];
  const set = new Set(arr);
  for (const id of clean) set.add(id);
  const merged = [...set].slice(-DEAD_CAP);
  await prisma.scriptState.upsert({
    where: { key: DEAD_KEY },
    create: { key: DEAD_KEY, value: merged },
    update: { value: merged },
  });
  deadCache = null;
}

async function purgeIds(ids: number[]) {
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    await prisma.priceHistory
      .deleteMany({ where: { productId: { in: slice } } })
      .catch(() => {});
    await prisma.product.deleteMany({ where: { id: { in: slice } } });
  }
  return ids.length;
}

export async function purgeProductsByIds(ids: number[]) {
  if (ids.length === 0) return 0;
  return purgeIds(ids);
}

export async function purgeProducts(where: Prisma.ProductWhereInput) {
  const rows = await prisma.product.findMany({
    where,
    select: { id: true },
  });
  return purgeIds(rows.map((r) => r.id));
}

// Teto de catalogo por fonte de scrape (ml:/amz:) — controle de disco
// na VPS: o numero de produtos fica constante, novos entram e os mais
// velhos/sem clique saem. O baseline e gravado na PRIMEIRA execucao
// (ScriptState "source-cap") — a partir dai vale como teto fixo.
// Para ajustar o teto no futuro, apagar a key "source-cap" do
// ScriptState (o proximo run grava o count atual como novo baseline).
const CAP_KEY = "source-cap";
const CAP_PREFIXES = ["ml:", "amz:"] as const;

export async function capScrapeSources(): Promise<string[]> {
  const row = await prisma.scriptState.findUnique({ where: { key: CAP_KEY } });
  const caps = (
    row?.value && typeof row.value === "object" && !Array.isArray(row.value)
      ? row.value
      : {}
  ) as Record<string, number>;
  let dirty = false;
  const log: string[] = [];

  for (const prefix of CAP_PREFIXES) {
    const count = await prisma.product.count({
      where: { active: true, externalId: { startsWith: prefix } },
    });
    const cap = caps[prefix];
    if (typeof cap !== "number") {
      caps[prefix] = count;
      dirty = true;
      log.push(`${prefix} baseline gravado: ${count}`);
      continue;
    }
    if (count <= cap) {
      log.push(`${prefix} ${count}/${cap}`);
      continue;
    }
    const excess = count - cap;
    // sort estavel: updatedAt ASC ja vem do orderBy; reordena por
    // cliques ASC — sai primeiro quem nunca converteu E esta mais
    // velho; produto com clique so sai se nao houver candidato sem.
    const cands = await prisma.product.findMany({
      where: { active: true, externalId: { startsWith: prefix } },
      orderBy: { updatedAt: "asc" },
      select: {
        id: true,
        _count: { select: { clicks: true } },
      },
    });
    cands.sort((a, b) => a._count.clicks - b._count.clicks);
    const ids = cands.slice(0, excess).map((c) => c.id);
    const removed = await purgeIds(ids);
    log.push(`${prefix} ${count}→${count - removed} (teto ${cap}, -${removed})`);
  }

  if (dirty) {
    await prisma.scriptState.upsert({
      where: { key: CAP_KEY },
      create: { key: CAP_KEY, value: caps },
      update: { value: caps },
    });
  }
  return log;
}
