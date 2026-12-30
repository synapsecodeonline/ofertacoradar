import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { memoTtl } from "@/lib/memo";
import { CARD_SELECT } from "@/lib/card-select";
import { searchTerms, foldTerm } from "@/lib/search-terms";
import { topSearches } from "@/lib/searches";
import { siteUrl, SITE_NAME } from "@/lib/site";
import ProductCard from "@/components/ProductCard";
import { IconSearch } from "@/components/Icons";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 48;

// Mesmo escopo das listagens publicas (home/ofertas/categoria).
const SCOPE: Prisma.ProductWhereInput = {
  active: true,
  imageUrl: { not: null },
  isRx: false,
  OR: [
    { externalId: { startsWith: "prod-lomadee:" } },
    { externalId: { startsWith: "camp-lomadee:" } },
    { externalId: { startsWith: "ml:" } },
    { externalId: { startsWith: "aw:" } },
    { externalId: { startsWith: "amz:" } },
  ],
  AND: [
    { OR: [{ price: null }, { price: { not: 0 } }] },
    { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
  ],
};

function termsOf(raw: string): { display: string; folded: string[] } {
  // params chega decodificado pelo Next — nao decodificar de novo.
  const display = raw.replace(/\s+/g, " ").trim().slice(0, 80);
  const terms = searchTerms(display);
  return { display, folded: terms.map(foldTerm) };
}

function whereFor(folded: string[]): Prisma.ProductWhereInput {
  return {
    ...SCOPE,
    AND: [
      ...(SCOPE.AND as Prisma.ProductWhereInput[]),
      ...folded.map((t) => ({
        searchText: { contains: t, mode: "insensitive" as const },
      })),
    ],
  };
}

// Count memoizado 5min — generateMetadata e a pagina consultam o
// mesmo numero; pageviews de crawler nao podem virar 2 ILIKEs/page.
function countFor(folded: string[]): Promise<number> {
  return memoTtl(`busca-count:${folded.join("|")}`, 5 * 60_000, async () =>
    String(await prisma.product.count({ where: whereFor(folded) })),
  ).then(Number);
}

// Canonical sempre na forma folded (minuscula, sem acento): /busca/IPhone
// e /busca/iphone servem o mesmo conteudo — um so canonical evita
// diluicao por variantes de caixa/acento.
function canonicalFor(display: string): string {
  return `/busca/${encodeURIComponent(foldTerm(display))}`;
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<"/busca/[termo]"> & {
  searchParams: Promise<{ pagina?: string }>;
}): Promise<Metadata> {
  const { termo } = await params;
  const { pagina } = await searchParams;
  const { display, folded } = termsOf(termo);
  if (!display || folded.length === 0) return {};
  const page = Math.max(1, Number(pagina) || 1);
  const canonical =
    page === 1
      ? canonicalFor(display)
      : `${canonicalFor(display)}?pagina=${page}`;

  const total = await countFor(folded);
  const n = total.toLocaleString("pt-BR");
  const title = `Ofertas de ${display} — ${n} produtos com desconto`;
  const description = `${n} ofertas de ${display.toLowerCase()} verificadas diariamente — preços atualizados, cupons quando disponíveis e links diretos para comprar com desconto no ${SITE_NAME}.`;
  return {
    title,
    description,
    alternates: { canonical },
    robots: total === 0 ? { index: false } : undefined,
    openGraph: {
      type: "website",
      locale: "pt_BR",
      title: `${title} | ${SITE_NAME}`,
      description,
      images: [
        {
          url: `/api/og?t=${encodeURIComponent(`Ofertas de ${display}`)}`,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
  };
}

export default async function BuscaPage({
  params,
  searchParams,
}: PageProps<"/busca/[termo]"> & {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { termo } = await params;
  const { pagina } = await searchParams;
  const { display, folded } = termsOf(termo);
  if (!display || folded.length === 0) notFound();

  const page = Math.max(1, Number(pagina) || 1);
  const where = whereFor(folded);
  const [items, total, related] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [
        { discountPct: { sort: "desc", nulls: "last" } },
        { id: "desc" },
      ],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: CARD_SELECT,
    }),
    countFor(folded),
    // Outras buscas em alta (menos a atual) — link interno entre
    // as landings /busca e distribuicao de relevancia.
    topSearches(14).then((ts) =>
      ts.filter((t) => foldTerm(t.term) !== foldTerm(display)).slice(0, 10),
    ),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageUrl = (p: number) =>
    p === 1
      ? canonicalFor(display)
      : `${canonicalFor(display)}?pagina=${p}`;
  const canonical = canonicalFor(display);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Ofertas de ${display}`,
        url: `${siteUrl()}${canonical}`,
        isPartOf: { "@type": "WebSite", name: SITE_NAME, url: siteUrl() },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: total,
          itemListElement: items.slice(0, 10).map((p, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: `${siteUrl()}/produto/${p.id}`,
            name: p.title,
          })),
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Início", item: siteUrl() },
          {
            "@type": "ListItem",
            position: 2,
            name: "Buscas em alta",
            item: `${siteUrl()}/buscas`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: display,
            item: `${siteUrl()}${canonical}`,
          },
        ],
      },
    ],
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <nav
        className="mb-4 flex items-center gap-1.5 text-xs font-medium text-zinc-500"
        aria-label="Breadcrumb"
      >
        <Link href="/" className="transition-colors hover:text-emerald-600">
          Início
        </Link>
        <span>/</span>
        <Link href="/buscas" className="transition-colors hover:text-emerald-600">
          Buscas
        </Link>
        <span>/</span>
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">
          {display}
        </span>
      </nav>

      <header className="mb-6">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-emerald-600">
          <IconSearch className="mr-1 inline h-3.5 w-3.5" />
          Busca
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          Ofertas de {display.toLowerCase()}
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-500">
          {total.toLocaleString("pt-BR")} {total === 1 ? "produto" : "produtos"}{" "}
          encontrados — preços verificados diariamente nas lojas parceiras.
          {page > 1 ? ` Página ${page} de ${totalPages}.` : ""}
        </p>
      </header>

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-center">
          <IconSearch className="h-10 w-10 text-zinc-300" />
          <p className="text-lg font-bold text-zinc-700 dark:text-zinc-200">
            Nenhuma oferta para “{display}” no momento
          </p>
          <p className="text-sm text-zinc-500">
            Tente outro termo ou explore o catálogo completo.
          </p>
          <Link
            href="/"
            className="mt-2 rounded-full bg-emerald-600 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-700"
          >
            Ver todas as ofertas
          </Link>
        </div>
      ) : (
        <main className="grid grid-cols-2 gap-4 pb-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
        </main>
      )}

      {totalPages > 1 && (
        <nav className="flex items-center justify-center gap-4 pb-10 text-sm">
          {page > 1 && (
            <Link
              href={pageUrl(page - 1)}
              className="rounded-full bg-white px-4 py-2 font-medium shadow-sm hover:bg-zinc-100 dark:bg-zinc-900"
            >
              ← Anterior
            </Link>
          )}
          <span className="text-zinc-500">
            Página {page} de {totalPages}
          </span>
          {page < totalPages && (
            <Link
              href={pageUrl(page + 1)}
              className="rounded-full bg-white px-4 py-2 font-medium shadow-sm hover:bg-zinc-100 dark:bg-zinc-900"
            >
              Próxima →
            </Link>
          )}
        </nav>
      )}

      <p className="mt-4 border-t border-zinc-200 pt-6 text-center text-xs text-zinc-400 dark:border-zinc-800">
        Outras buscas em alta:{" "}
        {related.map((t, i) => (
          <span key={t.term}>
            {i > 0 && " · "}
            <Link
              href={`/busca/${encodeURIComponent(t.term)}`}
              className="font-semibold text-emerald-600 hover:underline"
            >
              {t.term}
            </Link>
          </span>
        ))}
        {" · "}
        <Link href="/buscas" className="font-semibold text-emerald-600 hover:underline">
          ver todas
        </Link>
      </p>
    </div>
  );
}
