// Keywords de busca: quebra a query em termos (remove stopwords PT)
// e devolve os termos significativos. Cada termo vira UMA condicao
// ILIKE contra Product.searchText (coluna normalizada: lower + sem
// acento) — "movel" casa "móvel" direto, sem gerar variantes.
// Os termos sao AND entre si.
//
// "iphone 128 gb" -> exige iphone E 128 E gb em algum campo.

const STOP = new Set([
  "a", "o", "as", "os", "um", "uma", "de", "da", "do", "das", "dos",
  "e", "em", "no", "na", "nos", "nas", "para", "pra", "com", "sem",
  "por", "ao", "aos", "à", "às", "the", "and",
]);

const STRIP = /[\u0300-\u036f]/g;
const unaccent = (s: string) => s.normalize("NFD").replace(STRIP, "");

/** Termo pronto p/ casar com Product.searchText (lower + sem acento). */
export function foldTerm(term: string): string {
  return unaccent(term.toLowerCase());
}

/** Termos significativos da query (lowercase, sem stopwords, max 6). */
export function searchTerms(q: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of q.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const t = raw.trim();
    if (t.length < 2 || STOP.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 6) break;
  }
  return out;
}
