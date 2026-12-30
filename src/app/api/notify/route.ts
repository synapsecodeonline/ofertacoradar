import { after } from "next/server";
import { prisma } from "@/lib/db";
import { isBot } from "@/lib/bots";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { maybeQueueAlertScrape } from "@/lib/alert-scrape";

export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// POST /api/notify { email, productId? } ou { email, query }
// productId → alerta de preco (Subscriber). query → "avise-me quando
// tiver" para termo de busca sem resultado (SearchAlert).
export async function POST(req: Request) {
  try {
    if (!rateLimit(`notify:${clientIp(req)}`, 10)) {
      return Response.json({ ok: true });
    }
    if (isBot(req.headers.get("user-agent"))) {
      return Response.json({ ok: true });
    }
    const body = (await req.json().catch(() => null)) as {
      email?: string;
      productId?: number;
      query?: string;
      targetPrice?: number;
    } | null;
    const email = body?.email?.trim().toLowerCase().slice(0, 200) ?? "";
    if (!EMAIL_RE.test(email)) {
      return Response.json(
        { ok: false, error: "E-mail inválido" },
        { status: 400 },
      );
    }
    const productId =
      typeof body?.productId === "number" && body.productId > 0
        ? body.productId
        : null;
    const query = body?.query?.trim().replace(/\s+/g, " ").slice(0, 120) ?? "";

    try {
      if (query.length >= 2 && query.length <= 120) {
        const q = query.toLowerCase();
        await prisma.searchAlert.upsert({
          where: { email_query: { email, query: q } },
          create: { email, query: q },
          update: {},
        });
        // Tambem entra na lista de assinantes — quem deixou email
        // pra "achar produto" quer receber ofertas, ponto.
        await prisma.subscriber.upsert({
          where: { email },
          create: { email },
          update: {},
        });
        // Ja dispara scrape direcionado (ML+Amazon) na hora — os
        // produtos entram no catalogo em ~10-20min e o job diario
        // manda o email. Cap diario anti-abuso dentro do helper.
        after(() => maybeQueueAlertScrape(q));
        return Response.json({ ok: true });
      }
      if (productId) {
        // Alerta de preco por produto: tabela propria (email pode
        // seguir varios produtos — Subscriber.email e unique).
        // targetPrice opcional: "avise-me quando chegar a R$X".
        const targetPrice =
          typeof body?.targetPrice === "number" &&
          Number.isFinite(body.targetPrice) &&
          body.targetPrice > 0 &&
          body.targetPrice < 10_000_000
            ? body.targetPrice
            : null;
        await prisma.priceAlert.upsert({
          where: { email_productId: { email, productId } },
          create: { email, productId, targetPrice },
          // resubmissao sem alvo nao apaga um alvo ja cadastrado
          update: targetPrice != null ? { targetPrice } : {},
        });
        // Se ja esta no preco-alvo, avisa na hora em vez de esperar
        // o cron diario — UX muito melhor ("ja esta nesse preco!").
        if (targetPrice != null) {
          const p = await prisma.product.findUnique({
            where: { id: productId },
            select: { price: true },
          });
          if (p?.price != null && p.price <= targetPrice) {
            return Response.json({ ok: true, alreadyAtPrice: true });
          }
        }
        // Garante o email na lista do digest semanal tambem.
        await prisma.subscriber.upsert({
          where: { email },
          create: { email },
          update: {},
        });
      } else {
        await prisma.subscriber.upsert({
          where: { email },
          create: { email },
          update: {},
        });
      }
      return Response.json({ ok: true });
    } catch {
      return Response.json(
        { ok: false, error: "Indisponível no momento" },
        { status: 503 },
      );
    }
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
