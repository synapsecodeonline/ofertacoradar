import { prisma } from "@/lib/db";
import { isBot } from "@/lib/bots";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// POST /api/coupon { id: number }
// Registra Event "coupon_copy" — usuario copiou o codigo do cupom sem
// clicar no card (fluxo que nunca passa pelo /ir/ e por isso nao vira
// Click). Nao e KPI: type exato "coupon_copy", nao polui click/pageview.
export async function POST(req: Request) {
  try {
    if (!rateLimit(`coupon:${clientIp(req)}`, 60)) {
      return Response.json({ ok: true });
    }
    const body = (await req.json().catch(() => null)) as { id?: number } | null;
    const id = typeof body?.id === "number" ? body.id : NaN;
    if (!Number.isInteger(id) || id <= 0) {
      return Response.json({ ok: false }, { status: 400 });
    }
    // opt-out (/api/stats-off) e bot nao geram evento
    const cookie = req.headers.get("cookie") ?? "";
    const ua = req.headers.get("user-agent");
    if (cookie.includes("stats_off=1") || isBot(ua)) {
      return Response.json({ ok: true });
    }
    const sid = cookie.match(/ocr_sid=([^;]+)/)?.[1]?.slice(0, 60) ?? null;
    const referer = req.headers.get("referer")?.slice(0, 480) ?? null;
    // path = pagina onde o cupom foi copiado (referer same-origin)
    let path: string | null = null;
    try {
      const u = referer ? new URL(referer) : null;
      if (u && u.host === new URL(req.url).host) path = u.pathname + u.search;
    } catch {}
    await prisma.event
      .create({
        data: {
          type: "coupon_copy",
          productId: id,
          sessionId: sid,
          path: path?.slice(0, 300) ?? null,
          referer,
          userAgent: ua?.slice(0, 500) ?? null,
        },
      })
      .catch(() => {});
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: true });
  }
}
