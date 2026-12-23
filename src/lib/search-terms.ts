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
  // palavras de intencao/pergunta PT — "tem" casava substring de
  // "sistema"/"item" e contaminava a busca ("tem celular" -> ar
  // condicionado). Stopword aqui vale pro site E pro /api/search.
  "tem", "ter", "tenho", "ha", "sao", "ser", "esta", "estao", "foi",
  "sou", "faz", "quero", "queria", "gostaria", "pode", "podem",
  "consigo", "consegue", "comprar", "vende", "vendem", "existe",
  "achei", "acho", "mais", "menos", "muito", "pouco", "melhor",
  "pior", "qual", "quais", "como", "onde", "quando", "porque",
  "quanto", "quantos", "quantas", "este", "esta", "esse", "essa",
  "isso", "meu", "minha", "seu", "sua", "voce", "voces", "vc",
  "oi", "ola", "bom", "boa", "dia", "tarde", "noite", "tudo",
  "bem", "ai", "aqui", "la", "ja", "ainda", "so", "ate", "tb",
  "tbm", "apenas", "tipo", "coisa", "coisas", "gente", "favor",
  "blz", "ok", "sim", "nao", "nem", "se", "pra", "pro",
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
    // STOP e comparado sem acento ("têm" -> "tem")
    if (t.length < 2 || STOP.has(t) || STOP.has(unaccent(t)) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 6) break;
  }
  // "video game"/"video games" -> fica so "game": o "video" e
  // redundante e quase nenhum titulo tem as duas palavras juntas
  // (AND derrubaria jogos reais que se chamam so "PlayStation 5").
  for (let i = out.length - 1; i > 0; i--) {
    if ((out[i] === "game" || out[i] === "games") && out[i - 1] === "video") {
      out.splice(i - 1, 1);
    }
  }
  return out;
}
