// Gera artes de cupom (feed 4:5, story 9:16) + reel MP4 e publica
// direto no Instagram via Graph API.
//
// Uso:
//   npx tsx --env-file=.env --env-file=.env.local scripts/instagram-coupon.ts --id 16365
//   npx tsx ... --code MV10 --off "15% OFF" --store "Maria Valentina" --until "31/12"   (sem --id)
// Flags: --post publica de verdade (sem = so gera os arquivos em ./media/)
//        --slug nome-base dos arquivos (default: code ou id)
//        --music "music/Track 1.mp3" (default: primeira faixa de music/)
//
// Env: META_IG_ACCESS_TOKEN (obrigatorio p/ --post), META_IG_USER_ID
// (default 17841473417913324 = @ofertacoradar)

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";
import { prisma } from "../src/lib/db";

const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br";
const IG_USER = process.env.META_IG_USER_ID ?? "17841473417913324";
const TOKEN = process.env.META_IG_ACCESS_TOKEN ?? "";
const MEDIA_DIR = join(process.cwd(), "media");
const GRAPH = "https://graph.facebook.com/v23.0";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
}
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const has = (name: string) => process.argv.includes(`--${name}`);

interface Coupon {
  code: string;
  off: string;
  store: string;
  img: string;
  until: string;
  slug: string;
  link: string;
  title?: string;
  price?: number | null;
  oldPrice?: number | null;
  pid?: number; // id do produto — p/ dedup do --pick
}

// Dedup do modo automatico: ids ja postados ficam em logs/.ig-post-seen
// (um por linha, cap SEEN_CAP) — o cron nao repete oferta tao cedo.
const SEEN_FILE = join(process.cwd(), "logs", ".ig-post-seen");
const SEEN_CAP = 120;

function readSeen(): Set<number> {
  try {
    return new Set(
      readFileSync(SEEN_FILE, "utf8")
        .split("\n")
        .map((s) => Number(s.trim()))
        .filter((n) => n > 0),
    );
  } catch {
    return new Set();
  }
}

function markSeen(id: number) {
  try {
    mkdirSync(join(process.cwd(), "logs"), { recursive: true });
    const lines = readFileSync(SEEN_FILE, "utf8").split("\n").filter(Boolean);
    lines.push(String(id));
    writeFileSync(SEEN_FILE, lines.slice(-SEEN_CAP).join("\n") + "\n");
  } catch {
    /* dedup e best-effort */
  }
}

// Escolhe o produto do post automatico: cupons primeiro, maior desconto,
// nunca um id dos ultimos ~120 posts.
async function pickProduct() {
  const seen = readSeen();
  const candidates = await prisma.product.findMany({
    where: {
      isRx: false,
      imageUrl: { not: null },
      price: { gt: 0 },
      OR: [{ couponCode: { not: null } }, { discountPct: { gte: 10 } }],
    },
    select: { id: true, discountPct: true, couponCode: true },
    orderBy: { discountPct: "desc" },
    take: 500,
  });
  const fresh = candidates.filter((c) => !seen.has(c.id));
  if (!fresh.length) throw new Error("--pick: nenhum produto novo elegivel");
  fresh.sort(
    (a, b) =>
      Number(!!b.couponCode) - Number(!!a.couponCode) ||
      (b.discountPct ?? 0) - (a.discountPct ?? 0),
  );
  const pool = fresh.slice(0, 60);
  return pool[Math.floor(Math.random() * pool.length)];
}

async function loadCoupon(): Promise<Coupon> {
  let id = arg("id");
  if (!id && has("pick")) {
    const picked = await pickProduct();
    id = String(picked.id);
    console.log(
      `pick: produto ${id} (${picked.couponCode ?? "sem cupom"}, ${picked.discountPct ?? 0}% OFF)`,
    );
  }
  if (id) {
    const p = await prisma.product.findUnique({ where: { id: Number(id) } });
    if (!p) throw new Error(`produto ${id} nao encontrado`);
    // endsAt ~2027-01-01 e placeholder da Lomadee (sem validade real) —
    // so mostra "Valido ate" quando a data e plausivel (< ~200 dias).
    const realEnd =
      p.endsAt && p.endsAt.getTime() - Date.now() < 200 * 864e5 ? p.endsAt : null;
    const until = realEnd
      ? realEnd.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" })
      : "";
    const offFromTitle = p.title.match(/(\d{1,2}%\s*(?:OFF|off|de desconto))/i)?.[1];
    return {
      code: p.couponCode ?? "",
      off: p.discountPct ? `${p.discountPct}% OFF` : offFromTitle ?? "OFERTA",
      store: p.merchant ?? "",
      img: p.imageUrl ?? "",
      until,
      slug: arg("slug") || `cupom-${p.id}`,
      link: `${SITE}/ir/${p.id}?src=ig`,
      title: p.title,
      price: p.price,
      oldPrice: p.oldPrice,
      pid: p.id,
    };
  }
  const code = arg("code");
  if (!code) throw new Error("uso: --id <productId> ou --code OBRIGATORIO");
  return {
    code,
    off: arg("off") || "OFF",
    store: arg("store") || "",
    img: arg("img"),
    until: arg("until"),
    slug: arg("slug") || `cupom-${code.toLowerCase()}`,
    link: SITE,
    price: Number(arg("price")) || null,
    oldPrice: Number(arg("oldprice")) || null,
    title: arg("title"),
  };
}

