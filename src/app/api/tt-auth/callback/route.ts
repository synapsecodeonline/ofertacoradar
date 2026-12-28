import { NextRequest, NextResponse } from "next/server";
import { syncPrisma } from "@/lib/db";
import { exchangeCode, ttClientKey, ttClientSecret, getTTToken } from "@/lib/tiktok";

// Callback OAuth TikTok: troca o code por tokens e grava no
// ScriptState "tt-token". Redirect de volta pro /admin com status.
export async function GET(request: NextRequest) {
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br").replace(/\/$/, "");
  const back = (ok: boolean, msg?: string) =>
    NextResponse.redirect(`${site}/admin?tt=${ok ? "ok" : "erro"}${msg ? `&msg=${encodeURIComponent(msg)}` : ""}`);

  if (!ttClientKey() || !ttClientSecret()) return back(false, "sem credenciais");

  const url = request.nextUrl;
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthErr = url.searchParams.get("error");
  if (oauthErr) return back(false, oauthErr);
  if (!code) return back(false, "sem code");

  const cookieState = request.cookies.get("tt_oauth_state")?.value;
  if (!state || state !== cookieState) return back(false, "state invalido");

  try {
    const token = await exchangeCode(code);
    // Descobre o username da conta pra exibir no admin
    try {
      const me = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,username,display_name", {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      const d = (await me.json()) as { data?: { user?: { username?: string } } };
      token.username = d.data?.user?.username;
    } catch { /* username e cosmetico */ }
    await syncPrisma.scriptState.upsert({
      where: { key: "tt-token" },
      create: { key: "tt-token", value: token as unknown as object },
      update: { value: token as unknown as object },
    });
    return back(true, token.username ? `@${token.username}` : undefined);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    console.error("[tt-auth] exchange falhou:", msg);
    return back(false, msg.slice(0, 300));
  }
}

// GET /api/tt-auth/status — admin checa se ha token valido
export async function POST() {
  const t = await getTTToken();
  return NextResponse.json({ connected: !!t, username: t?.username ?? null });
}
