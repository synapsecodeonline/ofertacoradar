import { cookies } from "next/headers";
import { ADMIN_COOKIE, verifySessionToken } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

// GET /api/admin/session — { admin: true } se o cookie de sessao e valido.
// Usado pelo AuthButton (client) para decidir se mostra Painel/Sair.
export async function GET() {
  const store = await cookies();
  const admin = verifySessionToken(store.get(ADMIN_COOKIE)?.value);
  return Response.json({ admin });
}
