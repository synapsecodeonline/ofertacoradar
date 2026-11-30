// Reconciliacao diaria: pedidos Lomadee x cliques do site.
//
// Puxa /affiliate/orders (ultimos 30d) e, para cada pedido, busca os
// Events de clique (type "click" ou "click_filtered:*") nas 72h
// anteriores — candidatos de origem do clique que gerou a comissao.
// A API da Lomadee NAO expoe qual link converteu; o painel mostra so
// "link generator". Este script e o jeito de cruzar pedido x nosso
// tracking: se ha clique no produto da mesma org/loja perto da data,
// provavelmente foi ele; se nao ha clique nenhum, o lmdee.link foi
// usado fora do site (ou filtrado antes do fix de bots).
//
// Snapshot dos pedidos fica em ScriptState "lomadee-orders" (JSON).
// Roda no cron diario (lomadee-orders-cron.sh) — log em logs/orders.log.
// Manual: npx tsx --env-file=.env scripts/lomadee-orders.ts [dias]

import { prisma } from "../src/lib/db";

const DAYS = Number(process.env.ORDERS_DAYS ?? process.argv[2] ?? 30);
const WINDOW_H = 72;
const MAX_CANDIDATES = 8;
const MAX_PAGES = 10;

const apiKey = process.env.LOMADEE_API_KEY;
const baseUrl = process.env.LOMADEE_API_URL ?? "https://api.lomadee.com.br";

if (!apiKey) {
  console.error("LOMADEE_API_KEY ausente no .env");
  process.exit(1);
}

interface LomadeeOrder {
  id?: string;
  orderId?: string;
  status?: string;
  commissionStatus?: string;
  value?: number;
  commission?: number;
  createdAt?: string;
  organizationId?: string;
  items?: { name?: string; price?: number; commission?: number }[];
}

