// Keywords de busca: quebra a query em termos (remove stopwords PT),
// gera variantes com/sem acento por termo e devolve os grupos de
// condicoes — cada termo precisa aparecer em titulo/descricao/loja
// (variantes OR entre si), os termos sao AND entre si.
//
// "iphone 128 gb" -> exige iphone E 128 E gb em algum campo.
// "movel" -> casa "móvel"/"movel"/"móvél" etc.

const STOP = new Set([
  "a", "o", "as", "os", "um", "uma", "de", "da", "do", "das", "dos",
  "e", "em", "no", "na", "nos", "nas", "para", "pra", "com", "sem",
  "por", "ao", "aos", "à", "às", "the", "and",
]);

// Opcoes de acento por vogal — cobre as formas mais comuns do PT-BR.
const ACCENT: Record<string, string> = {
  a: "áàâã",
  e: "éê",
  i: "í",
  o: "óôõ",
  u: "úü",
  c: "ç",
};
const PLAIN = "aeiouc";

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

/**
 * Variantes de um termo para ILIKE: original, sem acento e versoes
 * com UM caractere acentuado por vez (a maioria das palavras PT tem
 * no maximo 1-2 vogais acentuadas — single-position cobre quase tudo).
 * Cap de 18 variantes p/ nao explodir a query.
 */
export function termVariants(term: string): string[] {
  const variants = new Set<string>([term, unaccent(term)]);
  const chars = [...term];
  for (let i = 0; i < chars.length && variants.size < 18; i++) {
    const lower = chars[i].toLowerCase();
    const opts = ACCENT[lower];
    if (!opts) continue;
    for (const a of opts) {
      if (variants.size >= 18) break;
      const v = [...chars];
      v[i] = /[A-Z]/.test(chars[i]) ? a.toUpperCase() : a;
      variants.add(v.join(""));
    }
  }
  return [...variants];
}

/** Grupos AND de termos; dentro de cada grupo as variantes sao OR. */
export function termGroups(q: string): string[][] {
  return searchTerms(q).map(termVariants);
}
