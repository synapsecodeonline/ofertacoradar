// User-agents excluidos das estatisticas (pageviews e cliques).
// STATS_EXCLUDE_UA = csv de regexes (case-insensitive) testadas contra
// o user-agent. Para excluir UM aparelho especifico dentro de um
// navegador generico (ex: Instagram in-app de um modelo de celular),
// combine marcadores com lookahead: "^(?=.*instagram)(?=.*moto g35)".
const PATTERNS = (process.env.STATS_EXCLUDE_UA ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((p) => {
    try {
      return new RegExp(p, "i");
    } catch {
      return null;
    }
  })
  .filter((r): r is RegExp => r !== null);

export function isExcludedUa(userAgent: string | null | undefined): boolean {
  if (PATTERNS.length === 0 || !userAgent) return false;
  return PATTERNS.some((re) => re.test(userAgent));
}
