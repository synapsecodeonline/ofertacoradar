// Ponte Instagram DM <-> Chatwoot.
//
// Entrada: Meta webhook (objeto "instagram") -> /webhooks/instagram
// Saida:   Chatwoot API inbox -> webhook -> /api/ig-cw -> DM no IG.
//
// O canal nativo do Chatwoot exige "Instagram Login" (nao disponivel em
// apps novos — so Unified Login). Este bridge usa o token de System User
// (Facebook Login, graph.facebook.com) que ja tem instagram_manage_messages.
//
// Mapa igsid -> {contactId, convId} fica em ScriptState "ig-bridge-map".

import { prisma } from "./db";

const CW_BASE = process.env.CHATWOOT_BASE_URL ?? "https://chat.ofertacoradar.com.br";
const CW_TOKEN = process.env.CHATWOOT_API_TOKEN ?? "";
const CW_ACCOUNT = process.env.CHATWOOT_ACCOUNT_ID ?? "1";
const INBOX_ID = Number(process.env.IG_BRIDGE_INBOX_ID ?? 2);
const IG_USER = process.env.META_IG_USER_ID ?? "17841473417913324";
const IG_TOKEN = process.env.META_IG_ACCESS_TOKEN ?? "";
const GRAPH = "https://graph.facebook.com/v23.0";
const MAP_KEY = "ig-bridge-map";

type IgMap = Record<string, { contactId: number; convId: number }>;

async function loadMap(): Promise<IgMap> {
  const row = await prisma.scriptState.findUnique({ where: { key: MAP_KEY } });
  return (row?.value as IgMap) ?? {};
}
async function saveMap(map: IgMap) {
  await prisma.scriptState.upsert({
    where: { key: MAP_KEY },
    create: { key: MAP_KEY, value: map },
    update: { value: map },
  });
}

async function cw(path: string, init?: RequestInit) {
  const r = await fetch(`${CW_BASE}/api/v1/accounts/${CW_ACCOUNT}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      api_access_token: CW_TOKEN,
      ...(init?.headers ?? {}),
    },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`chatwoot ${path} -> ${r.status}: ${JSON.stringify(d).slice(0, 300)}`);
  return d;
}

async function findContact(igsid: string) {
  const d = await cw(`/contacts/search?q=${encodeURIComponent("ig:" + igsid)}`);
  const list = d.payload ?? d;
  return Array.isArray(list) ? list[0] : null;
}

async function ensureConversation(igsid: string, name?: string) {
  const map = await loadMap();
  const hit = map[igsid];
  if (hit?.convId) return hit;

  let contact = await findContact(igsid).catch(() => null);
  if (!contact) {
    contact = await cw("/contacts", {
      method: "POST",
      body: JSON.stringify({
        inbox_id: INBOX_ID,
        identifier: `ig:${igsid}`,
        name: name || "Instagram",
        source_id: igsid,
      }),
    });
  }
  // ConversationBuilder localiza o contato pelo contact_inbox.source_id
  const conv = await cw("/conversations", {
    method: "POST",
    body: JSON.stringify({
      source_id: igsid,
      inbox_id: INBOX_ID,
      status: "open",
    }),
  });
  const entry = { contactId: contact.id, convId: conv.id };
  map[igsid] = entry;
  await saveMap(map);
  return entry;
}

export async function postIncoming(igsid: string, text: string, name?: string) {
  const { convId } = await ensureConversation(igsid, name);
  await cw(`/conversations/${convId}/messages`, {
    method: "POST",
    body: JSON.stringify({ content: text, message_type: 0 }),
  });
}

// Chatwoot -> Instagram: so mensagens de agente (outgoing) de conversas
// que o bridge criou (convId presente no mapa).
export async function relayToInstagram(convId: number, text: string) {
  const map = await loadMap();
  const igsid = Object.keys(map).find((k) => map[k].convId === convId);
  if (!igsid || !IG_TOKEN) return false;
  const r = await fetch(`${GRAPH}/${IG_USER}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      access_token: IG_TOKEN,
      recipient: { id: igsid },
      messaging_type: "RESPONSE",
      message: { text },
    }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`IG send -> ${r.status}: ${JSON.stringify(d).slice(0, 300)}`);
  return true;
}
