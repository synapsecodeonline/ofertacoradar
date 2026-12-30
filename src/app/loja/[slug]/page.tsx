import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { lojaBySlug, listLojas } from "@/lib/lojas";
import { categoryLabel, canonicalCategory, CATEGORY_ORDER } from "@/lib/categories";
import { siteUrl, SITE_NAME } from "@/lib/site";
import ProductCard from "@/components/ProductCard";
import { CARD_SELECT } from "@/lib/card-select";
import { IconTag } from "@/components/Icons";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 48;

function introFor(merchant: string, count: number): string {
  const n = count.toLocaleString("pt-BR");
  return `Ofertas e produtos da ${merchant} verificadas diariamente — preços atualizados, cupons quando disponíveis e links diretos para comprar com desconto. ${n} itens ativos no ${SITE_NAME}.`;
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<"/loja/[slug]"> & {
  searchParams: Promise<{ pagina?: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const { pagina } = await searchParams;
  const loja = await lojaBySlug(slug);
  if (!loja) return {};
  const page = Math.max(1, Number(pagina) || 1);
  const canonical =
    page === 1
      ? `${siteUrl()}/loja/${loja.slug}`
      : `${siteUrl()}/loja/${loja.slug}?pagina=${page}`;
  return {
    title: `Ofertas ${loja.merchant} — ${loja.count.toLocaleString("pt-BR")} produtos com desconto`,
    description: introFor(loja.merchant, loja.count),
    alternates: { canonical },
    openGraph: {
      type: "website",
      locale: "pt_BR",
      title: `Ofertas ${loja.merchant} | ${SITE_NAME}`,
      description: introFor(loja.merchant, loja.count),
      images: [
        {
          url: `/api/og?t=${encodeURIComponent(`Ofertas ${loja.merchant}`)}`,
          width: 1200,
          height: 630,
          alt: `Ofertas ${loja.merchant} | ${SITE_NAME}`,
        },
      ],
    },
  };
}

export default async function LojaPage({
  params,
  searchParams,
}: PageProps<"/loja/[slug]"> & {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { slug } = await params;
  const { pagina } = await searchParams;
  const loja = await lojaBySlug(slug);
  if (!loja) notFound();

  const page = Math.max(1, Number(pagina) || 1);
  const where = {
    active: true,
    merchant: { equals: loja.merchant, mode: "insensitive" as const },
    imageUrl: { not: null },
    AND: [
      { isRx: false },
      {
        OR: [
          { externalId: { startsWith: "prod-lomadee:" } },
          { externalId: { startsWith: "camp-lomadee:" } },
          { externalId: { startsWith: "ml:" } },
          { externalId: { startsWith: "aw:" } },
          { externalId: { startsWith: "amz:" } },
        ],
      },
      { OR: [{ price: null }, { price: { not: 0 } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
    ],
  };

  const [items, total, outrasLojas, catsRaw] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ discountPct: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: CARD_SELECT,
    }),
    prisma.product.count({ where }),
    listLojas(),
    // Categorias presentes nesta loja — links internos p/ a home
    // filtrada (?categoria=&loja=).
    prisma.product.groupBy({
      by: ["category"],
      where: { ...where, category: { not: null } },
      _count: { _all: true },
    }),
  ]);
  if (page === 1 && total === 0) notFound();

  const cats = catsRaw
    .map((c) => ({
      slug: canonicalCategory(c.category ?? ""),
      n: c._count._all,
    }))
    .filter((c) => c.slug && CATEGORY_ORDER.includes(c.slug))
    .sort(
      (a, b) =>
        (CATEGORY_ORDER.indexOf(a.slug) + 1 || 999) -
          (CATEGORY_ORDER.indexOf(b.slug) + 1 || 999) ||
        b.n - a.n,
    )
    .slice(0, 10);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const intro = introFor(loja.merchant, total);
  const pageUrl = (p: number) =>
    p === 1 ? `/loja/${loja.slug}` : `/loja/${loja.slug}?pagina=${p}`;
  const related = outrasLojas.filter((l) => l.slug !== loja.slug).slice(0, 12);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Ofertas ${loja.merchant}`,
        description: intro,
        url: `${siteUrl()}/loja/${loja.slug}`,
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
            name: "Ofertas",
            item: `${siteUrl()}/ofertas`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: loja.merchant,
            item: `${siteUrl()}/loja/${loja.slug}`,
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
      <nav className="mb-4 flex items-center gap-1.5 text-xs font-medium text-zinc-500" aria-label="Breadcrumb">
        <Link href="/" className="transition-colors hover:text-emerald-600">
          Início
        </Link>
        <span>/</span>
        <Link href="/ofertas#lojas" className="transition-colors hover:text-emerald-600">
          Lojas
        </Link>
        <span>/</span>
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">
          {loja.merchant}
        </span>
      </nav>

      <header className="mb-6">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-emerald-600">
          Loja
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          Ofertas {loja.merchant.toLowerCase()}
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-500">
          {intro}
        </p>
        <p className="mt-2 text-sm font-semibold text-zinc-500">
          {total.toLocaleString("pt-BR")} produtos
          {page > 1 ? ` · página ${page} de ${totalPages}` : ""}
        </p>
        {cats.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {cats.map((c) => (
              <Link
                key={c.slug}
                href={`/?categoria=${encodeURIComponent(c.slug)}&loja=${encodeURIComponent(loja.merchant)}#catalogo`}
                className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600 transition-colors hover:border-emerald-400 hover:text-emerald-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-emerald-400"
              >
                {categoryLabel(c.slug)}
              </Link>
            ))}
          </div>
        )}
      </header>

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-center">
          <IconTag className="h-10 w-10 text-zinc-300" />
          <p className="text-lg font-bold text-zinc-700 dark:text-zinc-200">
            Nenhuma oferta desta loja no momento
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

      {related.length > 0 && (
        <p className="mt-4 border-t border-zinc-200 pt-6 text-center text-xs text-zinc-400 dark:border-zinc-800">
          <Link
            href="/ofertas#lojas"
            className="font-semibold text-emerald-600 hover:underline"
          >
            Todas as lojas
          </Link>
          {" · "}
          Outras lojas: {related.map((l, i) => (
            <span key={l.slug}>
              {i > 0 && " · "}
              <Link
                href={`/loja/${l.slug}`}
                className="font-semibold text-emerald-600 hover:underline"
              >
                {l.merchant}
              </Link>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
