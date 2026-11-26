import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// GET /ir/busca?q=termo&loja=amazon|ml
// Busca direta na loja com parametros de afiliado — usada quando o
// produto nao esta no catalogo (estado vazio da busca).
// Amazon: o Partner Tag comissiona qualquer pagina do site, inclusive
// /s?k= — se o usuario comprar o que procurava, a comissao conta.
// ML: matt_tool/matt_word seguem na URL, mas a comissao do programa
// de afiliados do ML e garantida em pagina de produto (/p/) — em
// pagina de busca e incerta. O scrape direcionado e quem garante o
// link comissionado (produto cadastrado -> /ir/{id}).
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const loja = url.searchParams.get("loja") ?? "";
  if (q.length < 2) {
    return NextResponse.redirect(new URL("/", url.origin), 302);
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
