import { relayToInstagram } from "@/lib/igBridge";

// Webhook de saida do Chatwoot (channel_api.webhook_url da inbox de API).
// Quando um agente responde numa conversa criada pelo bridge IG, o
// Chatwoot POSTa o evento aqui e a mensagem vira DM no Instagram.

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return new Response("bad json", { status: 400 });
  }
  if (body.event !== "message_created") return new Response("ok");

  const msg = body as {
    message_type?: number;
    content?: string;
    private?: boolean;
    sender?: { type?: string; name?: string };
    conversation?: { id?: number; status?: string };
  };
  // so mensagens de agente (outgoing) — incoming/contact seriam ecos
  if (msg.message_type !== 1 || msg.private) return new Response("ok");
  if (msg.sender?.type && msg.sender.type !== "user") return new Response("ok");

  const convId = msg.conversation?.id;
  const content = (msg.content ?? "").trim();
  if (!convId || !content) return new Response("ok");

  try {
    const sent = await relayToInstagram(convId, content);
    if (!sent) return new Response("ok"); // conversa nao e do IG
  } catch (e) {
    console.error("[ig-cw] relay falhou:", e);
    return new Response("relay error", { status: 500 });
  }
  return new Response("ok");
}
