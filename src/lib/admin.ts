import { cookies } from "next/headers";
import { verifySessionToken, ADMIN_COOKIE } from "./adminAuth";

// Admin = cookie de sessao valida (HMAC), emitido por /api/admin/login
// com a senha unica ADMIN_PASSWORD. Nao ha mais allowlist de email —
// o site e self-hosted e so o dono acessa /admin.
export async function isAdmin(): Promise<boolean> {
  const store = await cookies();
  return verifySessionToken(store.get(ADMIN_COOKIE)?.value);
}
