import { prisma } from "@/lib/db";
import { hasAdminSession } from "@/lib/adminSession";
import { isBot } from "@/lib/bots";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { isExcludedIp } from "@/lib/excludedIps";
import { isExcludedUa } from "@/lib/excludedUa";

export const dynamic = "force-dynamic";

// POST /api/pv { path: "/?aba=ml" }
// Registra um pageview na tabela Event.
export async function POST(req: Request) {
  try {
    // flood de pageviews falsos inflaria as estatisticas —
    // 60/min por IP e generoso para uso real
    if (!rateLimit(`pv:${clientIp(req)}`, 60)) {
      return Response.json({ ok: true });
    }
    const body = (await req.json().catch(() => null)) as {
      path?: string;
      sid?: string;
      utm?: Record<string, string>;
    } | null;
    const path = typeof body?.path === "string" ? body.path : "";
    if (!path.startsWith("/") || path.length > 300) {
      return Response.json({ ok: false }, { status: 400 });
    }
    // pula assets internos e o proprio endpoint
    if (path.startsWith("/api/") || /\.(png|jpe?g|webp|svg|ico|css|js)$/i.test(path)) {
      return Response.json({ ok: true });
    }

    // IP excluido (STATS_EXCLUDE_IPS) — ex: IP publico de casa
    const userAgent = req.headers.get("user-agent");
    if (process.env.PV_DEBUG_IP) {
      console.log(`[pv] ip=${clientIp(req)} excluido=${isExcludedIp(req) || isExcludedUa(userAgent)} ua=${(userAgent ?? "").slice(0, 80)}`);
    }
    if (isExcludedIp(req) || isExcludedUa(userAgent)) {
      return Response.json({ ok: true });
    }

    // dispositivo opt-out (cookie stats_off, setado via /api/stats-off)
    if (req.headers.get("cookie")?.includes("stats_off=1")) {
      return Response.json({ ok: true });
    }

    // bots/crawlers nao sao visitas reais
    if (isBot(userAgent)) {
      return Response.json({ ok: true });
    }

    // nao contabiliza pageview do proprio admin logado
    // (cookie admin_session — verificacao de assinatura nao e necessaria
    // aqui: um cookie forjado so pularia a propria contagem)
    if (hasAdminSession(req.headers.get("cookie"))) {
      return Response.json({ ok: true });
    }

    const utm = body?.utm && typeof body.utm === "object" ? body.utm : {};
    const pick = (k: string) =>
      typeof utm[k] === "string" ? (utm[k] as string).slice(0, 120) : null;

    // Tabela Event real (apos migration-events.sql). Fallback: hack do
    // produto sentinela enquanto a tabela nao existir.
    // Funil por produto: pageview em /produto/[id] carrega o productId
    const pvProductMatch = path.match(/^\/produto\/(\d+)/);
    const eventProductId = pvProductMatch ? Number(pvProductMatch[1]) : null;

    try {
      await prisma.event.create({
        data: {
          type: "pageview",
          path: path.slice(0, 300),
          productId: eventProductId,
          sessionId: typeof body?.sid === "string" ? body.sid.slice(0, 60) : null,
          referer: req.headers.get("referer")?.slice(0, 480) ?? null,
          userAgent: userAgent?.slice(0, 300) ?? null,
          utmSource: pick("utm_source") ?? pick("utmSource"),
          utmMedium: pick("utm_medium") ?? pick("utmMedium"),
          utmCampaign: pick("utm_campaign") ?? pick("utmCampaign"),
        },
      });
    } catch {
      // nunca derruba a request por causa de analytics
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
