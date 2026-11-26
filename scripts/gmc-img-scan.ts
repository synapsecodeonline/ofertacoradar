import sharp from "sharp";
import { prisma } from "../src/lib/db";
import { setGmcExcludedIds } from "../src/lib/gmc-exclude";
import { mapLimit } from "../src/lib/linkcheck";

// Varredura das imagens do feed Google Merchant Center:
// marca produtos cuja imagem esta morta (fetch falha/nao e imagem)
// ou monocromatica de baixa diversidade de cor (reprovacao do GMC
// "a imagem usa uma unica cor"). Os IDs vao para ScriptState
// "gmc-feed-exclude" e o feed /feed/google.xml os filtra.
//
// Uso: SAMPLE=300 npx tsx --env-file=.env scripts/gmc-img-scan.ts
//      npx tsx --env-file=.env scripts/gmc-img-scan.ts   (catalogo todo)

const CONCURRENCY = 8;
const TIMEOUT = 12_000;
const MAX_BYTES = 8 * 1024 * 1024;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// monocromatico: imagem quase chapada — pouquíssimas cores distintas
// ou um bin de cor dominando >90% dos pixels (calibrado na amostra:
// fotos normais ficam em bins 300-900 / top 0.15-0.8)
const MIN_BINS = 40;
const MAX_TOP_SHARE = 0.9;

async function fetchOnce(url: string) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) return { buf: null as Buffer | null, why: `http${r.status}` };
  const ct = (r.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!ct.startsWith("image/")) return { buf: null, why: `ct=${ct || "?"}` };
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return { buf: null, why: "size" };
  return { buf };
}

async function fetchImage(url: string): Promise<{ buf: Buffer | null; why?: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchOnce(url);
      // 4xx e content-type errado nao melhoram em retry; timeout/rede sim
      if (r.buf || (r.why ?? "").startsWith("http4")) return r;
      if (attempt === 0) await new Promise((res) => setTimeout(res, 800));
      else return r;
    } catch (e) {
      if (attempt === 0) await new Promise((res) => setTimeout(res, 800));
      else return { buf: null, why: `exc=${(e as Error).name}` };
    }
  }
  return { buf: null, why: "retry-fail" };
}

// Diversidade de cor: quantiza RGB em 5 bits/canal (32 niveis) e
// conta bins ocupados + share do bin mais frequente.
async function colorStats(buf: Buffer) {
  const { data, info } = await sharp(buf, { failOn: "none" })
    .rotate()
    .resize(64, 64, { fit: "inside" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels < 3) return { bins: 0, topShare: 1 };
  const counts = new Map<number, number>();
  const px = info.width * info.height;
  for (let i = 0; i < data.length; i += info.channels) {
    const bin =
      ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    counts.set(bin, (counts.get(bin) ?? 0) + 1);
  }
  let top = 0;
  for (const c of counts.values()) if (c > top) top = c;
  return { bins: counts.size, topShare: top / px };
}

async function check(p: { id: number; imageUrl: string | null }) {
  if (!p.imageUrl) return { id: p.id, flag: true, why: "sem-imagem" };
  const got = await fetchImage(p.imageUrl);
  if (!got.buf) return { id: p.id, flag: true, why: `morta(${got.why})` };
  try {
    const s = await colorStats(got.buf);
    if (process.env.DEBUG) console.log(`  id=${p.id} bins=${s.bins} top=${s.topShare.toFixed(3)}`);
    const mono = s.bins < MIN_BINS || s.topShare > MAX_TOP_SHARE;
    return { id: p.id, flag: mono, why: mono ? `mono(bins=${s.bins},top=${s.topShare.toFixed(2)})` : null };
  } catch {
    return { id: p.id, flag: false, why: null };
  }
}

async function main() {
  const sample = Number(process.env.SAMPLE ?? 0);
  const products = await prisma.product.findMany({
    where: {
      active: true,
      imageUrl: { not: null },
      price: { gt: 0 },
      OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }],
    },
    select: { id: true, imageUrl: true },
    orderBy: { updatedAt: "desc" },
    take: 25000,
  });
  const list = sample > 0 ? products.slice(0, sample) : products;
  console.log(`escaneando ${list.length} imagens (concorrencia ${CONCURRENCY})...`);

  const flagged: number[] = [];
  const reasons = new Map<string, number>();
  let done = 0;
  const results = await mapLimit(list, CONCURRENCY, async (p) => {
    const r = await check(p);
    if (r.flag) {
      flagged.push(r.id);
      const why = r.why ?? "?";
      reasons.set(why, (reasons.get(why) ?? 0) + 1);
    }
    if (++done % 500 === 0) console.log(`${done}/${list.length} — flagadas: ${flagged.length}`);
    return r;
  });

  console.log("motivos:", Object.fromEntries(reasons));
  console.log(`total flagadas: ${flagged.length} / ${list.length}`);

  if (sample === 0) {
    await setGmcExcludedIds(flagged);
    console.log("ScriptState gmc-feed-exclude atualizado.");
  } else {
    console.log("SAMPLE mode — ScriptState NAO atualizado.");
  }
  void results;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