async function apiGet(path: string) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { "x-api-key": apiKey! },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Lomadee ${path} -> HTTP ${res.status}`);
  return res.json();
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const br = (isoStr?: string) =>
  isoStr
    ? new Date(isoStr).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "?";

async function fetchOrders(): Promise<LomadeeOrder[]> {
  const to = new Date();
  const from = new Date(to.getTime() - DAYS * 24 * 60 * 60_000);
  const out: LomadeeOrder[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const json = await apiGet(
      `/affiliate/orders?page=${page}&limit=100&from=${iso(from)}&to=${iso(to)}`,
    );
    const items = Array.isArray(json.data) ? json.data : [];
    for (const entry of items) {
      const raw =
        (entry as { data?: LomadeeOrder }).data ?? (entry as LomadeeOrder);
      out.push(raw as LomadeeOrder);
    }
    const totalPages = json.meta?.totalPages ?? 1;
    if (page >= totalPages || items.length === 0) break;
  }
  return out;
}

async function fetchBrandNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    for (let page = 1; page <= 20; page++) {
      const json = await apiGet(`/affiliate/brands?page=${page}&limit=20`);
      const items = Array.isArray(json.data) ? json.data : [];
      for (const b of items as { id?: string; name?: string }[]) {
        if (b.id && b.name) map.set(b.id, b.name);
      }
      if (items.length === 0) break;
    }
  } catch (e) {
    console.log(`aviso: brands indisponivel (${e}) — orgs sem nome`);
  }
  return map;
}

interface ClickRow {
  createdAt: Date;
  type: string;
  productId: number | null;
  title: string | null;
  externalId: string | null;
  prodOrg: string | null;
  sessionId: string | null;
  utmSource: string | null;
  userAgent: string | null;
}

async function clicksBefore(
  until: Date,
  since: Date,
): Promise<ClickRow[]> {
  return prisma.$queryRaw<ClickRow[]>`
    SELECT e."createdAt", e.type, e."productId", e."utmSource",
           e."sessionId", e."userAgent",
           p.title, p."externalId", p."organizationId" AS "prodOrg"
    FROM "ofertacoradar"."Event" e
    LEFT JOIN "ofertacoradar"."Product" p ON p.id = e."productId"
    WHERE e.type LIKE 'click%'
      AND e."createdAt" >= ${since}
      AND e."createdAt" <= ${until}
    ORDER BY e."createdAt" DESC
    LIMIT 200
  `;
}

function fmtBRL(v?: number) {
  return v == null ? "?" : `R$ ${v.toFixed(2).replace(".", ",")}`;
}

async function main() {
  const orders = await fetchOrders();
  const brands = await fetchBrandNames();
  orders.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));

  console.log(`=== pedidos Lomadee — ultimos ${DAYS}d (${orders.length}) ===`);
  let withClicks = 0;
  let withoutClicks = 0;

  for (const o of orders) {
    const at = o.createdAt ? new Date(o.createdAt) : null;
    const brand = o.organizationId
      ? (brands.get(o.organizationId) ?? o.organizationId.slice(0, 8))
      : "?";
    const comm =
      o.commissionStatus === "approved" ? "APROVADA" : "pendente";
    console.log(
      `\nPEDIDO ${o.orderId ?? o.id} | ${br(o.createdAt)} | ` +
        `${fmtBRL(o.value)} | comissao ${fmtBRL(o.commission)} ${comm} | ${brand}`,
    );
    for (const it of (o.items ?? []).slice(0, 5)) {
      console.log(`   item: ${it.name ?? "?"} — ${fmtBRL(it.price)}`);
    }

    if (!at) continue;
    const since = new Date(at.getTime() - WINDOW_H * 3600_000);
    const clicks = await clicksBefore(at, since);
    if (clicks.length === 0) {
      withoutClicks++;
      console.log(`   -> NENHUM clique registrado nas ${WINDOW_H}h anteriores`);
      continue;
    }
    withClicks++;
    const sameOrg = clicks.filter((c) => c.prodOrg === o.organizationId);
    console.log(
      `   -> ${clicks.length} clique(s) na janela; ` +
        `${sameOrg.length} na mesma org (${brand})`,
    );
    // Candidatos: mesmos-org primeiro, depois por proximidade do pedido
    const ranked = [...clicks].sort((a, b) => {
      const ao = a.prodOrg === o.organizationId ? 0 : 1;
      const bo = b.prodOrg === o.organizationId ? 0 : 1;
      return ao - bo || b.createdAt.getTime() - a.createdAt.getTime();
    });
    for (const c of ranked.slice(0, MAX_CANDIDATES)) {
      const mins = Math.round((at.getTime() - c.createdAt.getTime()) / 60000);
      const filtered = c.type.startsWith("click_filtered") ? " [FILTRADO]" : "";
      const orgMark = c.prodOrg === o.organizationId ? " [MESMA ORG]" : "";
      const title = c.title ?? `#${c.productId ?? "?"}`;
      const src = c.externalId?.split(":")[0] ?? "?";
      console.log(
        `   -${String(mins).padStart(4)}min ${c.type}${filtered} | ${title} ` +
          `(${src})${orgMark} | sid=${c.sessionId ?? "-"} ` +
          `utm=${c.utmSource ?? "-"} | ${(c.userAgent ?? "").slice(0, 60)}`,
      );
    }
  }

  console.log(
    `\nresumo: ${withClicks} pedido(s) com clique na janela, ` +
      `${withoutClicks} sem clique registrado`,
  );

  // Snapshot p/ consulta futura (admin/scripts)
  await prisma.scriptState.upsert({
    where: { key: "lomadee-orders" },
    create: {
      key: "lomadee-orders",
      value: {
        fetchedAt: new Date().toISOString(),
        days: DAYS,
        orders: orders.map((o) => ({
          orderId: o.orderId ?? o.id,
          createdAt: o.createdAt,
          value: o.value,
          commission: o.commission,
          commissionStatus: o.commissionStatus,
          organizationId: o.organizationId,
          brand: o.organizationId
            ? (brands.get(o.organizationId) ?? null)
            : null,
          items: (o.items ?? []).length,
        })),
      },
    },
    update: {
      value: {
        fetchedAt: new Date().toISOString(),
        days: DAYS,
        orders: orders.map((o) => ({
          orderId: o.orderId ?? o.id,
          createdAt: o.createdAt,
          value: o.value,
          commission: o.commission,
          commissionStatus: o.commissionStatus,
          organizationId: o.organizationId,
          brand: o.organizationId
            ? (brands.get(o.organizationId) ?? null)
            : null,
          items: (o.items ?? []).length,
        })),
      },
    },
  });

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
