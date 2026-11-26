import { clientIp } from "./ratelimit";

// IPs excluidos das estatisticas (pageviews e cliques).
// STATS_EXCLUDE_IPS = csv de IPs (ex: "187.89.227.190,200.1.2.3").
// Cobre todos os aparelhos atras do mesmo IP publico — diferente do
// cookie stats_off, nao depende de navegador/dispositivo.
const EXCLUDED = new Set(
  (process.env.STATS_EXCLUDE_IPS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

export function isExcludedIp(req: Request): boolean {
  if (EXCLUDED.size === 0) return false;
  return EXCLUDED.has(clientIp(req));
}
