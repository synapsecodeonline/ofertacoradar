import { NextRequest, NextResponse } from "next/server";
import { readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";

export const dynamic = "force-dynamic";

// Serve arquivos temporarios tt-* do os.tmpdir() — o TikTok baixa a
// midia daqui via PULL_FROM_URL (dominio verificado). Publico de
// proposito (o crawler do TikTok nao tem sessao); o nome e imprevisivel
// e o arquivo some no proximo reboot do container.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ name: string }> },
) {
  const { name } = await params;
  const safe = basename(name);
  if (!/^tt-[\w.-]+\.(mp4|png)$/.test(safe)) {
    return new NextResponse("not found", { status: 404 });
  }
  const file = join(tmpdir(), safe);
  if (!existsSync(file) || statSync(file).size === 0) {
    return new NextResponse("not found", { status: 404 });
  }
  const buf = readFileSync(file);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": safe.endsWith(".mp4") ? "video/mp4" : "image/png",
      "Content-Length": String(buf.length),
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