// Arte do cupom em qualquer proporcao — layout em fracoes da altura
// para feed (4:5) e story/reel (9:16) ficarem consistentes.
async function makeArt(c: Coupon, W: number, H: number): Promise<Buffer> {
  const fs = (n: number) => Math.round(H * n);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#27272a"/>
      <stop offset="0.55" stop-color="#18181b"/>
      <stop offset="1" stop-color="#09090b"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.26" r="0.55">
      <stop offset="0" stop-color="#f59e0b" stop-opacity="0.30"/>
      <stop offset="1" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <text x="${W / 2}" y="${fs(0.0625)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="${Math.round(W * 0.041)}" font-weight="800" letter-spacing="14" fill="#a1a1aa">OFERTAÇO RADAR</text>
  ${c.store ? `<text x="${W / 2}" y="${fs(0.107)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="${Math.round(W * 0.031)}" font-weight="600" fill="#d4d4d8">em ${esc(c.store)}</text>` : ""}
  ${c.until ? `<text x="${W / 2}" y="${fs(0.917)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="${Math.round(W * 0.028)}" font-weight="600" fill="#71717a">Válido até ${esc(c.until)}</text>` : ""}
  <text x="${W / 2}" y="${fs(0.97)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="${Math.round(W * 0.026)}" font-weight="700" letter-spacing="4" fill="#52525b">ofertacoradar.com.br</text>
</svg>`;

  let img: Buffer | null = null;
  if (c.img) {
    try {
      const r = await fetch(c.img, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (r.ok) img = Buffer.from(await r.arrayBuffer());
    } catch {}
  }

  const base = await sharp(Buffer.from(svg)).png().toBuffer();

  const logoSize = Math.round(Math.min(W * 0.42, H * 0.20));
  const logoRaw = img
    ? await sharp(img)
        .resize({ width: logoSize, height: logoSize, fit: "inside", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
    : null;
  const logoMeta = logoRaw ? await sharp(logoRaw).metadata() : null;

  // Produto dentro de um "card" claro arredondado — fotos/logos com fundo
  // branco ficam integradas em vez de parecerem uma caixa colada no fundo
  // escuro (era o defeito visual do feed).
  let logo: Buffer | null = null;
  if (logoRaw && logoMeta) {
    const pad = Math.round(logoSize * 0.1);
    const tile = logoSize + pad * 2;
    const tileSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tile}" height="${tile}">
      <defs>
        <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fafafa"/>
          <stop offset="1" stop-color="#ececee"/>
        </linearGradient>
      </defs>
      <rect width="${tile}" height="${tile}" rx="${Math.round(tile * 0.16)}" fill="url(#tile)" stroke="#d4d4d8" stroke-width="4"/>
    </svg>`;
    const lw = logoMeta.width ?? logoSize;
    const lh = logoMeta.height ?? logoSize;
    logo = await sharp(Buffer.from(tileSvg))
      .composite([{
        input: logoRaw,
        left: Math.round(pad + (logoSize - lw) / 2),
        top: Math.round(pad + (logoSize - lh) / 2),
      }])
      .png()
      .toBuffer();
  }

  const offSize = c.off.length > 8 ? Math.round(W * 0.13) : Math.round(W * 0.18);
  const offSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.round(H * 0.13)}">
    <text x="${W / 2}" y="${Math.round(H * 0.09)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
          font-size="${offSize}" font-weight="900" fill="#fbbf24">${esc(c.off)}</text>
  </svg>`;
  const offPng = await sharp(Buffer.from(offSvg)).png().toBuffer();

  const brl = (n: number) =>
    n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  // Com cupom: caixa com o codigo. Sem cupom (produto): caixa com preco.
  const isCoupon = !!c.code;
  const boxText = isCoupon ? c.code : c.price != null ? brl(c.price) : "OFERTA";
  const codeW = Math.min(W * 0.86, Math.max(W * 0.6, boxText.length * W * 0.05 + W * 0.14));
  const x0 = (W - codeW) / 2;
  const boxH = Math.round(H * (isCoupon ? 0.11 : 0.15));
  const inner = isCoupon
    ? `<text x="${W / 2}" y="${Math.round(boxH * 0.62)}" text-anchor="middle" font-family="Courier New, monospace"
          font-size="${Math.round(W * 0.072)}" font-weight="bold" fill="#fef3c7" letter-spacing="6">${esc(c.code)}</text>`
    : `<text x="${W / 2}" y="${Math.round(boxH * 0.52)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
          font-size="${Math.round(W * 0.085)}" font-weight="900" fill="#fef3c7">${esc(boxText)}</text>` +
      (c.oldPrice && c.oldPrice > (c.price ?? 0)
        ? `<text x="${W / 2}" y="${Math.round(boxH * 0.82)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
          font-size="${Math.round(W * 0.032)}" font-weight="600" fill="#a1a1aa" text-decoration="line-through">de ${esc(brl(c.oldPrice))}</text>`
        : "");
  const boxSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${boxH}">
    <rect x="${x0}" y="${Math.round(boxH * 0.12)}" width="${codeW}" height="${Math.round(boxH * 0.76)}" rx="24" fill="none"
          stroke="#fbbf24" stroke-width="6" stroke-dasharray="18 14"/>
    ${inner}
  </svg>`;
  const boxPng = await sharp(Buffer.from(boxSvg)).png().toBuffer();

  // Produtos: nome do item pequeno acima da caixa de preco
  const titleSvg =
    !isCoupon && c.title
      ? await sharp(
          Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="120">
    <text x="${W / 2}" y="70" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
          font-size="30" font-weight="700" fill="#e4e4e7">${esc(c.title.slice(0, 52))}${c.title.length > 52 ? "…" : ""}</text>
  </svg>`),
        )
          .png()
          .toBuffer()
      : null;

  const logoTileMeta = logo ? await sharp(logo).metadata() : null;
  const layers = [
    { input: base },
    ...(logo && logoTileMeta
      ? [{ input: logo, left: Math.round((W - (logoTileMeta.width ?? 0)) / 2), top: fs(0.26) }]
      : []),
    { input: offPng, left: 0, top: fs(0.50) },
    ...(titleSvg ? [{ input: titleSvg, left: 0, top: fs(0.615) }] : []),
    { input: boxPng, left: 0, top: isCoupon ? fs(0.64) : fs(0.685) },
  ];
  return sharp({ create: { width: W, height: H, channels: 4, background: "#09090b" } })
    .composite(layers)
    .jpeg({ quality: 92 })
    .toBuffer();
}

function makeReel(storyJpg: string, outMp4: string, seconds = 8) {
  const musicDir = join(process.cwd(), "music");
  const music =
    arg("music") ||
    (existsSync(musicDir)
      ? join(musicDir, readdirSync(musicDir).filter((f) => f.endsWith(".mp3")).sort()[0] ?? "")
      : "");
  const frames = seconds * 30;
  const args = [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1", "-i", storyJpg,
    ...(music && existsSync(music) ? ["-i", music] : []),
    "-filter_complex",
    `[0]scale=2160:3840:force_original_aspect_ratio=increase:flags=lanczos,crop=2160:3840,` +
      `zoompan=z='min(1.0+0.0018*on,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,` +
      `format=yuv420p[v]`,
    "-map", "[v]",
  ];
  if (music && existsSync(music)) {
    args.push("-map", "1:a", "-af", `atrim=0:${seconds},afade=t=out:st=${seconds - 1.5}:d=1.5`, "-c:a", "aac", "-b:a", "128k");
  }
  args.push(
    "-t", String(seconds), "-c:v", "libx264", "-preset", "medium", "-crf", "21",
    "-movflags", "+faststart", outMp4,
  );
  execFileSync(ffmpegPath, args, { stdio: "inherit" });
}

