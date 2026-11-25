export const dynamic = "force-dynamic";

const MAX_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT = 12_000;
const CACHE_TTL = 24 * 60 * 60_000;
const CACHE_MAX_ITEMS = 800;
const CACHE_MAX_BYTES = 300 * 1024 * 1024;

// Cache binario em memoria: Googlebot pode re-crawlear o feed inteiro;
// sem isso cada imagem seria baixada da origem a cada varredura.
const imgCache = new Map<string, { at: number; ct: string; buf: ArrayBuffer }>();
let cacheBytes = 0;

function cacheGet(key: string) {
  const hit = imgCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) {
    imgCache.delete(key);
    cacheBytes -= hit.buf.byteLength;
    return null;
  }
  return hit;
}

function cacheSet(key: string, ct: string, buf: ArrayBuffer) {
  const old = imgCache.get(key);
  if (old) cacheBytes -= old.buf.byteLength;
  while (imgCache.size >= CACHE_MAX_ITEMS || cacheBytes + buf.byteLength > CACHE_MAX_BYTES) {
    const first = imgCache.keys().next().value;
    if (first === undefined) break;
    const v = imgCache.get(first)!;
    cacheBytes -= v.buf.byteLength;
    imgCache.delete(first);
  }
  imgCache.set(key, { at: Date.now(), ct, buf });
  cacheBytes += buf.byteLength;
}

// Hosts internos/privados nunca sao proxy (anti-SSRF).
function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "pg-site" ||
    h === "site-web" ||
    h === "chatwoot-rails"
  ) {
    return true;
  }
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return true;
  }
  return false;
}

// Proxy de imagens para o feed do Google Merchant Center:
// o Googlebot nao consegue baixar imagens hotlinkadas com URL
// invalida (espacos) ou quando o CDN de origem bloqueia crawler.
// Aqui baixamos server-side com UA de browser e re-servimos.
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams.get("u");
  if (!u || u.length > 2048) return new Response("bad url", { status: 400 });

  let target: URL;
  try {
    target = new URL(u);
  } catch {
    return new Response("bad url", { status: 400 });
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return new Response("bad url", { status: 400 });
  }
  if (isBlockedHost(target.hostname)) return new Response("blocked", { status: 403 });

  const key = target.toString();
  const hit = cacheGet(key);
  if (hit) {
    return new Response(hit.buf, {
      headers: {
        "Content-Type": hit.ct,
        "Cache-Control": "public, max-age=86400, s-maxage=86400, immutable",
        "X-Content-Type-Options": "nosniff",
        "X-Img-Cache": "hit",
      },
    });
  }

  try {
    const res = await fetch(key, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
        Referer: `${target.origin}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!res.ok) return new Response("origin error", { status: 502 });

    const ct = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!ct.startsWith("image/")) return new Response("not image", { status: 415 });

    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) {
      return new Response("bad size", { status: 502 });
    }

    cacheSet(key, ct, buf);
    return new Response(buf, {
      headers: {
        "Content-Type": ct,
        "Cache-Control": "public, max-age=86400, s-maxage=86400, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("fetch failed", { status: 502 });
  }
}
