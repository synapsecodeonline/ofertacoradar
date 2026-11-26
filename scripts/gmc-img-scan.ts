import sharp from "sharp";
import { prisma } from "../src/lib/db";
import { setGmcExcludedIds } from "../src/lib/gmc-exclude";
import { mapLimit } from "../src/lib/linkcheck";

// Varredura das imagens do feed Google Merchant Center:
// marca produtos cuja imagem esta morta (404/nao e imagem) ou
// monocromatica (reprovacao GMC "a imagem usa uma unica cor").
// IDs vao para ScriptState "gmc-feed-exclude" e o feed
// /feed/google.xml os filtra.
//
// So flaga o que tem certeza: timeouts/5xx/excecoes de rede sao
// transitorios e NAO excluem (melhor manter no feed do que tirar
// produto bom por causa de CDN instavel).
//
// Uso: SAMPLE=300 npx tsx --env-file=.env scripts/gmc-img-scan.ts
//      npx tsx --env-file=.env scripts/gmc-img-scan.ts   (catalogo todo)

const CONCURRENCY = 8;
const TIMEOUT = 12_000;
const MAX_BYTES = 8 * 1024 * 1024;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// monocromatico: diversity baixissima de cor — bins < 40 (menos de
// 40 cores quantizadas em grade 64x64 = swatch/flat) OU satShare
// < 0.4% (fracao de pixels com spread RGB > 60 ~ imagem sem cor
// real, ex: foto 100% cinza). Calibrado em amostra: fotos normais
// tem bins 100-900 e satShare > 1%.
const MIN_SAT_PX = 0.004;
const MIN_BINS = 40;

async function fetchOnce(url: string) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) {
    const dead = r.status === 404 || r.status === 410;
    return { buf: null as Buffer | null, why: `http${r.status}`, definitive: dead };
  }
  const ct = (r.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!ct.startsWith("image/"))
    return { buf: null, why: `ct=${ct || "?"}`, definitive: true };
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES)
    return { buf: null, why: "size", definitive: true };
  return { buf, definitive: false };
}

async function fetchImage(
  url: string
): Promise<{ buf: Buffer | null; why?: string; definitive: boolean }> {
  let lastWhy = "?";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchOnce(url);
      if (r.buf) return { buf: r.buf, definitive: false };
      lastWhy = r.why ?? "?";
      if (r.definitive) return { buf: null, why: lastWhy, definitive: true };
      if (attempt === 0) await new Promise((res) => setTimeout(res, 800));
    } catch (e) {
      lastWhy = `exc=${(e as Error).name}`;
      if (attempt === 0) await new Promise((res) => setTimeout(res, 800));
    }
  }
  return { buf: null, why: lastWhy, definitive: false };
}

// Diversidade de cor: quantiza RGB em 5 bits/canal (32 niveis) e
// conta bins ocupados + share do bin mais frequente + fracao de
// pixels saturados.
async function colorStats(buf: Buffer) {
  const { data, info } = await sharp(buf, { failOn: "none" })
    .rotate()
    .resize(64, 64, { fit: "inside" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels >= 3 ? 3 : info.channels;
  const counts = new Map<number, number>();
  const px = Math.floor(data.length / channels);
  let sat = 0;
  for (let i = 0; i + 2 < data.length; i += channels) {
    const r = data[i], g = data[i + 1], b = channels >= 3 ? data[i + 2] : data[i];
    const bin = channels >= 3 ? ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3) : ((r >> 3) << 10);
    counts.set(bin, (counts.get(bin) ?? 0) + 1);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn > 60) sat++;
  }
  let top = 0;
  for (const c of counts.values()) if (c > top) top = c;
  return { bins: counts.size, topShare: top / Math.max(px, 1), satShare: sat / Math.max(px, 1) };
}

interface ImgResult {
  flag: boolean;
  why: string | null;
  skip?: boolean;
}

async function checkImage(url: string): Promise<ImgResult> {
  const got = await fetchImage(url);
  if (!got.buf) {
    if (got.definitive) return { flag: true, why: `morta(${got.why})` };
    return { flag: false, why: `transitorio(${got.why})`, skip: true };
  }
  try {
    const s = await colorStats(got.buf);
    if (process.env.DEBUG)
      console.log(`  ${url.slice(0, 110)} bins=${s.bins} top=${s.topShare.toFixed(3)} sat=${s.satShare.toFixed(3)}`);
    const mono = s.satShare < MIN_SAT_PX || s.bins < MIN_BINS;
    return { flag: mono, why: mono ? `mono(bins=${s.bins},sat=${s.satShare.toFixed(3)})` : null };
  } catch {
    return { flag: false, why: null, skip: true };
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

  // dedup por URL de imagem: mesma imagem em N variantes = 1 fetch,
  // todas as variantes herdam o veredito
  const byUrl = new Map<string, number[]>();
  for (const p of products) {
    const u = p.imageUrl!;
    const arr = byUrl.get(u) ?? [];
    arr.push(p.id);
    byUrl.set(u, arr);
  }
  const urls = [...byUrl.keys()];
  const list = urls.slice(0, sample > 0 ? sample : urls.length);
  console.log(
    `${products.length} produtos, ${urls.length} imagens unicas — escaneando ${list.length} (concorrencia ${CONCURRENCY})...`
  );

  const flagged = new Set<number>();
  const reasons = new Map<string, number>();
  let done = 0;
  let transitorios = 0;
  await mapLimit(list, CONCURRENCY, async (url) => {
    const r = await checkImage(url);
    const ids = byUrl.get(url)!;
    if (r.skip) {
      transitorios += ids.length;
    } else if (r.flag) {
      const why = r.why ?? "?";
      reasons.set(why, (reasons.get(why) ?? 0) + ids.length);
      for (const id of ids) flagged.add(id);
    }
    if (++done % 500 === 0)
      console.log(`${done}/${list.length} — produtos flagados: ${flagged.size}`);
  });

  console.log("motivos (por produto):", Object.fromEntries(reasons));
  console.log(`total flagados: ${flagged.size} produtos | transitorios ignorados: ${transitorios}`);

  if (sample === 0) {
    await setGmcExcludedIds([...flagged]);
    console.log("ScriptState gmc-feed-exclude atualizado.");
  } else {
    console.log("SAMPLE mode — ScriptState NAO atualizado.");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
