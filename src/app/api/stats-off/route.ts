import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// GET /api/stats-off — marca o dispositivo para nao entrar nas
// estatisticas (pageviews e cliques). Visite uma vez em cada
// dispositivo (PC, celular etc.): grava cookie por 1 ano e volta
// pra home. Para voltar a contar, apague o cookie `stats_off`.
export async function GET() {
  const site =
    process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br";
  const res = NextResponse.redirect(new URL("/", site), 302);
  res.cookies.set("stats_off", "1", {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  return res;
}
