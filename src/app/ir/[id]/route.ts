import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/db";
import { getTrackedUrl } from "@/lib/shortener";
import { isBot } from "@/lib/bots";
import { siteUrl } from "@/lib/site";
import { hasAdminSession } from "@/lib/adminSession";
import { isExcludedIp } from "@/lib/excludedIps";
import { isExcludedUa } from "@/lib/excludedUa";
import { rateLimit, clientIp } from "@/lib/ratelimit";

// Slug bonito p/ URL de produto ML (/{slug}/p/MLB{id}) — o ML
// resolve pelo /p/ID, o slug e cosmetico. Minusculo, sem acento,
// espacos -> hifen.
function mlSlug(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    .replace(/-+$/g, "");
}

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/ir/[id]">,
) {
  const { id } = await ctx.params;
  // id nao numerico (ex.: /ir/busca de links antigos) -> home, sem 500
  if (!/^\d+$/.test(id)) {
    return NextResponse.redirect(`${siteUrl()}/`, 302);
  }
  const product = await prisma.product.findUnique({
    where: { id: Number(id), active: true },
  });

  if (!product) {
    return NextResponse.redirect(`${siteUrl()}/`, 302);
  }

  // registra o clique em background, pulando admin logado e bots.
  // Nao atrasa o redirect.
  // Hits filtrados (bot/IP excluido/UA excluido/opt-out/admin/flood) NAO
  // viram Click/Event normal — mas gravam Event "click_filtered:{motivo}"
  // para forense: uma compra de afiliado sem clique visivel pode ser
  // explicada (ex.: navegador interno do WhatsApp antes do fix do
  // bots.ts, ou scraper em rajada).
  after(async () => {
    const userAgent = request.headers.get("user-agent");
    const httpRef = request.headers.get("referer");
    const sid = request.cookies.get("ocr_sid")?.value;
    const srcParam = request.nextUrl.searchParams.get("src");

    // Atribuicao embutida no campo referer (sem coluna nova):
    // "referer_http|sid=..|src=..|utm_source=.." — permite saber de onde
    // veio o clique (pagina, campanha, sessao) sem mudar o schema.
    const parts: string[] = [];
    if (httpRef) parts.push(httpRef.slice(0, 200));
    if (sid) parts.push(`sid=${sid.slice(0, 60)}`);
    if (srcParam) parts.push(`src=${srcParam.slice(0, 60)}`);
    let utmSource: string | null = null;
    let utmMedium: string | null = null;
    let utmCampaign: string | null = null;
    try {
      const refUrl = httpRef ? new URL(httpRef) : null;
      for (const k of ["utm_source", "utm_medium", "utm_campaign"]) {
        const v = refUrl?.searchParams.get(k);
        if (v) parts.push(`${k}=${v.slice(0, 80)}`);
      }
      utmSource = refUrl?.searchParams.get("utm_source")?.slice(0, 120) ?? null;
      utmMedium = refUrl?.searchParams.get("utm_medium")?.slice(0, 120) ?? null;
      utmCampaign =
        refUrl?.searchParams.get("utm_campaign")?.slice(0, 120) ?? null;
    } catch {
      // referer invalido — ignora UTMs
    }
    const refererMeta = parts.join("|").slice(0, 480) || null;

    let filterReason: string | null = null;
    if (isBot(userAgent)) filterReason = "bot";
    // IP excluido (STATS_EXCLUDE_IPS) — ex: IP publico de casa
    else if (isExcludedIp(request)) filterReason = "ip";
    // UA excluido (STATS_EXCLUDE_UA) — ex: navegador do IG de um aparelho
    else if (isExcludedUa(userAgent)) filterReason = "ua";
    // dispositivo opt-out (/api/stats-off) — nao conta clique nem evento
    else if (request.cookies.get("stats_off")?.value === "1")
      filterReason = "optout";
    // admin logado (cookie admin_session) — nao conta proprio clique
    else if (hasAdminSession(request.headers.get("cookie")))
      filterReason = "admin";
    // sem sessao: cookie ocr_sid so existe depois que uma pagina carrega
    // (PageViewTracker). Milhares de cliques/dia sem sid = scraper
    // batendo direto em /ir/ com UA de browser real — nao e visitante.
    else if (!sid) filterReason = "nosid";
    // flood: rajada de cliques — UA generico de scraper passa pelo
    // isBot, o volume denuncia. Tres tetos por IP (in-memory): 20
    // cliques/min (humano real clica poucos cards por minuto — cada
    // clique sai do site e volta), 120/hora agregado (pega scraper
    // que divide cliques entre sessoes sid rotativas — caso real de
    // 02/12: 40 cliques em 1min com 4 sids) e 20/hora por sessao
    // (banco). Generoso pra humano, corta bot em rajada. Redirect
    // nunca e bloqueado — excesso so vira click_filtered:flood.
    if (!filterReason) {
      const ip = clientIp(request);
      if (
        !rateLimit(`ir:${ip}`, 20) ||
        !rateLimit(`irh:${ip}`, 120, 3_600_000)
      ) {
        filterReason = "flood";
      } else if (sid) {
        const recentClicks = await prisma.click
          .count({
            where: {
              createdAt: { gte: new Date(Date.now() - 3_600_000) },
              referer: { contains: `sid=${sid}` },
            },
          })
          .catch(() => 0);
        if (recentClicks >= 20) filterReason = "flood";
      }
    }
    if (filterReason) {
      await prisma.event
        .create({
          data: {
            type: `click_filtered:${filterReason}`,
            productId: product.id,
            sessionId: sid?.slice(0, 60) ?? null,
            path: `/produto/${product.id}`,
            referer: refererMeta,
            userAgent: userAgent?.slice(0, 500) ?? null,
            utmSource: utmSource ?? srcParam?.slice(0, 120) ?? null,
            utmMedium,
            utmCampaign,
          },
        })
        .catch(() => {});
      return;
    }
    await prisma.click
      .create({
        data: {
          productId: product.id,
          referer: refererMeta,
          userAgent: userAgent?.slice(0, 500),
        },
      })
      .catch(() => {});

    // Evento estruturado (tabela Event) — fallback silencioso se ainda
    // nao migrada. Permite funil click -> sessao -> UTM por produto.
    await prisma.event
      .create({
        data: {
          type: "click",
          productId: product.id,
          sessionId: sid?.slice(0, 60) ?? null,
          path: `/produto/${product.id}`,
          referer: httpRef?.slice(0, 480) ?? null,
          userAgent: userAgent?.slice(0, 500) ?? null,
          utmSource: utmSource ?? srcParam?.slice(0, 120) ?? null,
          utmMedium,
          utmCampaign,
        },
      })
      .catch(() => {});
  });

  // Mercado Livre: programa de afiliados proprio (independente da Lomadee).
  // Com ML_AFFILIATE_TOOL configurado, monta a URL no padrao oficial do
  // painel de afiliados do ML: /{slug}/p/{catalogId}?matt_tool_id=...&
  // matt_event_ts&matt_d2id&matt_tracing_id&tracking_id — os params de
  // tracking sao UUIDs/timestamp gerados por clique, como o ML emite.
  // matt_tool/matt_word legados vao junto como hedge (ML ignora extras).
  if (product.externalId?.startsWith("ml:")) {
    const toolId = process.env.ML_AFFILIATE_TOOL;
    const catalogId = product.externalId.slice(3);
    if (toolId && catalogId) {
      const slug = mlSlug(product.title ?? "");
      const target = new URL(
        `https://www.mercadolivre.com.br${slug ? `/${slug}` : ""}/p/${catalogId}`,
      );
      target.searchParams.set("matt_tool_id", toolId);
      target.searchParams.set("matt_event_ts", String(Date.now()));
      target.searchParams.set("matt_d2id", crypto.randomUUID());
      target.searchParams.set("matt_tracing_id", crypto.randomUUID());
      target.searchParams.set("tracking_id", crypto.randomUUID());
      target.searchParams.set("matt_tool", toolId);
      const word = process.env.ML_AFFILIATE_WORD;
      if (word) target.searchParams.set("matt_word", word);
      const source = request.nextUrl.searchParams.get("src");
      if (source) target.searchParams.set("utm_source", source);
      return NextResponse.redirect(target, 302);
    }
  }

  // Amazon: garante o Partner Tag no redirect — a comissao so conta
  // com ?tag= valido. affiliateUrl ja vem com tag do sync; aqui e
  // reforco caso o produto tenha sido criado sem ela.
  if (product.externalId?.startsWith("amz:")) {
    const target = new URL(product.affiliateUrl ?? product.url);
    target.searchParams.set("tag", process.env.AMZ_TAG ?? "synapsecodeon-20");
    // Mesmos params do link gerado pelo SiteStripe (GetLink)
    target.searchParams.set("linkCode", "ogi");
    target.searchParams.set("th", "1");
    target.searchParams.set("psc", "1");
    const source = request.nextUrl.searchParams.get("src");
    if (source) target.searchParams.set("utm_source", source);
    return NextResponse.redirect(target, 302);
  }

  // Produtos do catalogo nao tem link de afiliado pronto:
  // gera um lmdee.link rastreado na hora (cacheado) ou cai na URL direta.
  // Todo produto ativo foi validado com lmdeeTracking — se a loja quebra
  // com o parametro, o validador ja desativou o produto.
  if (!product.affiliateUrl && product.organizationId) {
    const tracked = await getTrackedUrl(product.url, product.organizationId);
    return NextResponse.redirect(tracked ?? product.url, 302);
  }

  const target = new URL(product.affiliateUrl ?? product.url);
  const source = request.nextUrl.searchParams.get("src");
  if (source) target.searchParams.set("utm_source", source);

  return NextResponse.redirect(target, 302);
}
