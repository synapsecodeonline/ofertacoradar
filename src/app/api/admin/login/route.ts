import { NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import {
  ADMIN_COOKIE,
  adminPasswordConfigured,
  checkPassword,
  createSessionToken,
} from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

const COOKIE_OPTS = {
  httpOnly: true,
  path: "/",
  sameSite: "lax" as const,
  maxAge: 30 * 24 * 60 * 60,
};

// POST /api/admin/login { password } — emite cookie de sessao admin.
export async function POST(request: Request) {
  // Anti forca-bruta: 10 tentativas por IP a cada 5min. O redirect do
  // login nunca e afetado — so a emissao do cookie e bloqueada.
  if (!rateLimit(`login:${clientIp(request)}`, 10, 5 * 60_000)) {
    return Response.json(
      { ok: false, error: "muitas tentativas — tente em 5 minutos" },
      { status: 429 },
    );
  }
  if (!adminPasswordConfigured()) {
    return Response.json({ ok: false, error: "auth desabilitada" }, { status: 503 });
  }
  const body = (await request.json().catch(() => null)) as {
    password?: string;
  } | null;
  const password = typeof body?.password === "string" ? body.password : "";
  if (!checkPassword(password)) {
    return Response.json({ ok: false, error: "senha incorreta" }, { status: 401 });
  }
  const res = Response.json({ ok: true });
  res.headers.append(
    "Set-Cookie",
    `${ADMIN_COOKIE}=${createSessionToken()}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${COOKIE_OPTS.maxAge}`,
  );
  return res;
}
