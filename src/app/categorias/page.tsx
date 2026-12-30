import type { Metadata } from "next";
import type { Prisma } from "@prisma/client";
import Link from "next/link";
import { prisma } from "@/lib/db";
import {
  CATEGORY_ORDER,
  canonicalCategory,
  categoryLabel,
} from "@/lib/categories";
import { siteUrl, SITE_NAME } from "@/lib/site";
import { memoTtl } from "@/lib/memo";

export const dynamic = "force-dynamic";

// Mesmo escopo das listagens publicas.
const SOURCE_OR = [
  { externalId: { startsWith: "prod-lomadee:" } },
  { externalId: { startsWith: "camp-lomadee:" } },
  { externalId: { startsWith: "ml:" } },
  { externalId: { startsWith: "aw:" } },
  { externalId: { startsWith: "amz:" } },
];

const SCOPE: Prisma.ProductWhereInput = {
  active: true,
  imageUrl: { not: null },
  isRx: false,
  OR: SOURCE_OR,
  AND: [
    { OR: [{ price: null }, { price: { not: 0 } }] },
    { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
  ],
};

// groupBy traz os valores brutos de category — agrega por canonica.
async function categoryCounts(): Promise<{ slug: string; count: number }[]> {
  const rows = await prisma.product.groupBy({
    by: ["category"],
    where: SCOPE,
    _count: { _all: true },
  });
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!r.category) continue;
    const cat = canonicalCategory(r.category);
    if (!CATEGORY_ORDER.includes(cat)) continue;
    counts.set(cat, (counts.get(cat) ?? 0) + r._count._all);
  }
  return [...counts.entries()]
    .map(([slug, count]) => ({ slug, count }))
    .sort((a, b) => b.count - a.count);
}

// memoTtl cacheia strings — serializa o array de contagens.
async function counts(): Promise<{ slug: string; count: number }[]> {
  const json = await memoTtl("cat-index-counts", 5 * 60_000, async () =>
    JSON.stringify(await categoryCounts()),
  );
  return JSON.parse(json) as { slug: string; count: number }[];
}

export async function generateMetadata(): Promise<Metadata> {
  const items = await counts();
  const total = items.reduce((s, c) => s + c.count, 0);
  const intro = `Todas as categorias de ofertas do ${SITE_NAME}: ${items.length} vitrines com ${total.toLocaleString("pt-BR")} produtos verificados — tecnologia, mercado, moda, casa, beleza e muito mais.`;
  return {
    title: `Todas as categorias de ofertas — ${SITE_NAME}`,
    description: intro,
    alternates: { canonical: "/categorias" },
    openGraph: {
      type: "website",
      locale: "pt_BR",
      title: `Todas as categorias de ofertas | ${SITE_NAME}`,
      description: intro,
      images: [
        {
          url: `/api/og?t=${encodeURIComponent("Todas as categorias")}`,
          width: 1200,
          height: 630,
          alt: `Todas as categorias de ofertas | ${SITE_NAME}`,
        },
      ],
    },
  };
}

export default async function CategoriasPage() {
  const items = await counts();
  const total = items.reduce((s, c) => s + c.count, 0);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: "Todas as categorias de ofertas",
        description: `Vitrine de categorias do ${SITE_NAME}`,
        url: `${siteUrl()}/categorias`,
        isPartOf: { "@type": "WebSite", name: SITE_NAME, url: siteUrl() },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: items.length,
          itemListElement: items.slice(0, 50).map((c, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: `${siteUrl()}/categoria/${c.slug}`,
            name: categoryLabel(c.slug),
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
            name: "Categorias",
            item: `${siteUrl()}/categorias`,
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
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">
          Categorias
        </span>
      </nav>

      <header className="mb-6 text-center">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-emerald-600">
          Navegação
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          Todas as categorias de ofertas
        </h1>
        <p className="mx-auto mt-2 max-w-2xl text-sm leading-relaxed text-zinc-500">
          {items.length} vitrines com{" "}
          {total.toLocaleString("pt-BR")} produtos verificados — preços
          atualizados todo dia, cupons quando disponíveis e links diretos
          para comprar com desconto.
        </p>
      </header>

      <main className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((c) => (
          <Link
            key={c.slug}
            href={`/categoria/${c.slug}`}
            className="group rounded-2xl border border-zinc-200 bg-white p-4 transition-all hover:-translate-y-0.5 hover:border-emerald-400 hover:shadow-lg hover:shadow-emerald-600/10 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-emerald-700"
          >
            <span className="block text-sm font-extrabold text-zinc-900 transition-colors group-hover:text-emerald-700 dark:text-white dark:group-hover:text-emerald-400">
              {categoryLabel(c.slug)}
            </span>
            <span className="mt-1 block text-xs font-semibold text-zinc-400 dark:text-zinc-500">
              {c.count.toLocaleString("pt-BR")} ofertas
            </span>
          </Link>
        ))}
      </main>

      <p className="mt-8 border-t border-zinc-200 pt-6 text-center text-xs text-zinc-400 dark:border-zinc-800">
        Procurando outra coisa?{" "}
        <Link href="/buscas" className="font-semibold text-emerald-600 hover:underline">
          Veja o que todo mundo está buscando
        </Link>{" "}
        ·{" "}
        <Link href="/ranking" className="font-semibold text-emerald-600 hover:underline">
          Produtos mais procurados
        </Link>
      </p>
    </div>
  );
}
