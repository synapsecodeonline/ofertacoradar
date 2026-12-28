import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "./db";
import { siteUrl } from "./site";
import { ttApi } from "./tiktok";

const execFileP = promisify(execFile);

// Postagem manual no TikTok com revisao/consentimento do usuario —
// fluxo exigido pelas Content Sharing Guidelines (e pelo reviewer
// do app). Usado pela pagina /admin/tt.
//
// O container nao tem ffmpeg-static (devDep) — usa o binario de
// sistema (instalado no Dockerfile runner). O mp4 vai pra os.tmpdir()
// e e servido publicamente por /api/tt-media/[name] pro TikTok
// baixar via PULL_FROM_URL.

function ffmpegBin(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const p = require("ffmpeg-static") as string | null;
    if (p && existsSync(p)) return p;
  } catch { /* devDep ausente no container */ }
  return "ffmpeg";
}

export interface CreatorInfo {
  nickname: string;
  username: string;
  maxVideoDurationSec: number;
  privacyOptions: string[];
  duetDisabled: boolean;
  stitchDisabled: boolean;
  commentDisabled: boolean;
}

export async function getCreatorInfo(): Promise<CreatorInfo> {
  const d = await ttApi("/post/publish/creator_info/query/", {
    method: "POST",
    body: {},
  });
  const data = (d.data ?? {}) as Record<string, unknown>;
  return {
    nickname: String(data.creator_nickname ?? ""),
    username: String(data.creator_username ?? ""),
    maxVideoDurationSec: Number(data.max_video_post_duration_sec ?? 0),
    privacyOptions: Array.isArray(data.privacy_level_options)
      ? (data.privacy_level_options as unknown[]).map((o) =>
          typeof o === "string" ? o : String((o as { privacy_level?: string })?.privacy_level ?? ""),
        ).filter(Boolean)
      : [],
    duetDisabled: data.duet_disabled === true,
    stitchDisabled: data.stitch_disabled === true,
    commentDisabled: data.comment_disabled === true,
  };
}

export interface PickedProduct {
  id: number;
  title: string;
  price: number | null;
  oldPrice: number | null;
  currency: string;
  merchant: string | null;
  couponCode: string | null;
  discountPct: number | null;
}

// Oferta aleatoria elegivel — mesmos criterios do tt-auto/kit.
export async function pickProduct(): Promise<PickedProduct | null> {
  const candidates = await prisma.product.findMany({
    where: {
      active: true,
      isRx: false,
      imageUrl: { not: null },
      discountPct: { gt: 0 },
      endsAt: null,
      OR: [{ price: null }, { price: { not: 0 } }],
    },
    select: {
      id: true, title: true, price: true, oldPrice: true, currency: true,
      merchant: true, couponCode: true, discountPct: true,
    },
    orderBy: { discountPct: "desc" },
    take: 800,
  });
  if (!candidates.length) return null;
  const sorted = [...candidates].sort(
    (a, b) =>
      Number(!!b.couponCode) - Number(!!a.couponCode) ||
      (b.discountPct ?? 0) - (a.discountPct ?? 0),
  );
  const pool = sorted.slice(0, 80);
  return pool[Math.floor(Math.random() * pool.length)] as PickedProduct;
}

// Baixa o card story do produto via rota interna (cron key bypassa
// o isAdmin — o servidor chama a si mesmo por 127.0.0.1).
async function fetchCardPng(productId: number): Promise<Buffer> {
  const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`;
  const key = process.env.CRON_SECRET ?? "";
  const r = await fetch(
    `${base}/api/card/${productId}?size=story&requireImage=1&key=${key}`,
    { signal: AbortSignal.timeout(45000) },
  );
  if (!r.ok) throw new Error(`card ${productId}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Gera mp4 10s estatico do card em os.tmpdir() e devolve o nome do
// arquivo (servido por /api/tt-media). Sem musica — video de demonstracao.
export async function makeVideoFile(productId: number): Promise<{ name: string; url: string }> {
  const png = await fetchCardPng(productId);
  const dir = mkdtempSync(join(tmpdir(), "tt-"));
  const pngPath = join(dir, "card.png");
  const mp4Path = join(dir, "video.mp4");
  writeFileSync(pngPath, png);

  const seconds = 10;
  await execFileP(ffmpegBin(), [
    "-y", "-hide_banner", "-loglevel", "error",
    "-loop", "1", "-framerate", "30", "-i", pngPath,
    "-filter_complex",
    "[0]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920," +
      "fps=30,format=yuv420p[v]",
    "-map", "[v]",
    "-t", String(seconds), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
    "-movflags", "+faststart", mp4Path,
  ], { timeout: 120000 });

  // Copia p/ tmpdir raiz com nome servido — /api/tt-media so expoe
  // arquivos tt-* na raiz do tmpdir (o subdir mkdtemp nao e acessivel).
  const name = `tt-${Date.now()}-${productId}.mp4`;
  const { copyFileSync } = await import("node:fs");
  copyFileSync(mp4Path, join(tmpdir(), name));
  return { name, url: `${siteUrl()}/api/tt-media/${name}` };
}

export interface PostInfo {
  title: string;
  privacy_level: string;
  disable_comment?: boolean;
  disable_duet?: boolean;
  disable_stitch?: boolean;
  brand_content_toggle?: boolean;
  brand_organic_toggle?: boolean;
}

// video/init com fallback SELF_ONLY (app nao auditado exige conta
// privada — mesmo erro do tt-auto).
export async function publishVideo(videoUrl: string, info: PostInfo): Promise<string> {
  const postInfo: Record<string, unknown> = {
    title: info.title.slice(0, 2200),
    privacy_level: info.privacy_level,
  };
  if (info.disable_comment) postInfo.disable_comment = true;
  if (info.disable_duet) postInfo.disable_duet = true;
  if (info.disable_stitch) postInfo.disable_stitch = true;
  if (info.brand_content_toggle) postInfo.brand_content_toggle = true;
  if (info.brand_organic_toggle) postInfo.brand_organic_toggle = true;

  const body = {
    post_info: postInfo,
    source_info: { source: "PULL_FROM_URL", video_url: videoUrl },
  };
  try {
    const d = await ttApi("/post/publish/video/init/", { body });
    const data = d.data as { publish_id?: string } | undefined;
    if (!data?.publish_id) throw new Error(`sem publish_id: ${JSON.stringify(d).slice(0, 200)}`);
    return data.publish_id;
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (/unaudited_client|private_accounts/i.test(msg) && info.privacy_level !== "SELF_ONLY") {
      return publishVideo(videoUrl, { ...info, privacy_level: "SELF_ONLY" });
    }
    throw e;
  }
}

// Upload to TikTok (video.upload): vai p/ a caixa de entrada do app como
// rascunho — o usuario finaliza no TikTok e pode anexar link de produto
// da vitrine (TikTok Shop) antes de publicar. post_info nao leva
// privacy_level: o usuario escolhe na hora de postar.
export async function publishVideoDraft(videoUrl: string, title: string): Promise<string> {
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

export async function fetchPostStatus(publishId: string): Promise<Record<string, unknown>> {
  const d = await ttApi("/post/publish/status/fetch/", {
    body: { publish_id: publishId },
  });
  return (d.data as Record<string, unknown>) ?? {};
}

// Lista arquivos tt-* serviveis (debug/limpeza futura).
export function listTmpMedia(): string[] {
  try {
    return readdirSync(tmpdir()).filter((f) => /^tt-[\w.-]+\.(mp4|png)$/.test(f));
  } catch {
    return [];
  }
}
