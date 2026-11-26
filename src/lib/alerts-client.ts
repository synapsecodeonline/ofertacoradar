// Alertas de "produto nao encontrado" guardados no navegador
// (localStorage) — sem login, outro dispositivo pede email de novo.
// Cada entrada: { term, email, at }. TTL de 24h: passado isso o
// scrape ja rodou (ou desistiu) e a entrada expira sozinha.
// O PendingAlertsGuard usa a lista para o aviso de saida.

export type SearchAlertEntry = { term: string; email: string; at: string };

const KEY = "alertas-busca";
const TTL_MS = 24 * 3_600_000;
const MAX = 50;

const norm = (s: string) =>
  s.trim().toLowerCase().replace(/\s+/g, " ");

function write(list: SearchAlertEntry[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    /* storage cheio/modo privado — segue sem persistir */
  }
}

function read(): SearchAlertEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? (JSON.parse(raw) as SearchAlertEntry[]) : [];
    const cutoff = Date.now() - TTL_MS;
    const fresh = arr.filter(
      (e) => e?.term && new Date(e.at).getTime() > cutoff,
    );
    if (fresh.length !== arr.length) write(fresh);
    return fresh;
  } catch {
    return [];
  }
}

export function getAlert(term: string): SearchAlertEntry | null {
  const t = norm(term);
  return read().find((e) => e.term === t) ?? null;
}

export function saveAlert(term: string, email: string) {
  const t = norm(term);
  const list = read().filter((e) => e.term !== t);
  list.push({ term: t, email, at: new Date().toISOString() });
  write(list);
}

export function removeAlert(term: string) {
  const t = norm(term);
  write(read().filter((e) => e.term !== t));
}

export function listAlerts(): SearchAlertEntry[] {
  return read();
}

const EMAIL_KEY = "alerta-email-ultimo";

/** Ultimo email usado num "avise-me" — reutilizado em termos novos
 *  para nao pedir o email de novo a cada busca. */
export function getLastEmail(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(EMAIL_KEY);
  } catch {
    return null;
  }
}

export function saveLastEmail(email: string) {
  try {
    localStorage.setItem(EMAIL_KEY, email);
  } catch {
    /* ignora */
  }
}
