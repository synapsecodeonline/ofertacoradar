import type { Metadata } from "next";
import Link from "next/link";
import { topClicked } from "@/lib/ranking";
import { siteUrl, SITE_NAME } from "@/lib/site";
import ProductCard from "@/components/ProductCard";
import { IconFlame } from "@/components/Icons";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 24;

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ pagina?: string }>;
}): Promise<Metadata> {
  const { pagina } = await searchParams;
  const page = Math.max(1, Number(pagina) || 1);
  return {
    title: `Mais procuradas — ranking das ofertas mais clicadas | ${SITE_NAME}`,
    description: `O ranking das ofertas que os brasileiros mais clicaram nos últimos 30 dias. Preços verificados diariamente, sem pegadinha.`,
    alternates: {
      canonical: page === 1 ? "/ranking" : `/ranking?pagina=${page}`,
    },
  };
}

const MEDALS = ["🥇", "🥈", "🥉"];

export default async function RankingPage({
  searchParams,
}: {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { pagina } = await searchParams;
  const page = Math.max(1, Number(pagina) || 1);
  const { items, total } = await topClicked({
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageUrl = (p: number) => (p === 1 ? "/ranking" : `/ranking?pagina=${p}`);
  const rankBase = (page - 1) * PAGE_SIZE;

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: "Ofertas mais procuradas",
        description:
          "Ranking das ofertas mais clicadas nos últimos 30 dias.",
        url: `${siteUrl()}/ranking`,
        isPartOf: { "@type": "WebSite", name: SITE_NAME, url: siteUrl() },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: total,
          itemListElement: items.slice(0, 10).map((p, i) => ({
            "@type": "ListItem",
            position: rankBase + i + 1,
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
            name: "Mais procuradas",
            item: `${siteUrl()}/ranking`,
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
          Mais procuradas
        </span>
      </nav>

      <header className="mb-6">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-orange-500">
          <IconFlame className="mr-1 inline h-3.5 w-3.5" />
          Ranking dos últimos 30 dias
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          As ofertas mais procuradas
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-500">
          O que os brasileiros mais clicaram para comprar nos últimos 30 dias —
          demanda real, não achismo. São{" "}
          <b className="text-zinc-700 dark:text-zinc-200">
            {total.toLocaleString("pt-BR")} ofertas
          </b>{" "}
          disputando a atenção.
        </p>
      </header>

      {items.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-lg font-bold text-zinc-700 dark:text-zinc-200">
            Ranking em formação
          </p>
          <Link
            href="/"
            className="mt-4 inline-block rounded-full bg-emerald-600 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-700"
          >
            Ver todas as ofertas
          </Link>
        </div>
      ) : (
        <main className="grid grid-cols-2 gap-4 pb-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((p, i) => {
            const pos = rankBase + i + 1;
            return (
              <div key={p.id} className="relative">
                <span
                  className={`absolute -left-1.5 -top-1.5 z-20 flex h-8 w-8 items-center justify-center rounded-full text-xs font-extrabold shadow-lg ${
                    pos <= 3
                      ? "bg-gradient-to-br from-amber-400 to-orange-500 text-white"
                      : "bg-zinc-900/90 text-white ring-2 ring-white dark:bg-white/90 dark:text-zinc-900 dark:ring-zinc-900"
                  }`}
                  aria-label={`Posição ${pos}`}
                >
                  {pos <= 3 ? MEDALS[pos - 1] : pos}
                </span>
                <ProductCard product={p} clicks={p.clicks} />
              </div>
            );
          })}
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
    </div>
  );
}
