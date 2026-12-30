export function formatPrice(value: number | null | undefined, currency = "BRL") {
  if (value === null || value === undefined) return null;
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency,
    maximumFractionDigits: value % 1 === 0 ? 0 : 2,
  }).format(value);
}

export function discountPercent(price?: number | null, oldPrice?: number | null) {
  if (!price || !oldPrice || oldPrice <= price) return null;
  return Math.round((1 - price / oldPrice) * 100);
}

export function discountPctOf(p: { price?: number | null; oldPrice?: number | null }) {
  return discountPercent(p.price, p.oldPrice);
}

// Âncora de preço só faz sentido quando é crível. Dois casos reais
// observados no catálogo (análise comercial 05/12):
//  - oldPrice > 4× price → erro de feed (ex.: kit de almofadas "de
//    R$5.651" por R$996 — -82% fake que queima a promessa de
//    "desconto real");
//  - item usado/seminovo/recondicionado → o "de" é preço de produto
//    NOVO, comparação enganosa (iPhone seminovo "de R$10.499").
// Retorna o oldPrice válido ou null — aplicar no INGEST (upsert) para
// que discountPct, ordenação e feed GMC fiquem consistentes.
const USED_RE = /\b(seminov[oa]s?|usad[oa]s?|recondicionad[oa]s?)\b/i;
export function saneOldPrice(
  price: number | null | undefined,
  oldPrice: number | null | undefined,
  title?: string | null,
): number | null {
  if (oldPrice == null) return null;
  if (oldPrice <= (price ?? 0)) return null;
  if (price != null && oldPrice > price * 4) return null;
  if (title && USED_RE.test(title)) return null;
  return oldPrice;
}

// URLs de imagem de alguns feeds (ex: VTEX/Moto BR) vem com espacos
// crus no nome do arquivo — o browser nem sempre encoda e a imagem quebra.
export function imgSrc(u: string | null | undefined): string | undefined {
  return u ? u.trim().replace(/ /g, "%20") : undefined;
}

// Limpa titulo vindo de feed para exibicao: colapsa espacos, tira
// espaco antes de pontuacao ("Produto .") e remove pontuacao pendurada
// no fim ("Produto X/" ou "Y.") — feeds entregam muito titulo sujo e
// o texto saía feio no reel/card/email.
export function cleanTitle(t: string): string {
  return t
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?)\]%])/g, "$1")
    .replace(/[\s\-–—.,;:!?/?"'“”]+$/g, "")
    .trim();
}

// Titulos de cupom/oferta (camp-) chegam sujos dos feeds Lomadee:
// prefixo de nome-de-arquivo ("ST_Network_Lomadee - "), "Feed
// Instagram" colado, instrucoes de uso embutidas ("Use o cupom X
// para...") e descricao longa de campanha. Limpa para exibicao —
// casos reais vistos na aba Cupons (analise comercial 05/12).
export function cleanCouponTitle(t: string): string {
  let s = cleanTitle(t);
  s = s
    // prefixo estilo nome-de-arquivo: "ST_Network_Lomadee - ", "feed_x - "
    .replace(/^[\w]+(_[\w]+)+\s*[-–—:]\s*/i, "")
    // rotulo de canal/veiculacao colado no titulo
    .replace(/\bfeeds?\s+(do|da|de)?\s*(instagram|facebook|tiktok|whatsapp|site|app)\b/gi, "")
    // rotulo generico de peca criativa no inicio
    .replace(/^(criativo|campanha|hotsite|landing\s*page|post|banner)\s*[-–—:]?\s*/i, "")
    // instrucao de resgate embutida no texto (o codigo ja aparece no badge)
    .replace(/[.\s,;!]*(use|utilize|utilizar|aplique|insira|digite)\s+o\s+cupom\b.*$/i, "")
    .replace(/[.\s,;!]*cupom\s+[\w-]+\s+(na|no|para|durante)\s+(finaliza|checkout|compra|pagamento)\b.*$/i, "");
  s = cleanTitle(s);
  // Descricao de campanha nao e titulo — acima de ~110 chars corta
  // na ultima palavra inteira (o card ja tem line-clamp, mas o texto
  // cortado no meio da frase parece bug).
  if (s.length > 110) {
    const cut = s.slice(0, 110);
    s = cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trimEnd() + "…";
  }
  return s || cleanTitle(t);
}

// Decodifica entidades HTML em títulos/descrições vindas de feeds
// ("Roup&#xE3;o" -> "Roupão"). Sem isso a palavra nunca casa nos
// classificadores e o produto cai em "outros" — e o site exibe
// a entidade crua pro usuario.
export function decodeEntities(s: string): string {
  const named: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú",
    acirc: "â", ecirc: "ê", icirc: "î", ocirc: "ô", ucirc: "û",
    atilde: "ã", otilde: "õ", agute: "á", egrave: "è", agrave: "à",
    ccedil: "ç", ntilde: "ñ", uuml: "ü", deg: "°", ordm: "º", ordf: "ª",
    reg: "®", copy: "©", trade: "™", hellip: "…", mdash: "—", ndash: "–",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·",
  };
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = parseInt(d, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&([a-zA-Z]+);/g, (m, e) => named[e] ?? m);
}

// Texto puro p/ superficies que nao renderizam HTML: meta
// description, JSON-LD, exibicao de `product.description` (feeds
// mandam HTML — sem strip as tags aparecem cruas pro usuario e no
// Google). Remove tags, decodifica entidades e colapsa espacos.
export function plainText(s: string, maxLen = 0): string {
  const t = decodeEntities(s.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (!maxLen || t.length <= maxLen) return t;
  return `${t.slice(0, maxLen - 1).trimEnd()}…`;
}

// Slug de loja para /loja/[slug]: minusculo, sem acento, so [a-z0-9-].
// "Mercado Livre" -> "mercado-livre", "Lojas Americanas" -> "lojas-americanas".
export function merchantSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
