import { createHmac, timingSafeEqual, createHash } from "node:crypto";

// Auth admin simples: senha unica (ADMIN_PASSWORD) -> cookie de sessao
// assinado com HMAC. Substitui o Supabase Auth (removido — o site e
// self-hosted e so o dono acessa /admin).
//
// Cookie `admin_session` = "<expiraEmMs>.<hmacSha256(expiraEmMs)>".
// Validade: 30 dias. SECRET = ADMIN_SECRET ou ADMIN_PASSWORD.

export const ADMIN_COOKIE = "admin_session";
const TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias

function secret(): string {
  return process.env.ADMIN_SECRET || process.env.ADMIN_PASSWORD || "";
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("hex");
}

export function adminPasswordConfigured(): boolean {
  return !!process.env.ADMIN_PASSWORD;
}

export function checkPassword(password: string): boolean {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return false;
  const a = createHash("sha256").update(password).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function createSessionToken(): string {
  const exp = String(Date.now() + TTL_MS);
  return `${exp}.${sign(exp)}`;
}

export function verifySessionToken(token: string | undefined | null): boolean {
  if (!token || !secret()) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const expected = sign(exp);
  if (sig.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
