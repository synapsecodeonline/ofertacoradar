import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin";
import { getTTToken } from "@/lib/tiktok";
import {
  getCreatorInfo,
  pickProduct,
  makeVideoFile,
  publishVideo,
  publishVideoDraft,
  fetchPostStatus,
} from "@/lib/tiktok-post";

export const dynamic = "force-dynamic";

// GET /api/tt-post           -> { connected, creator }
// GET /api/tt-post?product=1 -> oferta aleatoria { product, cardUrl }
// GET /api/tt-post?publish_id=.. -> status do post
// POST /api/tt-post          -> publica video (review + consent do user)

export async function GET(request: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const q = new URL(request.url).searchParams;

  const publishId = q.get("publish_id");
  if (publishId) {
    try {
      return NextResponse.json({ status: await fetchPostStatus(publishId) });
    } catch (e) {
      return NextResponse.json({ error: String(e).slice(0, 300) }, { status: 502 });
    }
  }

  if (q.get("product") === "1") {
    const p = await pickProduct();
    if (!p) return NextResponse.json({ error: "sem oferta elegivel" }, { status: 404 });
    return NextResponse.json({
      product: p,
      cardUrl: `/api/card/${p.id}?size=story&requireImage=1`,
    });
  }

  const token = await getTTToken();
  if (!token) {
    return NextResponse.json({ connected: false, creator: null });
  }
  try {
    const creator = await getCreatorInfo();
    return NextResponse.json({ connected: true, creator });
  } catch (e) {
    return NextResponse.json(
      { connected: true, creator: null, error: String(e).slice(0, 300) },
      { status: 200 },
    );
  }
}

export async function POST(request: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "json invalido" }, { status: 400 });
  }

  const productId = Number(body.productId);
  const draft = body.draft === true;
  const privacy = String(body.privacy_level ?? "");
  const title = String(body.title ?? "").trim();
  if (!productId || !title || (!draft && !privacy)) {
    return NextResponse.json(
      { error: "productId, title e privacy_level (ou draft) sao obrigatorios" },
      { status: 400 },
    );
  }
  // Consent obrigatorio — as guidelines exigem declaracao do usuario.
  if (body.consent !== true) {
    return NextResponse.json({ error: "consentimento obrigatorio" }, { status: 400 });
  }

  try {
    const { url } = await makeVideoFile(productId);
    const publishId = draft
      ? await publishVideoDraft(url, title)
      : await publishVideo(url, {
          title,
          privacy_level: privacy,
          disable_comment: body.disable_comment === true,
          disable_duet: body.disable_duet === true,
          disable_stitch: body.disable_stitch === true,
          brand_content_toggle: body.brand_content_toggle === true,
          brand_organic_toggle: body.brand_organic_toggle === true,
        });
    return NextResponse.json({ publish_id: publishId });
  } catch (e) {
    return NextResponse.json({ error: String(e).slice(0, 400) }, { status: 502 });
  }
}
