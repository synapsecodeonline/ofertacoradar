// Postagem automatica no TikTok via Content Posting API — mesmo
// pipeline do ig-auto: sorteia oferta do pool do kit, baixa o card
// oficial /api/card, QA de imagem e publica.
//
// Uso:
//   npx tsx --env-file=.env --env-file=.env.local scripts/tt-auto.ts --media video|photo [--draft]
//   npx tsx ... --status   (checa publicacao pendente)
//
// Midias: video (card story estatico + musica, igual reel IG),
// photo (card 1:1 ou story como imagem — PULL_FROM_URL).
// Cron: tt-auto-cron.sh <video|photo>.
//
// Env: TT_CLIENT_KEY, TT_CLIENT_SECRET (app TikTok Developers),
//      token OAuth do usuario em ScriptState "tt-token"
//      (autorizar via /api/tt-auth/start logado no admin),
//      CRON_SECRET (chave do /api/card), NEXT_PUBLIC_SITE_URL.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";
import { prisma } from "../src/lib/db";
import { instagramCaption } from "../src/lib/instagram";
import { cleanTitle } from "../src/lib/format";
import { ttApi } from "../src/lib/tiktok";

const require = createRequire(import.meta.url);
const ffmpegPath: string = require("ffmpeg-static");

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br").replace(/\/$/, "");
const CARD_KEY = process.env.CRON_SECRET ?? "";
const MEDIA_DIR = join(process.cwd(), "media");
const LOGS_DIR = join(process.cwd(), "logs");
const SEEN_FILE = join(LOGS_DIR, ".tt-post-seen");
const POSTS_FILE = join(LOGS_DIR, ".tt-posts.jsonl");
const SEEN_CAP = 120;
// TikTok limita ~15 posts/dia por conta via API — teto conservador.
const MAX_POSTS_DAY = Number(process.env.TT_MAX_POSTS_DAY ?? 4);

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
}
const has = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- selecao do produto (mesmos criterios do kit/ig) ----------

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
  } catch { /* dedup best-effort */ }
}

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
  id: true, title: true, price: true, oldPrice: true, currency: true,
  merchant: true, couponCode: true, discountPct: true, category: true,
} as const;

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

async function qaImage(buf: Buffer, size: "feed" | "story"): Promise<string | null> {
  const [w, h] = CARD_DIMS[size];
  if (buf.length < 15_000) return `arquivo pequeno demais (${buf.length}b)`;
  const meta = await sharp(buf, { failOn: "none" }).metadata();
  if (meta.width !== w || meta.height !== h) {
    return `dimensoes ${meta.width}x${meta.height} (esperado ${w}x${h})`;
  }
  const stats = await sharp(buf).stats();
  const minStd = Math.min(...stats.channels.slice(0, 3).map((c) => c.stdev));
  if (minStd < 2) return "imagem praticamente uniforme (provavel falha de render)";
  return null;
}

// ---------- video (card story + musica, sem zoom) ----------

function pickMusic(): string {
  const musicDir = join(process.cwd(), "music");
  if (!existsSync(musicDir)) return "";
  const tracks = readdirSync(musicDir).filter((f) => f.endsWith(".mp3")).sort();
  return tracks.length ? join(musicDir, tracks[Math.floor(Math.random() * tracks.length)]) : "";
}

