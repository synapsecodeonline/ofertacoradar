import type { Metadata } from "next";
import Link from "next/link";
import { topSearches } from "@/lib/searches";
import { siteUrl, SITE_NAME } from "@/lib/site";
import { IconSearch } from "@/components/Icons";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Buscas em alta — o que todo mundo está procurando | ${SITE_NAME}`,
  description: `Os termos mais buscados no ${SITE_NAME} nos últimos 30 dias. Encontre a oferta que você procura mais rápido.`,
  alternates: { canonical: "/buscas" },
};

export default async function BuscasPage() {
  const terms = await topSearches(48);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: "Buscas em alta",
        description: "Os termos mais buscados nos últimos 30 dias.",
        url: `${siteUrl()}/buscas`,
        isPartOf: { "@type": "WebSite", name: SITE_NAME, url: siteUrl() },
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
        ],
      },
    ],
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 py-8">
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
          Buscas em alta
        </span>
      </nav>

      <header className="mb-6">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-emerald-600">
          <IconSearch className="mr-1 inline h-3.5 w-3.5" />
          Últimos 30 dias
        </p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
          Buscas em alta
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-500">
          O que os brasileiros mais procuraram no {SITE_NAME} — clique para ver
          as ofertas de cada termo.
        </p>
      </header>

      {terms.length === 0 ? (
        <p className="py-16 text-center text-sm text-zinc-500">
          Nenhuma busca registrada ainda — seja o primeiro a procurar!
        </p>
      ) : (
        <main className="grid grid-cols-1 gap-2 pb-8 sm:grid-cols-2">
          {terms.map((t, i) => (
            <Link
              key={t.term}
              href={`/?q=${encodeURIComponent(t.term)}#catalogo`}
              className="group flex items-center gap-3 rounded-xl border border-zinc-200/80 bg-white px-4 py-3 transition-all hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-emerald-700"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-xs font-extrabold text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-bold text-zinc-800 transition-colors group-hover:text-emerald-700 dark:text-zinc-100 dark:group-hover:text-emerald-400">
                {t.term}
              </span>
              <span className="shrink-0 text-[11px] font-semibold text-zinc-400">
                {t.count} {t.count === 1 ? "busca" : "buscas"}
              </span>
            </Link>
          ))}
        </main>
      )}

      <p className="mt-4 border-t border-zinc-200 pt-6 text-center text-xs text-zinc-400 dark:border-zinc-800">
        Não achou o que procura?{" "}
        <Link href="/" className="font-semibold text-emerald-600 hover:underline">
          Explore o catálogo completo
        </Link>{" "}
        ou veja{" "}
        <Link href="/ranking" className="font-semibold text-emerald-600 hover:underline">
          as mais procuradas
        </Link>
        .
      </p>
    </div>
  );
}
