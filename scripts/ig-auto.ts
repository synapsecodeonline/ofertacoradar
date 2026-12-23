// Postagem automatica no Instagram no PADRAO DO KIT: sorteia uma
// oferta elegivel, baixa o card oficial /api/card (mesmo visual dos
// cards do kit diario), valida a imagem e publica via Graph API.
//
// Uso:
//   npx tsx --env-file=.env --env-file=.env.local scripts/ig-auto.ts --media feed
//   npx tsx ... --media story | reel | --insights
//
// Midias: feed (card 1:1 + legenda), story (card 9:16 sem legenda),
// reel (card story em Ken Burns + musica, share_to_feed).
// Cron: ig-auto-cron.sh <feed|story|reel> — horarios por midia.
//
// Env: META_IG_ACCESS_TOKEN (obrig.), META_IG_USER_ID,
//      CRON_SECRET (chave do /api/card), NEXT_PUBLIC_SITE_URL.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";
import { prisma } from "../src/lib/db";
import { instagramCaption } from "../src/lib/instagram";
import { cleanTitle } from "../src/lib/format";

const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br").replace(/\/$/, "");
const CARD_KEY = process.env.CRON_SECRET ?? "";
const TOKEN = process.env.META_IG_ACCESS_TOKEN ?? "";
const IG_USER = process.env.META_IG_USER_ID ?? "17841473417913324";
const GRAPH = "https://graph.facebook.com/v23.0";
const MEDIA_DIR = join(process.cwd(), "media");
const LOGS_DIR = join(process.cwd(), "logs");
const SEEN_FILE = join(LOGS_DIR, ".ig-post-seen");
const POSTS_FILE = join(LOGS_DIR, ".ig-posts.jsonl");
const INSIGHTS_FILE = join(LOGS_DIR, ".ig-insights.jsonl");
const SEEN_CAP = 120;
// Teto duro de posts/dia (regra da Meta: ~25 posts/24h via API;
// ficamos bem abaixo por seguranca — padrao de conta organica).
const MAX_POSTS_DAY = Number(process.env.IG_MAX_POSTS_DAY ?? 6);

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
}
const has = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Preflight: token + conta IG respondem antes de gastar ffmpeg/card.
// Se a Meta bloqueou o app (5258005), falha rapido e barato — e o
// log mostra o motivo exato em vez de erro no publish.
async function preflight() {
  const me = await fetch(`${GRAPH}/me?access_token=${TOKEN}`);
  const meJson = await me.json();
  if (!me.ok || meJson.error) {
    throw new Error(`preflight /me falhou: ${JSON.stringify(meJson).slice(0, 200)}`);
  }
  const ig = await fetch(`${GRAPH}/${IG_USER}?fields=username&access_token=${TOKEN}`);
  const igJson = await ig.json();
  if (!ig.ok || igJson.error) {
    throw new Error(`preflight IG falhou: ${JSON.stringify(igJson).slice(0, 200)}`);
  }
  console.log(`preflight ok: @${igJson.username}`);
}

// Posts ja publicados hoje (UTC) — defesa contra loop de cron.
function postsToday(): number {
  try {
    const today = new Date().toISOString().slice(0, 10);
    return readFileSync(POSTS_FILE, "utf8")
      .split("\n")
      .filter(Boolean)
      .filter((l) => {
        try { return JSON.parse(l).ts?.startsWith(today); } catch { return false; }
      }).length;
  } catch {
    return 0;
  }
}

// ---------- selecao do produto (mesmos criterios do kit diario) ----------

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
    mkdirSync(LOGS_DIR, { recursive: true });
    const lines = readFileSync(SEEN_FILE, "utf8").split("\n").filter(Boolean);
    lines.push(String(id));
    writeFileSync(SEEN_FILE, lines.slice(-SEEN_CAP).join("\n") + "\n");
  } catch {
    /* dedup e best-effort */
  }
}

type Pick = {
  id: number;
  title: string;
  price: number | null;
  oldPrice: number | null;
  currency: string;
  merchant: string | null;
  couponCode: string | null;
  discountPct: number | null;
  category: string | null;
};

const PICK_SELECT = {
  id: true,
  title: true,
  price: true,
  oldPrice: true,
  currency: true,
  merchant: true,
  couponCode: true,
  discountPct: true,
  category: true,
} as const;

