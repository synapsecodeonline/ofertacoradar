import { syncPrisma } from "./db";

// TikTok Login Kit / Content Posting API.
// Token OAuth do usuario fica no ScriptState key "tt-token" (Json):
//   { access_token, refresh_token, expires_at, refresh_expires_at,
//     open_id, scope, username? }
// access_token dura ~24h — getTTToken renova via refresh_token
// (valido ~365d) automaticamente. Roda dentro do site (rotas de auth)
// e nos scripts via prisma normal.

const TOKEN_KEY = "tt-token";
const AUTH = "https://open.tiktokapis.com/v2/oauth/token/";
const API = "https://open.tiktokapis.com/v2";

export interface TTToken {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch ms
  refresh_expires_at: number;
  open_id: string;
  scope: string;
  username?: string;
}

export function ttClientKey() {
  return process.env.TT_CLIENT_KEY ?? "";
}
export function ttClientSecret() {
  return process.env.TT_CLIENT_SECRET ?? "";
}
export function ttRedirectUri() {
  return `${(process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br").replace(/\/$/, "")}/api/tt-auth/callback`;
}
export function ttAuthUrl(state: string) {
  const p = new URLSearchParams({
    client_key: ttClientKey(),
    scope: "user.info.basic,video.upload,video.publish",
    response_type: "code",
    redirect_uri: ttRedirectUri(),
    state,
  });
  return `https://www.tiktok.com/v2/auth/authorize/?${p}`;
}

async function postToken(fields: Record<string, string>) {
  const body = new URLSearchParams({
    client_key: ttClientKey(),
    client_secret: ttClientSecret(),
    ...fields,
  });
  // TikTok exige Content-Type EXATO "application/x-www-form-urlencoded" —
  // o ";charset=UTF-8" que o fetch adiciona sozinho retorna "malformed".
  const r = await fetch(AUTH, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const d = (await r.json()) as Record<string, unknown> & { error?: string };
  if (!r.ok || d.error || !d.access_token) {
    const sent = Object.fromEntries(
      [...body.entries()].map(([k, v]) => [k, k === "client_secret" ? "***" : `${v.slice(0, 12)}…(${v.length})`]),
    );
    throw new Error(`tiktok token: ${JSON.stringify(d).slice(0, 300)} | enviado: ${JSON.stringify(sent)}`);
  }
  return d;
}

export async function exchangeCode(code: string): Promise<TTToken> {
  const d = await postToken({
    code,
    grant_type: "authorization_code",
    redirect_uri: ttRedirectUri(),
  });
  return {
    access_token: String(d.access_token),
    refresh_token: String(d.refresh_token),
    expires_at: Date.now() + Number(d.expires_in ?? 86400) * 1000,
    refresh_expires_at:
      Date.now() + Number(d.refresh_expires_in ?? 31536000) * 1000,
    open_id: String(d.open_id ?? ""),
    scope: String(d.scope ?? ""),
  };
}

async function saveToken(t: TTToken) {
  await syncPrisma.scriptState.upsert({
    where: { key: TOKEN_KEY },
    create: { key: TOKEN_KEY, value: t as unknown as object },
    update: { value: t as unknown as object },
  });
}

export async function getTTToken(force = false): Promise<TTToken | null> {
  const row = await syncPrisma.scriptState.findUnique({ where: { key: TOKEN_KEY } });
  const t = row?.value as TTToken | undefined;
  if (!t?.access_token) return null;
  if (!force && t.expires_at - Date.now() > 10 * 60_000) return t;
  if (t.refresh_expires_at && t.refresh_expires_at < Date.now()) return null;
  try {
    const d = await postToken({
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    });
    const nt: TTToken = {
      access_token: String(d.access_token),
      refresh_token: String(d.refresh_token ?? t.refresh_token),
      expires_at: Date.now() + Number(d.expires_in ?? 86400) * 1000,
      refresh_expires_at:
        Date.now() + Number(d.refresh_expires_in ?? 31536000) * 1000,
      open_id: String(d.open_id ?? t.open_id),
      scope: String(d.scope ?? t.scope),
      username: t.username,
    };
    await saveToken(nt);
    return nt;
  } catch {
    return t.expires_at > Date.now() ? t : null;
  }
}

export async function ttApi(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<Record<string, unknown>> {
  const t = await getTTToken();
  if (!t) throw new Error("sem token TikTok — autorize em /api/tt-auth/start");
  const r = await fetch(`${API}${path}`, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: {
      Authorization: `Bearer ${t.access_token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) {
    const err = d.error as { code?: string; message?: string } | undefined;
    throw new Error(`tiktok ${path}: HTTP ${r.status} ${err?.code ?? ""} ${err?.message ?? JSON.stringify(d).slice(0, 200)}`);
  }
  return d;
}
