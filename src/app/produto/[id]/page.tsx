import { notFound } from "next/navigation";
import Link from "next/link";
import { after } from "next/server";
import { cache } from "react";
import type { Metadata } from "next";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { maybeSyncLomadee, maybeSyncML } from "@/lib/syncer";
import { maybeSyncAmazon } from "@/lib/amazon";
import { cleanTitle, discountPercent, formatPrice, imgSrc, merchantSlug, plainText } from "@/lib/format";
import { urgencyLabel } from "@/lib/urgency";
import { categoryLabel, canonicalCategory } from "@/lib/categories";
import { siteUrl, SITE_NAME } from "@/lib/site";
import CopyCoupon from "@/components/CopyCoupon";
import CountdownTimer from "@/components/CountdownTimer";
import PriceChart from "@/components/PriceChart";
import ProductCard from "@/components/ProductCard";
import { CARD_SELECT } from "@/lib/card-select";
import { IconArrowRight, IconCheck, IconFlame, IconShield, IconTag } from "@/components/Icons";
import ShareButtons from "@/components/ShareButtons";
import InstagramCaption from "@/components/InstagramCaption";
import BackButton from "@/components/BackButton";
import NotifyForm from "@/components/NotifyForm";
import ScrollToTop from "@/components/ScrollToTop";
import { instagramCaption } from "@/lib/instagram";
import { isAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// cache(): generateMetadata e a pagina pedem o mesmo produto — sem
// isso cada pageview de /produto/[id] faz 2 findUnique identicos.
const getProduct = cache(async (id: number) =>
  prisma.product.findUnique({ where: { id } }),
);

export async function generateMetadata({
  params,
}: PageProps<"/produto/[id]">): Promise<Metadata> {
  const { id } = await params;
  const product = await getProduct(Number(id)).catch(() => null);
  if (!product || !product.active) return {};

  const title = cleanTitle(product.title);
  const description =
    (product.description ? plainText(product.description, 160) : "") ||
    `Oferta de ${title}${product.merchant ? ` na ${product.merchant}` : ""} com desconto. Aproveite antes que acabe.`;

  return {
    title,
    description,
    alternates: { canonical: `${siteUrl()}/produto/${product.id}` },
    openGraph: {
      type: "website",
      locale: "pt_BR",
      title,
      description,
      images: product.imageUrl ? [product.imageUrl] : undefined,
    },
  };
}

export default async function ProductPage({
  params,
}: PageProps<"/produto/[id]">) {
  const { id } = await params;
  const product = await getProduct(Number(id));
  if (!product || !product.active) notFound();

  // Cards para redes sociais: só para admin logado
  const isLoggedIn = await isAdmin();

  // Retornar a promise e obrigatorio: sem isso o after() resolve na
  // hora e a function congela apos a resposta, matando o sync.
  after(() =>
    Promise.all([
      maybeSyncLomadee().catch(() => {}),
      maybeSyncML().catch(() => {}),
      maybeSyncAmazon().catch(() => {}),
    ]),
  );

  const discount = discountPercent(product.price, product.oldPrice);
  const displayTitle = cleanTitle(product.title);
  const saving =
    product.price != null &&
    product.oldPrice != null &&
    product.oldPrice > product.price
      ? product.oldPrice - product.price
      : null;
  const urgent = urgencyLabel(product.endsAt);
  const showCountdown =
    // eslint-disable-next-line react-hooks/purity -- pagina e dinamica (force-dynamic)
    product.endsAt && product.endsAt.getTime() - Date.now() < 7 * 86_400_000;

  // Prova social real: cliques registrados em /ir/[id]
  const [totalClicks, lowAgg, lowState, priceHistory] = await Promise.all([
    prisma.click.count({ where: { productId: product.id } }),
    // Menor preco do historico (tabela PriceHistory apos migracao)
    prisma.priceHistory
      .aggregate({
        where: { productId: product.id },
        _min: { price: true },
      })
      .catch(() => null),
    // Fallback: SyncState KV (lp:externalId) ate a migracao rodar
    product.externalId
      ? prisma.syncState
          .findUnique({ where: { key: `lp:${product.externalId}` } })
          .catch(() => null)
      : Promise.resolve(null),
    // Historico de preco p/ o grafico (mais recente primeiro; inverte na render)
    prisma.priceHistory.findMany({
      where: { productId: product.id },
      orderBy: { recordedAt: "desc" },
      take: 120,
      select: { price: true, recordedAt: true },
    }),
  ]);
  const lowestEver =
    lowAgg?._min?.price ??
    (lowState?.phase ? Number(lowState.phase) : null);

  // Razoes objetivas para comprar por aqui (todas derivadas de dados reais)
  const reasons: string[] = [];
  if (discount !== null && discount >= 10)
    reasons.push(`${discount}% de desconto em relação ao preço original`);
  if (saving !== null && saving >= 1)
    reasons.push(`Economia de ${formatPrice(saving, product.currency)} agora`);
  if (product.couponCode)
    reasons.push(`Cupom ${product.couponCode} exclusivo para copiar`);
  // eslint-disable-next-line react-hooks/purity -- pagina e dinamica (force-dynamic)
  if (product.endsAt && product.endsAt.getTime() - Date.now() < 48 * 3_600_000)
    reasons.push("Oferta termina nas próximas 48 horas");
  if (product.merchant)
    reasons.push(`Compra direta e segura na ${product.merchant}`);
  if (totalClicks >= 3)
    reasons.push(`${totalClicks} pessoas já aproveitaram esta oferta`);

  const prefix = product.externalId?.startsWith("camp-lomadee:")
    ? "camp-lomadee:"
    : product.externalId?.startsWith("prod-lomadee:")
      ? "prod-lomadee:"
      : product.externalId?.startsWith("ml:")
        ? "ml:"
        : product.externalId?.startsWith("aw:")
          ? "aw:"
          : null;
  const baseWhere: Prisma.ProductWhereInput = {
    active: true,
    isRx: false,
    ...(prefix ? { externalId: { startsWith: prefix } } : {}),
    AND: [
      { OR: [{ price: null }, { price: { not: 0 } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
    ],
    NOT: { id: product.id },
  };

  // Prioriza mesma loja; completa com mesma categoria
  const [sameMerchant, sameCategory] = await Promise.all([
    product.merchant
      ? prisma.product.findMany({
          where: { ...baseWhere, merchant: product.merchant },
          orderBy: { discountPct: { sort: "desc", nulls: "last" } },
          take: 4,
          select: CARD_SELECT,
        })
      : Promise.resolve([]),
    product.category
      ? prisma.product.findMany({
          where: {
            ...baseWhere,
            category: product.category,
            ...(product.merchant ? { NOT: { merchant: product.merchant } } : {}),
          },
          orderBy: { discountPct: { sort: "desc", nulls: "last" } },
          take: 4,
          select: CARD_SELECT,
        })
      : Promise.resolve([]),
  ]);
  const related = [...sameMerchant, ...sameCategory].slice(0, 4);

  const productUrl = `${siteUrl()}/produto/${product.id}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        name: displayTitle,
        description: product.description
          ? plainText(product.description, 300)
          : undefined,
        image: product.imageUrl ?? undefined,
        brand: product.merchant
          ? { "@type": "Brand", name: product.merchant }
          : undefined,
        offers: {
          "@type": "Offer",
          url: productUrl,
          priceCurrency: product.currency || "BRL",
          ...(product.price != null ? { price: product.price } : {}),
          availability: "https://schema.org/InStock",
          ...(product.endsAt ? { validThrough: product.endsAt.toISOString() } : {}),
          seller: product.merchant
            ? { "@type": "Organization", name: product.merchant }
            : { "@type": "Organization", name: SITE_NAME },
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Início",
            item: siteUrl(),
          },
          ...(product.category
            ? [
                {
                  "@type": "ListItem",
                  position: 2,
                  name: categoryLabel(product.category),
                  item: `${siteUrl()}/categoria/${canonicalCategory(product.category)}`,
                },
              ]
            : []),
          {
            "@type": "ListItem",
            position: product.category ? 3 : 2,
            name: displayTitle,
            item: productUrl,
          },
        ],
      },
    ],
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-4 py-8">
      <ScrollToTop />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {/* Breadcrumb */}
      <nav className="flex items-center gap-1.5 text-xs font-medium text-zinc-400" aria-label="Breadcrumb">
        <Link href="/" className="transition-colors hover:text-emerald-600">
          Início
        </Link>
        <span>/</span>
        {product.category ? (
          <>
            <Link
              href={`/categoria/${canonicalCategory(product.category)}`}
              className="transition-colors hover:text-emerald-600"
            >
              {categoryLabel(product.category)}
            </Link>
            <span>/</span>
          </>
        ) : null}
        <span className="max-w-56 truncate text-zinc-500">{displayTitle}</span>
      </nav>
      <div className="-mt-3">
        <BackButton />
      </div>

      <div className="grid gap-8 md:grid-cols-2 md:gap-10">
        <div className="relative aspect-square overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          {product.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={imgSrc(product.imageUrl)}
              alt={displayTitle}
              className="h-full w-full object-contain p-10"
              decoding="async"
              fetchPriority="high"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-zinc-300 dark:text-zinc-700">
              <IconTag className="h-16 w-16" />
            </div>
          )}
          {discount !== null && (
            <span className="absolute left-4 top-4 rounded-xl bg-gradient-to-br from-red-500 to-red-600 px-3.5 py-1.5 text-sm font-extrabold text-white shadow-lg">
              -{discount}%
            </span>
          )}
          {product.couponCode && (
            <span className="absolute bottom-4 left-4 rounded-lg border border-dashed border-amber-400/50 bg-zinc-900/90 px-2.5 py-1 font-mono text-xs font-bold text-amber-300 backdrop-blur-sm">
              {product.couponCode}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2.5">
          {product.category && (
            <Link
              href={`/categoria/${canonicalCategory(product.category)}`}
              className="w-fit rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
            >
              {categoryLabel(product.category)}
            </Link>
          )}
          <h1 className="text-2xl font-extrabold leading-tight sm:text-3xl">
            {displayTitle}
          </h1>
          {product.merchant && (
            <Link
              href={`/loja/${merchantSlug(product.merchant)}`}
              className="inline-flex w-fit items-center rounded-full bg-zinc-100 px-3 py-1 text-xs font-bold text-zinc-600 transition-colors hover:bg-emerald-100 hover:text-emerald-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
            >
              {product.merchant}
            </Link>
          )}

          {(product.price != null ||
            (product.oldPrice != null &&
              product.oldPrice > (product.price ?? 0))) && (
            <div className="flex items-baseline gap-3">
              {product.price != null && (
                <span className="text-4xl font-extrabold tracking-tight text-emerald-600 dark:text-emerald-400">
                  {formatPrice(product.price, product.currency)}
                </span>
              )}
              {product.oldPrice != null &&
                product.oldPrice > (product.price ?? 0) && (
                  <>
                    <span className="text-lg text-zinc-400 line-through">
                      {formatPrice(product.oldPrice, product.currency)}
                    </span>
                    {discount !== null && (
                      <span className="rounded-full bg-red-600 px-2 py-0.5 text-sm font-bold text-white">
                        -{discount}%
                      </span>
                    )}
                  </>
                )}
            </div>
          )}

          {saving !== null && saving >= 1 && (
            <p className="w-fit rounded-lg bg-emerald-50 px-3 py-1.5 text-sm font-bold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
              💰 Você economiza {formatPrice(saving, product.currency)}
              {discount !== null ? ` (${discount}%)` : ""} com esta oferta
            </p>
          )}

          {lowestEver != null &&
            product.price != null &&
            lowestEver < product.price * 0.98 && (
              <p className="w-fit rounded-lg bg-sky-50 px-3 py-1.5 text-sm font-bold text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">
                📉 Menor preço já visto: {formatPrice(lowestEver, product.currency)}
                {product.price > lowestEver
                  ? ` — hoje está ${formatPrice(product.price - lowestEver, product.currency)} acima`
                  : ""}
              </p>
            )}

          {totalClicks >= 3 && (
            <p className="flex w-fit items-center gap-1.5 text-sm font-bold text-orange-600 dark:text-orange-400">
              <IconFlame className="h-4 w-4" />
              {totalClicks} pessoas já aproveitaram esta oferta
            </p>
          )}

          {/* eslint-disable-next-line react-hooks/purity -- pagina e dinamica (force-dynamic) */}
          {product.endsAt && product.endsAt.getTime() > Date.now() && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-amber-600">
                Oferta termina em
              </span>
              {showCountdown ? (
                <CountdownTimer endsAt={product.endsAt.toISOString()} />
              ) : urgent ? (
                <p className="w-fit rounded-lg bg-amber-100 px-3 py-1.5 text-sm font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                  ⏰ {urgent} — aproveite antes que acabe
                </p>
              ) : null}
            </div>
          )}

          {product.couponCode && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold text-zinc-600 dark:text-zinc-300">
                Cupom de desconto:
              </span>
              <CopyCoupon code={product.couponCode} productId={product.id} />
            </div>
          )}

          {product.description && (
            <p className="whitespace-pre-line text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              {plainText(product.description)}
            </p>
          )}

          {priceHistory.length >= 2 && (
            <div className="rounded-2xl border border-zinc-200/70 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
              <p className="mb-3 text-xs font-extrabold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
                Histórico de preço
              </p>
              <PriceChart points={priceHistory} currency={product.currency} />
            </div>
          )}
          </div>

          {/* Por que aproveitar agora */}
          {reasons.length > 0 && (
            <div className="rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/20">
              <p className="mb-2.5 text-xs font-extrabold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                Por que aproveitar agora
              </p>
              <ul className="flex flex-col gap-2">
                {reasons.map((r) => (
                  <li
                    key={r}
                    className="flex items-start gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    <IconCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    {r}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* CTA */}
          <div className="flex flex-col gap-3">
            <a
              href={`/ir/${product.id}?src=produto`}
              className="group/cta inline-flex h-14 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-lg font-bold text-white shadow-lg shadow-emerald-600/30 transition-all hover:shadow-xl hover:shadow-emerald-600/40 active:scale-[0.99]"
            >
              {product.couponCode
                ? "Ir para a loja e usar cupom"
                : "Ver oferta na loja"}
              <IconArrowRight className="h-5 w-5 transition-transform group-hover/cta:translate-x-0.5" />
            </a>

            {/* Selos de confianca */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="flex flex-col items-center gap-1 rounded-xl bg-zinc-100/80 px-2 py-2.5 dark:bg-zinc-900">
                <IconCheck className="h-4 w-4 text-emerald-600" />
                <span className="text-[10px] font-semibold leading-tight text-zinc-500 dark:text-zinc-400">
                  Oferta verificada
                </span>
              </div>
              <div className="flex flex-col items-center gap-1 rounded-xl bg-zinc-100/80 px-2 py-2.5 dark:bg-zinc-900">
                <IconShield className="h-4 w-4 text-emerald-600" />
                <span className="text-[10px] font-semibold leading-tight text-zinc-500 dark:text-zinc-400">
                  Compra na loja oficial
                </span>
              </div>
              <div className="flex flex-col items-center gap-1 rounded-xl bg-zinc-100/80 px-2 py-2.5 dark:bg-zinc-900">
                <IconTag className="h-4 w-4 text-emerald-600" />
                <span className="text-[10px] font-semibold leading-tight text-zinc-500 dark:text-zinc-400">
                  Sem custo extra
                </span>
              </div>
            </div>
            <ShareButtons
              url={`${siteUrl()}/produto/${product.id}`}
              title={displayTitle}
            />
            {isLoggedIn && (
              <>
                <div className="flex items-center gap-2">
                  <a
                    href={`/api/card/${product.id}`}
                    download={`oferta-${product.id}-feed.png`}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-sm font-semibold text-zinc-700 transition-all hover:border-pink-300 hover:text-pink-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-pink-700"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-pink-500" aria-hidden>
                  <rect x="3" y="3" width="18" height="18" rx="5" />
                  <circle cx="12" cy="12" r="4" />
                  <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                </svg>
                Imagem p/ feed
              </a>
              <a
                href={`/api/card/${product.id}?size=story`}
                download={`oferta-${product.id}-story.png`}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-sm font-semibold text-zinc-700 transition-all hover:border-pink-300 hover:text-pink-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-pink-700"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-pink-500" aria-hidden>
                  <rect x="7" y="2" width="10" height="20" rx="2.5" />
                  <path d="M11 18h2" />
                </svg>
                Imagem p/ story
              </a>
            </div>
            <InstagramCaption
              caption={instagramCaption(
                {
                  title: displayTitle,
                  price: product.price,
                  oldPrice: product.oldPrice,
                  currency: product.currency,
                  merchant: product.merchant,
                  couponCode: product.couponCode,
                  discountPct: product.discountPct,
                  category: product.category,
                },
              )}
            />
              </>
            )}
          </div>

          {/* Captura de email: alerta de queda de preco */}
          <NotifyForm productId={product.id} currentPrice={product.price} />

          {/* Como usar o cupom */}
          {product.couponCode && (
            <div className="rounded-2xl border border-amber-200/70 bg-amber-50/60 p-4 dark:border-amber-900/50 dark:bg-amber-950/20">
              <p className="mb-2.5 text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                Como usar o cupom
              </p>
              <ol className="flex flex-col gap-1.5 text-xs text-zinc-600 dark:text-zinc-300">
                <li className="flex gap-2">
                  <span className="font-bold text-amber-600">1.</span>
                  Clique em “Ir para a loja” acima
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-amber-600">2.</span>
                  Copie o código{" "}
                  <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                    {product.couponCode}
                  </code>{" "}
                  e cole no checkout
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-amber-600">3.</span>
                  Confira o desconto aplicado antes de finalizar
                </li>
              </ol>
            </div>
          )}
        </div>
      </div>

      {related.length > 0 && (
        <section>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xl font-bold">
              {sameMerchant.length > 0 ? "Mais ofertas da loja" : "Ofertas relacionadas"}
            </h2>
            {product.category && (
              <Link
                href={`/categoria/${canonicalCategory(product.category)}`}
                className="text-sm font-semibold text-emerald-600 transition-colors hover:text-emerald-700"
              >
                Ver todas →
              </Link>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {related.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      {/* CTA fixo no mobile */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200 bg-white/90 px-4 py-3 backdrop-blur-lg md:hidden dark:border-zinc-800 dark:bg-zinc-950/90">
        <div className="mx-auto flex max-w-4xl items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            {product.price != null && (
              <span className="truncate text-lg font-extrabold leading-none text-emerald-600 dark:text-emerald-400">
                {formatPrice(product.price, product.currency)}
              </span>
            )}
            <span className="truncate text-xs text-zinc-500">
              {product.merchant ?? displayTitle}
            </span>
          </div>
          <a
            href={`/ir/${product.id}`}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-5 text-sm font-bold text-white shadow-lg shadow-emerald-600/30"
          >
            {product.couponCode ? "Usar cupom" : "Ver oferta"}
            <IconArrowRight className="h-4 w-4" />
          </a>
        </div>
      </div>
      {/* respiro para o CTA fixo no mobile */}
      <div className="h-20 md:hidden" />
    </div>
  );
}
