import { ADMIN_COOKIE } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

// POST /api/admin/logout — limpa o cookie de sessao admin.
export async function POST() {
  const res = Response.json({ ok: true });
  res.headers.append(
    "Set-Cookie",
    `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  );
  return res;
}
