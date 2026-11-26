import { syncPrisma as prisma } from "./db";

// IDs excluidos do feed Google Merchant Center (ScriptState
// "gmc-feed-exclude"): imagens monocromaticas (reprovacao "imagem usa
// uma unica cor") ou mortas (reprovacao "imagem indisponivel").
// O produto continua no site — so sai do feed do Google.
// Alimentado por scripts/gmc-img-scan.ts.

const KEY = "gmc-feed-exclude";
const CAP = 30000;
const CACHE_TTL = 10 * 60_000;

let cache: { at: number; set: Set<number> } | null = null;

export async function gmcExcludedIds(): Promise<Set<number>> {
  if (cache && Date.now() - cache.at < CACHE_TTL) return cache.set;
  const row = await prisma.scriptState.findUnique({ where: { key: KEY } });
  const arr = Array.isArray(row?.value) ? (row.value as number[]) : [];
  cache = { at: Date.now(), set: new Set(arr) };
  return cache.set;
}

export async function setGmcExcludedIds(ids: number[]) {
  const merged = [...new Set(ids)].slice(-CAP);
  await prisma.scriptState.upsert({
    where: { key: KEY },
    create: { key: KEY, value: merged },
    update: { value: merged },
  });
  cache = null;
}