// ---------- Instagram Graph API ----------

async function igCreate(fields: Record<string, string>): Promise<string> {
  const body = new URLSearchParams({ ...fields, access_token: TOKEN });
  const r = await fetch(`${GRAPH}/${IG_USER}/media`, { method: "POST", body });
  const d = await r.json();
  if (!r.ok || !d.id) throw new Error(`container falhou: ${JSON.stringify(d)}`);
  return d.id;
}

async function igWaitReady(id: string, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${GRAPH}/${id}?fields=status_code&access_token=${TOKEN}`);
    const d = await r.json();
    const s = d.status_code;
    if (s === "FINISHED") return;
    if (s === "ERROR" || s === "EXPIRED") throw new Error(`container ${s}: ${JSON.stringify(d)}`);
    await new Promise((r2) => setTimeout(r2, 3000));
  }
  throw new Error("container nao ficou pronto a tempo");
}

async function igPublish(creationId: string): Promise<string> {
  const body = new URLSearchParams({ creation_id: creationId, access_token: TOKEN });
  const r = await fetch(`${GRAPH}/${IG_USER}/media_publish`, { method: "POST", body });
  const d = await r.json();
  if (!r.ok || !d.id) throw new Error(`publish falhou: ${JSON.stringify(d)}`);
  return d.id;
}

async function postAll(c: Coupon, files: { feed: string; story: string; reel: string }) {
  const base = `${SITE}/api/media/`;
  const brl = (n: number) =>
    n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 2 });
  const caption =
    arg("caption") ||
    (c.code
      ? `🎟️ CUPOM ${c.code} — ${c.off} ${c.store ? `na ${c.store}` : ""}!\n\n` +
        `${c.until ? `⏰ Válido até ${c.until}.\n` : ""}\n` +
        `👉 Link na bio ou no story — ofertacoradar.com.br\n\n` +
        `#ofertas #achadinhos #cupom #promocao #ofertacaoradar`
      : `🔥 ${c.title ?? "Oferta"} — ${c.off}${c.price != null ? ` por ${brl(c.price)}` : ""}!\n` +
        `${c.oldPrice && c.oldPrice > (c.price ?? 0) ? `~~${brl(c.oldPrice)}~~ → ${brl(c.price ?? 0)}\n` : ""}\n` +
        `👉 Link na bio ou no story — ofertacoradar.com.br\n\n` +
        `#ofertas #achadinhos #promocao #desconto #ofertacaoradar`);

  // Feed (foto 4:5)
  const feedC = await igCreate({ image_url: base + files.feed, caption });
  console.log("feed container:", feedC);
  await igWaitReady(feedC);
  console.log("feed publicado:", await igPublish(feedC));

  // Story (imagem 9:16, sem legenda)
  const storyC = await igCreate({
    image_url: base + files.story,
    media_type: "STORIES",
  });
  console.log("story container:", storyC);
  await igWaitReady(storyC);
  console.log("story publicado:", await igPublish(storyC));

  // Reel (video 9:16, vai pro feed tambem)
  const reelC = await igCreate({
    media_type: "REELS",
    video_url: base + files.reel,
    caption,
    share_to_feed: "true",
  });
  console.log("reel container:", reelC, "— aguardando processamento...");
  await igWaitReady(reelC, 40);
  console.log("reel publicado:", await igPublish(reelC));
}

