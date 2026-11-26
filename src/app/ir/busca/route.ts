import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { searchTerms, foldTerm } from "@/lib/search-terms";

export const dynamic = "force-dynamic";

// GET /ir/busca?q=termo&loja=amazon|ml
// Usada quando o produto nao esta no catalogo (estado vazio da busca).
// Antes de sair do site, recheca o catalogo: se o scrape on-demand
// ja cadastrou o termo, manda para a NOSSA busca (cards com /ir/{id}
// = comissao garantida). Senao, cai na busca da loja com parametros
// de afiliado — Amazon comissiona qualquer pagina (/s?k= com tag);
// ML leva matt_tool/matt_word, mas a comissao do ML e garantida so
// em pagina de produto (/p/).
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const loja = url.searchParams.get("loja") ?? "";
  if (q.length < 2) {
    return NextResponse.redirect(new URL("/", url.origin), 302);
  }

  if (loja === "amazon" || loja === "ml") {
    // Se o scrape on-demand ja catalogou o termo entretanto, manda o
    // usuario para a NOSSA busca — os cards tem link /ir/{id} com
    // comissao garantida (melhor que a busca generica da loja).
    const qTerms = searchTerms(q).map(foldTerm);
    if (qTerms.length) {
      // Mesmos filtros da listagem da home — se nao bate-los, a busca
      // continuaria vazia e o redirect seria mentira.
      const found = await prisma.product.count({
        where: {
          active: true,
          imageUrl: { not: null },
          AND: [
            { OR: [{ price: null }, { price: { not: 0 } }] },
            { OR: [{ endsAt: null }, { endsAt: { gte: new Date() } }] },
            {
              OR: [
                { externalId: { startsWith: "prod-lomadee:" } },
                { externalId: { startsWith: "camp-lomadee:" } },
                { externalId: { startsWith: "ml:" } },
                { externalId: { startsWith: "aw:" } },
                { externalId: { startsWith: "amz:" } },
              ],
            },
            ...qTerms.map((t) => ({
              searchText: { contains: t, mode: "insensitive" as const },
            })),
          ],
        },
      });
      if (found > 0) {
        return NextResponse.redirect(
          new URL(`/?q=${encodeURIComponent(q)}#catalogo`, url.origin),
          302,
        );
      }
    }
  }

  if (loja === "amazon") {
    const target = new URL("https://www.amazon.com.br/s");
    target.searchParams.set("k", q);
    target.searchParams.set("tag", process.env.AMZ_TAG ?? "synapsecodeon-20");
    target.searchParams.set("linkCode", "ogi");
    target.searchParams.set("th", "1");
    target.searchParams.set("psc", "1");
    return NextResponse.redirect(target, 302);
  }

  if (loja === "ml") {
    // Mesmo slug de lista.mercadolivre.com.br que o scraper usa.
    const slug = q.toLowerCase().replace(/\s+/g, "-");
    const target = new URL(
      `https://lista.mercadolivre.com.br/${encodeURIComponent(slug)}`,
    );
    const tool = process.env.ML_AFFILIATE_TOOL;
    if (tool) {
      target.searchParams.set("matt_tool", tool);
      const word = process.env.ML_AFFILIATE_WORD;
      if (word) target.searchParams.set("matt_word", word);
    }
    return NextResponse.redirect(target, 302);
  }

  return NextResponse.redirect(
    new URL(`/?q=${encodeURIComponent(q)}#catalogo`, url.origin),
    302,
  );
}
