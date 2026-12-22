import { createHmac, timingSafeEqual } from "node:crypto";
import { postIncoming } from "@/lib/igBridge";

// Webhook da Meta (objeto "instagram") — configurado no app Meta como
// https://chat.ofertacoradar.com.br/webhooks/instagram; o Traefik roteia
// esse path para o site-web (ver labels em docker-compose.yml).
//
// GET  = verificacao do webhook (hub.challenge)
// POST = eventos de mensagem -> cria conversa/mensagem no Chatwoot

const VERIFY_TOKEN = process.env.INSTAGRAM_VERIFY_TOKEN ?? "";
const APP_SECRET = process.env.META_APP_SECRET ?? process.env.INSTAGRAM_APP_SECRET ?? "";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const mode = u.searchParams.get("hub.mode");
  const token = u.searchParams.get("hub.verify_token");
  const challenge = u.searchParams.get("hub.challenge");
  if (mode === "subscribe" && token && token === VERIFY_TOKEN) {
    return new Response(challenge ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

function validSignature(raw: string, sig: string | null): boolean {
  if (!APP_SECRET || !sig?.startsWith("sha256=")) return !APP_SECRET; // sem secret configurado: aceita (log via caller)
  const expected =
    "sha256=" + createHmac("sha256", APP_SECRET).update(raw).digest("hex");
  try {
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

interface IgMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; app_id?: number; attachments?: unknown[] };
  postback?: { title?: string; payload?: string };
}

export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("x-hub-signature-256");
  if (!validSignature(raw, sig)) {
    console.warn("[ig-hook] assinatura invalida");
    return new Response("invalid signature", { status: 403 });
  }

  let body: { object?: string; entry?: { messaging?: IgMessaging[] }[] };
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  if (body.object !== "instagram") return new Response("ok", { status: 200 });

  const jobs: Promise<void>[] = [];
  for (const entry of body.entry ?? []) {
    for (const m of entry.messaging ?? []) {
      // ignora ecos das nossas proprias mensagens e receipts
      if (m.message?.is_echo || m.message?.app_id) continue;
      const igsid = m.sender?.id;
      if (!igsid) continue;
      const text =
        m.message?.text ??
        (m.postback ? `[postback] ${m.postback.title ?? m.postback.payload ?? ""}` : "");
      if (!text) {
        // midia/sticker: avisa no chat em vez de ignorar silenciosamente
        if (m.message?.attachments?.length) {
          jobs.push(
            postIncoming(igsid, "📎 [mídia recebida — responda por aqui]"),
          );
        }
        continue;
      }
      jobs.push(postIncoming(igsid, text));
    }
  }
  // responde 200 rapido; processa em background
  void Promise.allSettled(jobs).then((rs) => {
    for (const r of rs) if (r.status === "rejected") console.error("[ig-hook]", r.reason);
  });
  return new Response("ok", { status: 200 });
}