async function main() {
  const c = await loadCoupon();
  mkdirSync(MEDIA_DIR, { recursive: true });
  console.log(`Cupom: ${c.code} | ${c.off} | ${c.store} | link ${c.link}`);

  const feedJpg = await makeArt(c, 1080, 1350);
  const storyJpg = await makeArt(c, 1080, 1920);
  const feedFile = `${c.slug}-feed.jpg`;
  const storyFile = `${c.slug}-story.jpg`;
  const reelFile = `${c.slug}-reel.mp4`;
  writeFileSync(join(MEDIA_DIR, feedFile), feedJpg);
  writeFileSync(join(MEDIA_DIR, storyFile), storyJpg);
  console.log(`feed: media/${feedFile} | story: media/${storyFile}`);

  const storyPath = join(MEDIA_DIR, storyFile);
  const reelPath = join(MEDIA_DIR, reelFile);
  console.log("gerando reel (ffmpeg)...");
  makeReel(storyPath, reelPath);
  console.log(`reel: media/${reelFile}`);

  const files = { feed: feedFile, story: storyFile, reel: reelFile };
  if (!has("post")) {
    console.log("MODO TESTE — arquivos gerados em ./media/. Use --post para publicar.");
    return;
  }
  if (!TOKEN) throw new Error("META_IG_ACCESS_TOKEN ausente");
  await postAll(c, files);
  if (c.pid) markSeen(c.pid);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
