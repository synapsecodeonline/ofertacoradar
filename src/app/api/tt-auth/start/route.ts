import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { isAdmin } from "@/lib/admin";
import { ttAuthUrl, ttClientKey, ttClientSecret } from "@/lib/tiktok";

// Inicio do OAuth TikTok — so admin logado dispara (a tela de
// consentimento posta no perfil da conta que autorizar).
export async function GET(request: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (!ttClientKey() || !ttClientSecret()) {
    return NextResponse.json({ error: "TT_CLIENT_KEY/SECRET nao configurados" }, { status: 500 });
  }
  const state = randomBytes(16).toString("hex");
  const res = NextResponse.redirect(ttAuthUrl(state));
  res.cookies.set("tt_oauth_state", state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: 600,
    path: "/api/tt-auth",
  });
  return res;
}
