// Oferta rotativa do widget Chatwoot: sorteia 1 produto do top desconto
// e atualiza a mensagem das campanhas "Oferta em destaque" (uma por
// dominio: apex e www). O visitante ve o produto como card no widget
// ~8s apos entrar no site; ao clicar, a conversa e criada com o mesmo
// texto e o link passa por /ir/{id} (clique comissionado).
//
// Roda via cron (scripts/chatwoot-offer-cron.sh). O widget cacheia a
// lista de campanhas por 1h, entao a troca aparece em ate ~1h.
//
// Env:
//   CHATWOOT_API_URL    default https://chat.ofertacoradar.com.br
//   CHATWOOT_API_TOKEN  api_access_token de usuario admin (do
//                       deploy/chatwoot/.env)
//   CHATWOOT_ACCOUNT_ID default 1
//   CHATWOOT_CAMPAIGN_IDS  display_ids separados por virgula
//                       (default "2,3")

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { prisma } from "../src/lib/db";
import { formatPrice } from "../src/lib/format";

const API =
  process.env.CHATWOOT_API_URL ?? "https://chat.ofertacoradar.com.br";
const TOKEN = process.env.CHATWOOT_API_TOKEN;
const ACCOUNT = process.env.CHATWOOT_ACCOUNT_ID ?? "1";
const CAMPAIGN_IDS = (process.env.CHATWOOT_CAMPAIGN_IDS ?? "2,3")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SITE =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://ofertacoradar.com.br";

// Historico local dos ultimos produtos exibidos — nunca repete.
const SEEN_FILE = "logs/.chatwoot-offer-seen";
const SEEN_CAP = 150;

function recentIds(): Set<number> {
  try {
    if (!existsSync(SEEN_FILE)) return new Set();
    return new Set(
      readFileSync(SEEN_FILE, "utf8")
        .split("\n")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    );
  } catch {
    return new Set();
  }
}

function markSeen(id: number) {
  try {
    const ids = [...recentIds(), id].slice(-SEEN_CAP);
    writeFileSync(SEEN_FILE, ids.join("\n") + "\n");
  } catch {
    // sem historico a oferta so pode repetir — aceitavel
  }
}

async function pickProduct() {
  const seen = recentIds();
  // pool maior (top 1500 por desconto) p/ variedade de lojas/produtos;
  // exclui os ultimos ~150 ja exibidos
  const pool = await prisma.product.findMany({
    where: {
      active: true,
      imageUrl: { not: null },
      price: { gt: 0 },
      discountPct: { not: null },
    },
    select: {
      id: true,
      title: true,
      price: true,
      oldPrice: true,
      discountPct: true,
      merchant: true,
      currency: true,
    },
    orderBy: { discountPct: { sort: "desc", nulls: "last" } },
    take: 1500,
  });
  const fresh = pool.filter((p) => !seen.has(p.id));
  const candidates = fresh.length ? fresh : pool;
  if (!candidates.length) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function buildMessage(p: NonNullable<Awaited<ReturnType<typeof pickProduct>>>) {
  const lines = [`🔥 ${p.title}`, ""];
  const preco = formatPrice(Number(p.price), p.currency ?? "BRL");
  const de = p.oldPrice ? formatPrice(Number(p.oldPrice), p.currency ?? "BRL") : null;
  const off = p.discountPct ? ` — ${p.discountPct}% OFF` : "";
  lines.push(`💰 ${preco}${de ? ` (de ${de})` : ""}${off}`);
  if (p.merchant) lines.push(`🏪 ${p.merchant}`);
  lines.push("", "Oferta por tempo limitado no Ofertaço Radar 👇");
  lines.push(`${SITE}/ir/${p.id}`);
  return lines.join("\n");
}

async function updateCampaign(displayId: string, message: string) {
  const res = await fetch(
    `${API}/api/v1/accounts/${ACCOUNT}/campaigns/${displayId}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        api_access_token: TOKEN ?? "",
      },
      body: JSON.stringify({ campaign: { message } }),
    },
  );
  if (!res.ok) {
    throw new Error(`campaign ${displayId}: HTTP ${res.status} ${await res.text()}`);
  }
}

async function main() {
  if (!TOKEN) throw new Error("CHATWOOT_API_TOKEN nao definido");
  const product = await pickProduct();
  if (!product) {
    console.log("nenhum produto elegivel — campanha mantida como esta");
    return;
  }
  const message = buildMessage(product);
  for (const id of CAMPAIGN_IDS) {
    await updateCampaign(id, message);
    console.log(`campaign ${id} atualizada`);
  }
  markSeen(product.id);
  console.log(`produto #${product.id}: ${product.title.slice(0, 60)}`);
  console.log("--- mensagem ---\n" + message);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
