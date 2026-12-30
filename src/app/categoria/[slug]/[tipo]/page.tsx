import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { prisma } from "@/lib/db";
import {
  canonicalCategory,
  categoryLabel,
  CATEGORY_ORDER,
  rawSlugsFor,
  subtypesFor,
  subtypeLabel,
} from "@/lib/categories";
import { siteUrl, SITE_NAME } from "@/lib/site";
import ProductCard from "@/components/ProductCard";
import { CARD_SELECT } from "@/lib/card-select";
import { IconTag } from "@/components/Icons";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 48;

// Mesmo escopo das listagens publicas (home/ofertas/loja/categoria).
const SOURCE_OR = [
  { externalId: { startsWith: "prod-lomadee:" } },
  { externalId: { startsWith: "camp-lomadee:" } },
  { externalId: { startsWith: "ml:" } },
  { externalId: { startsWith: "aw:" } },
  { externalId: { startsWith: "amz:" } },
];

function buildWhere(cat: string, tipo: string) {
  return {
    active: true,
    category: { in: rawSlugsFor(cat) },
    subtype: tipo,
    imageUrl: { not: null },
    isRx: false,
    OR: SOURCE_OR,
    AND: [
      { OR: [{ price: null }, { price: { not: 0 } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
    ],
  } satisfies import("@prisma/client").Prisma.ProductWhereInput;
}

// cache(): generateMetadata e a pagina contam o mesmo where —
// deduplica o count dentro do mesmo request (args sao strings).
const countFor = cache(async (cat: string, tipo: string) =>
  prisma.product.count({ where: buildWhere(cat, tipo) }),
);

function introFor(catLabel: string, subLabel: string, count: number): string {
  const n = count.toLocaleString("pt-BR");
  return `Ofertas de ${subLabel.toLowerCase()} em ${catLabel.toLowerCase()} verificadas diariamente — preços atualizados, cupons quando disponíveis e links diretos para comprar com desconto. ${n} itens ativos no ${SITE_NAME}.`;
}

async function resolve(
  slug: string,
  tipo: string,
): Promise<{ cat: string; tipo: string } | null> {
  const cat = canonicalCategory(slug);
  if (!cat || !CATEGORY_ORDER.includes(cat)) return null;
  const defs = subtypesFor(cat);
  if (!defs.some((d) => d.slug === tipo)) return null;
  return { cat, tipo };
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<"/categoria/[slug]/[tipo]"> & {
  searchParams: Promise<{ pagina?: string }>;
}): Promise<Metadata> {
  const { slug, tipo } = await params;
  const { pagina } = await searchParams;
  const r = await resolve(slug, tipo);
  if (!r) return {};
  const page = Math.max(1, Number(pagina) || 1);
  const count = await countFor(r.cat, r.tipo);
  if (count === 0) return {};
  const catLabel = categoryLabel(r.cat);
  const subLabel = subtypeLabel(r.cat, r.tipo);
  const canonical =
    page === 1
      ? `${siteUrl()}/categoria/${r.cat}/${r.tipo}`
      : `${siteUrl()}/categoria/${r.cat}/${r.tipo}?pagina=${page}`;
  const intro = introFor(catLabel, subLabel, count);
  return {
    title: `Ofertas de ${subLabel} — ${count.toLocaleString("pt-BR")} produtos com desconto`,
    description: intro,
    alternates: { canonical },
    openGraph: {
      type: "website",
      locale: "pt_BR",
      title: `Ofertas de ${subLabel} | ${SITE_NAME}`,
      description: intro,
      images: [
        {
          url: `/api/og?t=${encodeURIComponent(`Ofertas de ${subLabel}`)}`,
          width: 1200,
          height: 630,
          alt: `Ofertas de ${subLabel} | ${SITE_NAME}`,
        },
      ],
    },
  };
}

export default async function SubtypePage({
  params,
  searchParams,
}: PageProps<"/categoria/[slug]/[tipo]"> & {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { slug, tipo } = await params;
  const { pagina } = await searchParams;
  const r = await resolve(slug, tipo);
  if (!r) notFound();

  const page = Math.max(1, Number(pagina) || 1);
  const where = buildWhere(r.cat, r.tipo);

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ discountPct: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: CARD_SELECT,
    }),
    countFor(r.cat, r.tipo),
  ]);
  if (page === 1 && total === 0) notFound();

  const catLabel = categoryLabel(r.cat);
  const subLabel = subtypeLabel(r.cat, r.tipo);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const intro = introFor(catLabel, subLabel, total);
  const pageUrl = (p: number) =>
    p === 1
      ? `/categoria/${r.cat}/${r.tipo}`
      : `/categoria/${r.cat}/${r.tipo}?pagina=${p}`;

  // Subtipos irmaos com itens — links internos entre landings.
  const siblings = await prisma.product.groupBy({
    by: ["subtype"],
    where: {
      ...where,
      subtype: { not: null },
      NOT: { subtype: r.tipo },
      category: { in: rawSlugsFor(r.cat) },
    },
    _count: { _all: true },
  });
  const sibSet = new Set(siblings.map((s) => s.subtype));
  const sibLinks = subtypesFor(r.cat)
    .filter((d) => d.slug !== r.tipo && sibSet.has(d.slug))
    .slice(0, 8);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Ofertas de ${subLabel}`,
        description: intro,
        url: `${siteUrl()}/categoria/${r.cat}/${r.tipo}`,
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
            name: catLabel,
            item: `${siteUrl()}/categoria/${r.cat}`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: subLabel,
            item: `${siteUrl()}/categoria/${r.cat}/${r.tipo}`,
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
        <Link
          href={`/categoria/${r.cat}`}
          className="transition-colors hover:text-emerald-600"
        >
          {catLabel}
        </Link>
        <span>/</span>
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">
          {subLabel}
        </span>
      </nav>

      <header className="mb-6">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-emerald-600">
          {catLabel}
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          Ofertas de {subLabel.toLowerCase()}
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-500">
          {intro}
        </p>
        <p className="mt-2 text-sm font-semibold text-zinc-500">
          {total.toLocaleString("pt-BR")} produtos
          {page > 1 ? ` · página ${page} de ${totalPages}` : ""}
        </p>
        {sibLinks.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {sibLinks.map((d) => (
              <Link
                key={d.slug}
                href={`/categoria/${r.cat}/${d.slug}`}
                className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600 transition-colors hover:border-emerald-400 hover:text-emerald-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-emerald-400"
              >
                {d.label}
              </Link>
            ))}
          </div>
        )}
      </header>

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-center">
          <IconTag className="h-10 w-10 text-zinc-300" />
          <p className="text-lg font-bold text-zinc-700 dark:text-zinc-200">
            Nenhuma oferta nesta seleção no momento
          </p>
          <Link
            href={`/categoria/${r.cat}`}
            className="mt-2 rounded-full bg-emerald-600 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-700"
          >
            Ver {catLabel.toLowerCase()}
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
        <Link
          href={`/categoria/${r.cat}`}
          className="font-semibold text-emerald-600 hover:underline"
        >
          ← Todas as ofertas de {catLabel.toLowerCase()}
        </Link>
      </p>
    </div>
  );
}