function makeVideo(cardPng: string, outMp4: string, seconds = 10) {
  const music = pickMusic();
  const args = [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1", "-i", cardPng,
    ...(music && existsSync(music) ? ["-i", music] : []),
    "-filter_complex",
    `[0]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,` +
      `fps=30,format=yuv420p[v]`,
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

// ---------- TikTok Content Posting API ----------

// privacy_level vem do creator_info — PUBLIC_TO_EVERYONE e o padrao;
// se a conta estiver privada ou sem permissao, cai pro proximo nivel.
async function creatorInfo(): Promise<Record<string, unknown>> {
  const d = await ttApi("/post/publish/creator_info/query/", { method: "POST", body: {} });
  return (d.data as Record<string, unknown>) ?? {};
}

function pickPrivacy(opts: unknown): string {
  // creator_info retorna strings ("SELF_ONLY") ou objetos ({privacy_level})
  // dependendo da versao da API — aceita os dois.
  const list = Array.isArray(opts) ? (opts as (string | { privacy_level?: string })[]) : [];
  const has = (want: string) =>
    list.some((o) => (typeof o === "string" ? o === want : o?.privacy_level === want));
  for (const want of ["PUBLIC_TO_EVERYONE", "FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]) {
    if (has(want)) return want;
  }
  return "SELF_ONLY";
}

// App nao auditado so posta SELF_ONLY — o creator_info lista todas as
// opcoes mas o publish rejeita as publicas com 403. Se der esse erro,
// retenta uma vez forçando privado (esperado ate a auditoria passar).
function isPrivateOnlyErr(e: unknown): boolean {
  return /unaudited_client|private_accounts/i.test(String(e instanceof Error ? e.message : e));
}

async function publishVideo(videoUrl: string, title: string): Promise<string> {
  const info = await creatorInfo();
  const options = pickPrivacy(info.privacy_level_options);
  for (const privacy of [options, "SELF_ONLY"] as const) {
    try {
      const d = await ttApi("/post/publish/video/init/", {
        body: {
          post_info: { title: title.slice(0, 2200), privacy_level: privacy },
          source_info: { source: "PULL_FROM_URL", video_url: videoUrl },
        },
      });
      const data = d.data as { publish_id?: string } | undefined;
      if (!data?.publish_id) throw new Error(`video/init sem publish_id: ${JSON.stringify(d).slice(0, 200)}`);
      return data.publish_id;
    } catch (e) {
      if (privacy !== "SELF_ONLY" && isPrivateOnlyErr(e)) {
        console.log("app nao auditado — postando como SELF_ONLY (privado)");
        continue;
      }
      throw e;
    }
  }
  throw new Error("unreachable");
}

// --draft: Upload to TikTok (video.upload) — cai na caixa de entrada do
// app como rascunho; o usuario finaliza no TikTok e pode anexar link de
// produto da vitrine (TikTok Shop) antes de postar.
async function publishVideoDraft(videoUrl: string, title: string): Promise<string> {
  const d = await ttApi("/post/publish/inbox/video/init/", {
    body: {
      post_info: { title: title.slice(0, 2200) },
      source_info: { source: "PULL_FROM_URL", video_url: videoUrl },
    },
  });
  const data = d.data as { publish_id?: string } | undefined;
  if (!data?.publish_id) throw new Error(`inbox/video/init sem publish_id: ${JSON.stringify(d).slice(0, 200)}`);
  return data.publish_id;
}

async function publishPhoto(photoUrl: string, title: string): Promise<string> {
  const info = await creatorInfo();
  const options = pickPrivacy(info.privacy_level_options);
  for (const privacy of [options, "SELF_ONLY"] as const) {
    try {
      const d = await ttApi("/post/publish/content/init/", {
        body: {
          post_info: { title: title.slice(0, 2200), privacy_level: privacy },
          source_info: { source: "PULL_FROM_URL", photo_cover_index: 0, photo_images: [photoUrl] },
        },
      });
      const data = d.data as { publish_id?: string } | undefined;
      if (!data?.publish_id) throw new Error(`content/init sem publish_id: ${JSON.stringify(d).slice(0, 200)}`);
      return data.publish_id;
    } catch (e) {
      if (privacy !== "SELF_ONLY" && isPrivateOnlyErr(e)) {
        console.log("app nao auditado — postando como SELF_ONLY (privado)");
        continue;
      }
      throw e;
    }
  }
  throw new Error("unreachable");
}

async function publishStatus(publishId: string): Promise<Record<string, unknown>> {
  // Status fetch e POST com JSON body — GET ?publish_id= retorna 404.
  const d = await ttApi("/post/publish/status/fetch/", {
    body: { publish_id: publishId },
  });
  return (d.data as Record<string, unknown>) ?? {};
}

// ---------- logs ----------

async function saveState(key: string, entry: Record<string, unknown>, cap = 300) {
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

async function logPost(entry: Record<string, unknown>) {
  mkdirSync(LOGS_DIR, { recursive: true });
  appendFileSync(POSTS_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  await saveState("tt-posts", entry);
}

// ---------- fluxo principal ----------

async function postMedia(media: "video" | "photo") {
  if (!CARD_KEY) throw new Error("CRON_SECRET ausente (necessario p/ /api/card)");

  const today = postsToday();
  if (today >= MAX_POSTS_DAY) {
    console.log(`teto diario atingido (${today}/${MAX_POSTS_DAY}) — pulando ${media}`);
    return;
  }
  const jitter = 20_000 + Math.floor(Math.random() * 120_000);
  console.log(`aguardando jitter de ${Math.round(jitter / 1000)}s...`);
  await sleep(jitter);

  const size = media === "video" ? "story" : "feed";

  for (let attempt = 1; attempt <= 6; attempt++) {
    const p = await pickProduct();
    if (!p) throw new Error("nenhum produto elegivel no pool");

    const card = await fetchCard(p.id, size);
    if (!card) {
      console.log(`tentativa ${attempt}: produto ${p.id} sem card — proximo`);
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
    const caption = instagramCaption({ ...p, title: p.title });
    console.log(`postando ${media}: produto ${p.id} — ${title.slice(0, 70)}`);

    if (media === "video") {
      const cardPath = join(MEDIA_DIR, `tt-${ts}-${p.id}-story.png`);
      writeFileSync(cardPath, card);
      const mp4Path = join(MEDIA_DIR, `tt-${ts}-${p.id}-video.mp4`);
      console.log("gerando video (ffmpeg, 10s)...");
      makeVideo(cardPath, mp4Path);
      if (has("dry")) {
        console.log(`DRY: video gerado em ${mp4Path} — nao publicado`);
        return;
      }
      const videoUrl = `${SITE}/api/media/${mp4Path.split("/").pop()}`;
      const publishId = has("draft")
        ? await publishVideoDraft(videoUrl, caption)
        : await publishVideo(videoUrl, caption);
      console.log("publish_id:", publishId, "— aguardando processamento...");
      // TikTok processa async — checa status algumas vezes.
      // Falha no fetch nao invalida o post (init ja foi aceito) — so loga.
      let status: Record<string, unknown> = {};
      for (let i = 0; i < 15; i++) {
        await sleep(5000);
        try {
          status = await publishStatus(publishId);
        } catch (e) {
          console.log("status fetch falhou:", String(e).slice(0, 160));
          continue;
        }
        const s = String(status.status ?? "");
        if (s === "PUBLISH_COMPLETE" || s === "FAILED") break;
      }
      console.log("status:", JSON.stringify(status).slice(0, 300));
      await logPost({
        media, productId: p.id, publishId,
        postId: status.publicaly_available_post_id ?? null,
        status: status.status ?? null, title, price: p.price,
      });
      markSeen(p.id);
      return;
    }

    const file = `tt-${ts}-${p.id}-photo.png`;
    writeFileSync(join(MEDIA_DIR, file), card);
    const publicUrl = `${SITE}/api/media/${file}`;
    if (has("dry")) {
      console.log(`DRY: card photo gerado em media/${file} — nao publicado`);
      return;
    }
    const publishId = await publishPhoto(publicUrl, caption);
    console.log("publish_id:", publishId);
    let status: Record<string, unknown> = {};
    for (let i = 0; i < 15; i++) {
      await sleep(5000);
      try {
        status = await publishStatus(publishId);
      } catch (e) {
        console.log("status fetch falhou:", String(e).slice(0, 160));
        continue;
      }
      const s = String(status.status ?? "");
      if (s === "PUBLISH_COMPLETE" || s === "FAILED") break;
    }
    console.log("status:", JSON.stringify(status).slice(0, 300));
    await logPost({
      media, productId: p.id, publishId,
      postId: status.publicaly_available_post_id ?? null,
      status: status.status ?? null, title, price: p.price,
    });
    markSeen(p.id);
    return;
  }
  throw new Error("esgotou tentativas sem card valido");
}

async function main() {
  const media = arg("media");
  if (!["video", "photo"].includes(media)) {
    throw new Error("uso: --media video|photo");
  }
  await postMedia(media as "video" | "photo");
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
