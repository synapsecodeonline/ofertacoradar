// Detecta cookie de sessao admin presente sem validar a assinatura
// (verificacao completa e verifySessionToken em adminAuth.ts).
// Usado para nao contabilizar pageviews/cliques do proprio admin.
export function hasAdminSession(cookieHeader: string | null): boolean {
  return !!cookieHeader && /admin_session=[^;\s]/.test(cookieHeader);
}