// Pool do kit: ativo, com foto, desconto real, sem data de expiracao.
// Prefere cupons e descontos maiores; exclui os ultimos ~120 postados.
async function pickProduct(): Promise<Pick | null> {
  const seen = readSeen();
  const candidates = await prisma.product.findMany({
    where: {
      active: true,
      isRx: false,
      imageUrl: { not: null },
      discountPct: { gt: 0 },
      endsAt: null,
      OR: [{ price: null }, { price: { not: 0 } }],
    },
    select: PICK_SELECT,
    orderBy: { discountPct: "desc" },
    take: 800,
  });
  const fresh = candidates.filter((c) => !seen.has(c.id));
  if (!fresh.length) return null;
  fresh.sort(
    (a, b) =>
      Number(!!b.couponCode) - Number(!!a.couponCode) ||
      (b.discountPct ?? 0) - (a.discountPct ?? 0),
  );
  // Pool de 80 — aleatorio dentro dele p/ variar sem cair em oferta fraca.
  const pool = fresh.slice(0, 80);
  return pool[Math.floor(Math.random() * pool.length)] as Pick;
}

// ---------- card oficial (/api/card) + QA ----------

async function fetchCard(productId: number, size: "feed" | "story"): Promise<Buffer | null> {
  const url = `${SITE}/api/card/${productId}?size=${size}&requireImage=1&key=${CARD_KEY}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

const CARD_DIMS: Record<string, [number, number]> = {
  feed: [1080, 1080],
  story: [1080, 1920],
};

// Revisao automatica da arte antes de publicar: dimensoes exatas,
// arquivo nao-vazio e nao-uniforme (stddev dos canais > 2 = tem
// variacao real de pixels — pega card em branco/travado).
async function qaImage(buf: Buffer, size: "feed" | "story"): Promise<string | null> {
  const [w, h] = CARD_DIMS[size];
  if (buf.length < 15_000) return `arquivo pequeno demais (${buf.length}b)`;
  const meta = await sharp(buf, { failOn: "none" }).metadata();
  if (meta.width !== w || meta.height !== h) {
    return `dimensoes ${meta.width}x${meta.height} (esperado ${w}x${h})`;
  }
  const stats = await sharp(buf).stats();
  // Ignora o canal alpha (PNG e sempre opaco -> stddev 0 e reprovaria
  // qualquer card valido). Analisa so os canais de cor.
  const minStd = Math.min(...stats.channels.slice(0, 3).map((c) => c.stdev));
  if (minStd < 2) return "imagem praticamente uniforme (provavel falha de render)";
  return null;
}

// ---------- reel (card story + zoom + musica aleatoria) ----------

function pickMusic(): string {
  const musicDir = join(process.cwd(), "music");
  if (!existsSync(musicDir)) return "";
  const tracks = readdirSync(musicDir).filter((f) => f.endsWith(".mp3")).sort();
  return tracks.length ? join(musicDir, tracks[Math.floor(Math.random() * tracks.length)]) : "";
}

function makeReel(cardPng: string, outMp4: string, seconds = 10) {
  const music = pickMusic();
  const args = [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1", "-i", cardPng,
    ...(music && existsSync(music) ? ["-i", music] : []),
    "-filter_complex",
    `[0]scale=2160:3840:force_original_aspect_ratio=increase:flags=lanczos,crop=2160:3840,` +
      `zoompan=z='min(1.0+0.0016*on,1.22)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,` +
      `format=yuv420p[v]`,
    "-map", "[v]",
  ];
  if (music && existsSync(music)) {
    args.push(
      "-map", "1:a",
      "-af",
      `atrim=0:${seconds},afade=t=in:st=0:d=0.8,afade=t=out:st=${seconds - 1.5}:d=1.5,` +
        `volume=0.8,dynaudnorm=f=250:g=15:m=6:p=0.9,alimiter=limit=0.9`,
      "-c:a", "aac", "-b:a", "128k",
    );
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
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw new Error("container nao ficou pronto no tempo");
}

