import { createReadStream, existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { Readable } from "node:stream";

// Serve arquivos gerados por scripts (kit, cupons, reels) para URLs
// publicas consumidas por APIs externas (Instagram Graph API etc.).
// Os arquivos vivem no host em ./media e sao montados read-only em
// MEDIA_DIR (default /app/media) via docker-compose.

const MEDIA_DIR = process.env.MEDIA_DIR ?? "/app/media";
const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
};

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ name: string }> },
) {
  const { name } = await ctx.params;
  const safe = normalize(name).replace(/^(\.\.[/\\])+/, "");
  if (safe.includes("..") || safe.includes("/")) {
    return new Response("not found", { status: 404 });
  }
  const file = join(MEDIA_DIR, safe);
  const ext = safe.slice(safe.lastIndexOf(".")).toLowerCase();
  const type = MIME[ext];
  if (!type || !existsSync(file) || !statSync(file).isFile()) {
    return new Response("not found", { status: 404 });
  }
  const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(statSync(file).size),
      "Cache-Control": "public, max-age=86400",
    },
  });
}