async function igPublish(creationId: string): Promise<string> {
  const body = new URLSearchParams({ creation_id: creationId, access_token: TOKEN });
  const r = await fetch(`${GRAPH}/${IG_USER}/media_publish`, { method: "POST", body });
  const d = await r.json();
  if (!r.ok || !d.id) throw new Error(`publish falhou: ${JSON.stringify(d)}`);
  return d.id;
}

async function logPost(entry: Record<string, unknown>) {
  mkdirSync(LOGS_DIR, { recursive: true });
  appendFileSync(POSTS_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  await saveState("ig-posts", entry);
}

// Persiste no ScriptState p/ o admin ler via Prisma (logs/*.jsonl
// ficam so no host da VPS — o container do site nao os monta).
async function saveState(key: string, entry: Record<string, unknown>, cap = 600) {
  try {
    const row = await prisma.scriptState.findUnique({ where: { key } });
    const list = Array.isArray(row?.value) ? [...(row!.value as unknown[])] : [];
    list.push(entry);
    const value = list.slice(-cap);
    await prisma.scriptState.upsert({
      where: { key },
      create: { key, value: value as object },
      update: { value: value as object },
    });
  } catch (e) {
    console.log(`saveState ${key}: ${String(e).slice(0, 120)}`);
  }
}

// ---------- fluxo principal ----------

async function postMedia(media: "feed" | "story" | "reel") {
  if (!TOKEN) throw new Error("META_IG_ACCESS_TOKEN ausente");
  if (!CARD_KEY) throw new Error("CRON_SECRET ausente (necessario p/ /api/card)");

  await preflight();
  const today = postsToday();
  if (today >= MAX_POSTS_DAY) {
    console.log(`teto diario atingido (${today}/${MAX_POSTS_DAY}) — pulando ${media}`);
    return;
  }
  // Jitter humano: cron dispara no minuto, o post sai 20-140s depois —
  // horario exato ao segundo todo dia e padrao de bot.
  const jitter = 20_000 + Math.floor(Math.random() * 120_000);
  console.log(`aguardando jitter de ${Math.round(jitter / 1000)}s antes de postar...`);
  await sleep(jitter);

  const size = media === "feed" ? "feed" : "story";

  // Ate 6 tentativas: produto sorteado pode estar sem card utilizavel
  // (requireImage=1 -> 404) ou falhar no QA.
  for (let attempt = 1; attempt <= 6; attempt++) {
    const p = await pickProduct();
    if (!p) throw new Error("nenhum produto elegivel no pool");

    const card = await fetchCard(p.id, size);
    if (!card) {
      console.log(`tentativa ${attempt}: produto ${p.id} sem card (${size}) — proximo`);
      markSeen(p.id);
      continue;
    }
    const qaErr = await qaImage(card, size);
    if (qaErr) {
      console.log(`tentativa ${attempt}: QA reprovou produto ${p.id}: ${qaErr}`);
      markSeen(p.id);
      continue;
    }

    mkdirSync(MEDIA_DIR, { recursive: true });
    const ts = Date.now();
    const title = cleanTitle(p.title);
    console.log(`postando ${media}: produto ${p.id} — ${title.slice(0, 70)}`);

    if (media === "reel") {
      const cardPath = join(MEDIA_DIR, `ig-${ts}-${p.id}-story.png`);
      writeFileSync(cardPath, card);
      const reelPath = join(MEDIA_DIR, `ig-${ts}-${p.id}-reel.mp4`);
      console.log("gerando reel (ffmpeg, 10s)...");
      makeReel(cardPath, reelPath);
      if (has("dry")) {
        console.log(`DRY: reel gerado em ${reelPath} — nao publicado`);
        return;
      }
      const coverUrl = `${SITE}/api/media/${cardPath.split("/").pop()}`;
      const reelUrl = `${SITE}/api/media/${reelPath.split("/").pop()}`;
      const caption = instagramCaption({ ...p, title: p.title });
      const c = await igCreate({
        media_type: "REELS",
        video_url: reelUrl,
        caption,
        share_to_feed: "true",
        cover_url: coverUrl,
      });
      console.log("reel container:", c, "— aguardando processamento...");
      await igWaitReady(c, 40);
      const pub = await igPublish(c);
      console.log("reel publicado:", pub);
      await logPost({ media, productId: p.id, igMediaId: pub, title, price: p.price });
      markSeen(p.id);
      return;
    }

    const file = `ig-${ts}-${p.id}-${media}.png`;
    writeFileSync(join(MEDIA_DIR, file), card);
    const publicUrl = `${SITE}/api/media/${file}`;
    if (has("dry")) {
      console.log(`DRY: card ${media} gerado em media/${file} — nao publicado`);
      return;
    }

    if (media === "feed") {
      const caption = instagramCaption({ ...p, title: p.title });
      const c = await igCreate({ image_url: publicUrl, caption });
      console.log("feed container:", c);
      await igWaitReady(c);
      const pub = await igPublish(c);
      console.log("feed publicado:", pub);
      await logPost({ media, productId: p.id, igMediaId: pub, title, price: p.price });
    } else {
      const c = await igCreate({ image_url: publicUrl, media_type: "STORIES" });
      console.log("story container:", c);
      await igWaitReady(c);
      const pub = await igPublish(c);
      console.log("story publicado:", pub);
      await logPost({ media, productId: p.id, igMediaId: pub, title, price: p.price });
    }
    markSeen(p.id);
    return;
  }
  throw new Error("esgotou tentativas sem card valido");
}

// ---------- insights: metricas dos posts dos ultimos dias ----------

async function collectInsights() {
  if (!TOKEN || !existsSync(POSTS_FILE)) { console.log("sem posts/token"); return; }
  const lines = readFileSync(POSTS_FILE, "utf8").split("\n").filter(Boolean);
  const done = new Set<string>();
  if (existsSync(INSIGHTS_FILE)) {
    for (const l of readFileSync(INSIGHTS_FILE, "utf8").split("\n").filter(Boolean)) {
      try { done.add(JSON.parse(l).igMediaId); } catch { /* skip */ }
    }
  }
  const cutoff = Date.now() - 20 * 3600e3; // so posts com >20h (metricas estabilizam)
  let n = 0;
  for (const l of lines) {
    let e: { ts: string; igMediaId?: string; media?: string; productId?: number; title?: string };
    try { e = JSON.parse(l); } catch { continue; }
    if (!e.igMediaId || done.has(e.igMediaId)) continue;
    if (new Date(e.ts).getTime() > cutoff) continue;
    try {
      const r = await fetch(
        `${GRAPH}/${e.igMediaId}/insights?metric=reach,likes,comments,shares,saved,total_interactions,views&access_token=${TOKEN}`,
      );
      const d = await r.json();
      if (!r.ok) { console.log(`insights ${e.igMediaId}: ${JSON.stringify(d).slice(0, 160)}`); continue; }
      const metrics = Object.fromEntries(
        (d.data ?? []).map((m: { name: string; values?: { value: unknown }[] }) => [
          m.name,
          m.values?.[0]?.value ?? null,
        ]),
      );
      const rec = {
        ts: new Date().toISOString(),
        igMediaId: e.igMediaId,
        media: e.media,
        productId: e.productId,
        title: e.title,
        metrics,
      };
      appendFileSync(INSIGHTS_FILE, JSON.stringify(rec) + "\n");
      await saveState("ig-insights", rec);
      n++;
      console.log(`insights ${e.media} ${e.igMediaId}: reach=${metrics.reach} likes=${metrics.likes} shares=${metrics.shares} saves=${metrics.saved}`);
    } catch (err) {
      console.log(`insights ${e.igMediaId}: ${String(err).slice(0, 120)}`);
    }
    await new Promise((res) => setTimeout(res, 400)); // rate limit gentil
  }
  console.log(`insights coletados: ${n}`);
}

async function main() {
  if (has("insights")) {
    await collectInsights();
    return;
  }
  const media = arg("media");
  if (!["feed", "story", "reel"].includes(media)) {
    throw new Error("uso: --media feed|story|reel | --insights");
  }
  await postMedia(media as "feed" | "story" | "reel");
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    const msg = String(e?.message ?? e);
    if (/API access blocked|5258005|OAuthException/i.test(msg)) {
      console.error("META BLOQUEOU O APP — verificar developers.facebook.com (verificacao de identidade/atividade). Detalhe:", msg.slice(0, 300));
    } else {
      console.error(e);
    }
    await prisma.$disconnect();
    process.exit(1);
  });
