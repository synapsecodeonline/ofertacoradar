import { syncPrisma as prisma } from "./db";
import {
  fetchLomadeeBrandsPage,
  fetchLomadeeCampaignsPage,
  fetchLomadeeProductsPage,
  normalizeLomadeeCampaign,
  type LomadeeBrand,
} from "./feed";
import {
  fetchMercadoLivrePage,
  ML_LIMIT,
  ML_QUERIES,
} from "./mercadolivre";
import {
  CHECKABLE_PREFIXES,
  mapLimit,
  validateProductLink,
} from "./linkcheck";
import {
  LOCK_STALE_MS,
  acquireLock,
  beat,
  busyFresh,
  clearError,
  errorBackoffActive,
  noteError,
  releaseLock,
  startHeartbeat,
} from "./sync-lock";
import { startAmazonSync } from "./amazon";
import { upsertByExternalId } from "./upsert";
import { startAwinSync } from "./awin";
import { markDeadLinks, purgeProducts, purgeProductsByIds } from "./product-purge";
import { getTrackedUrl } from "./shortener";
import { sleep } from "@/lib/sleep";

// Sync incremental disparado pelo trafego: cada pageview processa um pedaco
// do ciclo em background (apos a resposta), sem atrasar o usuario.
// Ciclo Lomadee: brands -> campaigns (ofertas camp:) -> products (prod:) -> espera TTL -> recomeca.

// Fontes de afiliado (ver externalId em Product):
//   camp: = oferta/cupom Lomadee | prod: = produto Lomadee
//   ml:   = produto Mercado Livre | aw:  = produto Awin
const STATE_KEY = "main";
const BUDGET_MS = 45_000; // tempo maximo de trabalho por invocacao
const CYCLE_TTL_MS = 60_000; // novo ciclo completo a cada 1 minuto


// Upsert compartilhado: ver src/lib/upsert.ts (usado tb pela Awin)

// Inicio do ciclo atual (marcado na fase brands). A reconciliacao usa
// updatedAt dos produtos: quem o feed ainda retorna recebe timestamp
// novo a cada ciclo; quem sumiu fica velho e e desativado.
const META_KEY = "meta";

async function reconcileLomadeeFeed() {
  const meta = await prisma.syncState.findUnique({ where: { key: META_KEY } });
  const since = meta?.lastCycleAt;
  if (!since) return;
  const d = await purgeProducts({
    active: true,
    updatedAt: { lt: since },
    OR: [
      { externalId: { startsWith: "prod-lomadee:" } },
      { externalId: { startsWith: "camp-lomadee:" } },
    ],
  });
  if (d > 0) {
    console.log(`[syncer] ${d} itens Lomadee ausentes do feed removidos`);
  }
}

async function runCycle(apiKey: string, baseUrl: string) {
  const state = await prisma.syncState.findUnique({ where: { key: STATE_KEY } });
  if (!state) return;

  let { phase, page } = state;
  // Migracao: "links" virou ciclo proprio (LINKS_STATE_KEY). Estado
  // legado aqui significava "catalogo completo, so validacao de links
  // pendente" — marca done para o proximo ciclo recomecar o catalogo.
  if (phase === "links") {
    phase = "done";
    page = 1;
    await prisma.syncState.update({
      where: { key: STATE_KEY },
      data: { phase, page },
    });
  }
  if (phase === "done") {
    await prisma.syncState.update({
      where: { key: STATE_KEY },
      data: { phase: "brands", page: 1, orgsCleared: false },
    });
    // marca o inicio do ciclo para a reconciliacao do feed
    await prisma.syncState.upsert({
      where: { key: META_KEY },
      create: { key: META_KEY, lastCycleAt: new Date() },
      update: { lastCycleAt: new Date() },
    });
    phase = "brands";
    page = 1;
  }

  const deadline = Date.now() + BUDGET_MS;
  const timeLeft = () => Date.now() < deadline;
  const save = () =>
    prisma.syncState.update({
      where: { key: STATE_KEY },
      // busyAt como heartbeat: mantem a trava fresca enquanto ha
      // progresso — sem isso ciclos longos (>3min) pareciam "travados"
      // e a trava expirava permitindo syncs duplicados.
      data: { phase, page, busyAt: new Date() },
    });

  // Fase 1: marcas (base p/ nome/logo das ofertas)
  const brands = new Map<string, LomadeeBrand>();
  while (phase === "brands" && timeLeft()) {
    const { items, totalPages } = await fetchLomadeeBrandsPage(
      apiKey,
      baseUrl,
      page,
    );
    for (const b of items) {
      brands.set(b.id, b);
      await prisma.brand
        .upsert({
          where: { id: b.id },
          create: { id: b.id, name: b.name, logo: b.logo, site: b.site, segment: b.segment },
          update: { name: b.name, logo: b.logo, site: b.site, segment: b.segment },
        })
        .catch(() => {});
    }
    if (page >= totalPages) {
      await prisma.affiliatedOrg.deleteMany();
      phase = "campaigns";
      page = 1;
    } else {
      page++;
    }
    await save();
    await sleep(300);
  }
  if (phase === "brands") return;

  if (brands.size === 0) {
    const rows = await prisma.brand.findMany();
    for (const b of rows) {
      brands.set(b.id, {
        id: b.id,
        name: b.name,
        logo: b.logo ?? undefined,
        site: b.site ?? undefined,
        segment: (b as { segment?: string | null }).segment ?? undefined,
      });
    }
  }

  // Fase 2: campanhas -> ofertas/cupons com link lmdee.link
  let consecutiveFailures = 0;
  while (phase === "campaigns" && timeLeft()) {
    let result: { items: import("./feed").LomadeeCampaign[]; totalPages: number };
    try {
      result = await fetchLomadeeCampaignsPage(apiKey, baseUrl, page);
    } catch {
      page++;
      if (++consecutiveFailures > 30) {
        phase = "products";
        page = 1;
      }
      await save();
      continue;
    }
    consecutiveFailures = 0;

    for (const c of result.items) {
      const brand = c.organizationId ? brands.get(c.organizationId) : undefined;
      const n = normalizeLomadeeCampaign(c, brand);
      if (!n || !n.product.imageUrl) continue;
      await upsertByExternalId(
        n.product,
        n.org?.organizationId ? brands.get(n.org.organizationId)?.name : undefined,
        brand?.segment,
      ).catch(() => {});
      if (n.org) {
        await prisma.affiliatedOrg
          .upsert({
            where: { organizationId: n.org.organizationId },
            create: {
              organizationId: n.org.organizationId,
              name: n.org.name,
            },
            update: { name: n.org.name },
          })
          .catch(() => {});
      }
    }

    if (page >= result.totalPages) {
      phase = "products";
      page = 1;
    } else {
      page++;
    }
    await save();
    await sleep(300);
  }
  if (phase === "campaigns") return;

  // Fase 3: catalogo Lomadee -> so produtos prod: de orgs afiliadas e preco > 0
  const orgIds = new Set(
    (await prisma.affiliatedOrg.findMany({ select: { organizationId: true } }))
      .map((o) => o.organizationId),
  );
  // Nome da org afiliada vira merchant quando o catalogo nao informa
  const orgNames = new Map(
    (
      await prisma.affiliatedOrg.findMany({
        select: { organizationId: true, name: true },
      })
    )
      .filter((o) => o.name)
      .map((o) => [o.organizationId, o.name!]),
  );
  if (orgIds.size === 0) {
    phase = "done";
    await reconcileLomadeeFeed();
    await prisma.syncState.update({
      where: { key: STATE_KEY },
      data: { phase: "done", page: 1, lastCycleAt: new Date() },
    });
    return;
  }

  // A API de produtos da Lomadee limita paginacao a offset 10000
  // (~10,1k itens com limit=100) — catalogo maior nao e alcancavel.
  // Ao bater o teto, encerra o ciclo SEM reconciliar: itens alem do
  // offset nao foram vistos, nao estao mortos — reconciliar aqui
  // apagaria ~12k produtos vivos.
  let truncated = false;
  while (phase === "products" && timeLeft()) {
    let items: Awaited<ReturnType<typeof fetchLomadeeProductsPage>>["items"];
    try {
      ({ items } = await fetchLomadeeProductsPage(apiKey, baseUrl, page, 100));
    } catch (e) {
      if (String(e).includes("max_offset_exceeded")) {
        truncated = true;
        console.log(
          "[syncer] Lomadee products: offset maximo (10000) atingido — ciclo truncado, reconcile pulado",
        );
        break;
      }
      throw e;
    }
    for (const p of items) {
      if (
        !p.organizationId ||
        !orgIds.has(p.organizationId) ||
        p.price === 0 ||
        !p.imageUrl
      ) {
        continue;
      }
      await upsertByExternalId(
        {
          ...p,
          externalId: `prod-lomadee:${p.externalId}`,
          affiliateUrl: undefined,
        },
        p.organizationId ? orgNames.get(p.organizationId) : undefined,
        p.organizationId ? brands.get(p.organizationId)?.segment : undefined,
      ).catch(() => {});
    }
    if (items.length < 100) {
      // catalogo varrido: o que nao foi visto neste ciclo saiu do feed
      await reconcileLomadeeFeed();
      phase = "done";
      page = 1;
    } else {
      page++;
    }
    await save();
    await sleep(300);
  }

  if (truncated) {
    phase = "done";
    page = 1;
  }

  if (phase === "done") {
    await prisma.syncState.update({
      where: { key: STATE_KEY },
      data: { phase: "done", page: 1, lastCycleAt: new Date() },
    });
  }
}

// ---- Sync Mercado Livre (independente da Lomadee) ----
// Chave propria no SyncState ("ml"): nao depende de LOMADEE_API_KEY e nao
// interfere no ciclo Lomadee. Fases: q:{indice da query} com page=offset.

const ML_STATE_KEY = "ml";
const ML_MAX_OFFSET = 1000; // teto da API de busca ML (~33 paginas de ML_LIMIT por query)

async function runMLCycle() {
  const state = await prisma.syncState.findUnique({
    where: { key: ML_STATE_KEY },
  });
  if (!state) return;

  let qi = 0;
  let page = 1;
  if (state.phase.startsWith("q:")) {
    qi = Number(state.phase.slice(2)) || 0;
    page = state.page;
  } else if (state.phase !== "done") {
    qi = 0;
    page = 1;
  }

  const deadline = Date.now() + BUDGET_MS;
  const save = () =>
    prisma.syncState.update({
      where: { key: ML_STATE_KEY },
      // heartbeat da trava (ver runCycle)
      data: { phase: `q:${qi}`, page, busyAt: new Date() },
    });

  let consecutiveFailures = 0;
  while (qi < ML_QUERIES.length && Date.now() < deadline) {
    let result: Awaited<ReturnType<typeof fetchMercadoLivrePage>>;
    try {
      result = await fetchMercadoLivrePage(ML_QUERIES[qi], (page - 1) * ML_LIMIT);
    } catch {
      // pula a query em vez de abortar o ciclo
      qi++;
      page = 1;
      if (++consecutiveFailures > 10) {
        await noteError(ML_STATE_KEY, "API do Mercado Livre sem resposta");
        break;
      }
      await save();
      await sleep(400);
      continue;
    }
    consecutiveFailures = 0;

    if (!result) {
      // sem token configurado: encerra o ciclo e tenta de novo no proximo TTL
      await prisma.syncState.update({
        where: { key: ML_STATE_KEY },
        data: { phase: "done", page: 1, lastCycleAt: new Date() },
      });
      return;
    }

    for (const p of result.items) {
      if (!p.imageUrl) continue;
      await upsertByExternalId(p, "Mercado Livre").catch(() => {});
    }

    if ((page - 1) * ML_LIMIT + ML_LIMIT >= ML_MAX_OFFSET ||
        (page - 1) * ML_LIMIT + ML_LIMIT >= result.total) {
      qi++;
      page = 1;
    } else {
      page++;
    }
    await save();
    await sleep(400);
  }

  if (qi >= ML_QUERIES.length) {
    await prisma.syncState.update({
      where: { key: ML_STATE_KEY },
      data: { phase: "done", page: 1, lastCycleAt: new Date() },
    });
  }
}

// ---- Trava + heartbeat compartilhados ----

async function runMLLocked() {
  const hb = startHeartbeat(ML_STATE_KEY);
  try {
    await runMLCycle();
    await clearError(ML_STATE_KEY);
  } catch (e) {
    console.error("[syncer:ml] ciclo falhou:", e);
    await noteError(ML_STATE_KEY, e instanceof Error ? e.message : String(e));
  } finally {
    await releaseLock(ML_STATE_KEY, hb);
  }
}

async function runLomadeeLocked(apiKey: string, baseUrl: string) {
  const hb = startHeartbeat(STATE_KEY);
  try {
    await runCycle(apiKey, baseUrl);
    await clearError(STATE_KEY);
  } catch (e) {
    console.error("[syncer] ciclo falhou:", e);
    await noteError(STATE_KEY, e instanceof Error ? e.message : String(e));
  } finally {
    await releaseLock(STATE_KEY, hb);
  }
}

// ---- Validacao rotativa de links (ciclo separado do catalogo) ----
// Roda em paralelo ao ciclo Lomadee sem bloquear a atualizacao de precos.
// Chave propria no SyncState ("links"): page = cursor do ultimo id
// verificado; phase "done" + lastCycleAt controlam o TTL.

const LINKS_STATE_KEY = "links";
const LINKS_TTL_MS = 30 * 60_000; // uma varredura completa a cada ~30min+

async function runLinksCycle() {
  const state = await prisma.syncState.findUnique({
    where: { key: LINKS_STATE_KEY },
  });
  if (!state) return;

  let cursor = state.phase === "done" ? 0 : state.page;
  const deadline = Date.now() + BUDGET_MS;
  const save = () =>
    prisma.syncState.update({
      where: { key: LINKS_STATE_KEY },
      data: { phase: "run", page: cursor, busyAt: new Date() },
    });

  // Produto morto pelo feed nao volta porque o upsert preserva
  // active=false quando a URL nao muda.
  while (Date.now() < deadline) {
    const batch = await prisma.product.findMany({
      where: {
        active: true,
        id: { gt: cursor },
        OR: CHECKABLE_PREFIXES.map((pre) => ({
          externalId: { startsWith: pre },
        })),
      },
      orderBy: { id: "asc" },
      take: 40,
      select: {
        id: true,
        title: true,
        url: true,
        affiliateUrl: true,
        externalId: true,
        organizationId: true,
        imageUrl: true,
      },
    });
    if (batch.length === 0) {
      await prisma.syncState.update({
        where: { key: LINKS_STATE_KEY },
        data: { phase: "done", page: 0, lastCycleAt: new Date() },
      });
      return;
    }
    const results = await mapLimit(batch, 6, (p) => validateProductLink(p));
    const deadIds: number[] = [];
    const deadExt: (string | null)[] = [];
    for (let i = 0; i < batch.length; i++) {
      if (results[i] === "dead") {
        deadIds.push(batch[i].id);
        deadExt.push(batch[i].externalId);
      }
    }
    if (deadIds.length > 0) {
      await purgeProductsByIds(deadIds).catch(() => {});
      await markDeadLinks(deadExt).catch(() => {});
    }
    // Pre-gera lmdee.link dos prod-lomadee sem cache — sem isso o
    // clique dependia da API Lomadee estar no ar na hora (falha =
    // usuario cai na URL direta SEM comissao). Com o cache quente,
    // o /ir/ sempre acha o link pronto.
    const needTrack = batch.filter(
      (p) =>
        p.externalId?.startsWith("prod-lomadee:") &&
        !p.affiliateUrl &&
        p.organizationId,
    );
    if (needTrack.length > 0) {
      const have = new Set(
        (
          await prisma.trackedLink
            .findMany({
              where: { sourceUrl: { in: needTrack.map((p) => p.url) } },
              select: { sourceUrl: true },
            })
            .catch(() => [])
        ).map((t) => t.sourceUrl),
      );
      const missing = needTrack.filter((p) => !have.has(p.url));
      let made = 0;
      await mapLimit(missing, 3, async (p) => {
        if (await getTrackedUrl(p.url, p.organizationId!)) made++;
      });
      if (made > 0) {
        console.log(`[syncer:links] ${made} lmdee.link pre-gerados`);
      }
    }
    const dead = deadIds.length;
    cursor = batch[batch.length - 1].id;
    await save();
    if (dead > 0) {
      console.log(`[syncer:links] ${dead}/${batch.length} com link morto desativados`);
    }
  }
}

async function runLinksLocked() {
  const hb = startHeartbeat(LINKS_STATE_KEY);
  try {
    await runLinksCycle();
    await clearError(LINKS_STATE_KEY);
  } catch (e) {
    console.error("[syncer:links] ciclo falhou:", e);
    await noteError(LINKS_STATE_KEY, e instanceof Error ? e.message : String(e));
  } finally {
    await releaseLock(LINKS_STATE_KEY, hb);
  }
}

// Chamado via after() nas paginas junto do maybeSyncLomadee.
async function maybeSyncLinks() {
  await prisma.syncState.upsert({
    where: { key: LINKS_STATE_KEY },
    create: { key: LINKS_STATE_KEY, phase: "run", page: 0 },
    update: {},
  });
  const state = await prisma.syncState.findUnique({
    where: { key: LINKS_STATE_KEY },
  });
  if (!state) return;

  const now = Date.now();
  const lockFresh =
    state.busyAt && now - state.busyAt.getTime() < LOCK_STALE_MS;
  const cycleFresh =
    state.phase === "done" &&
    state.lastCycleAt &&
    now - state.lastCycleAt.getTime() < LINKS_TTL_MS;
  if (lockFresh || cycleFresh) return;
  if (await errorBackoffActive(LINKS_STATE_KEY)) return;
  if (!(await acquireLock(LINKS_STATE_KEY))) return;

  await runLinksLocked();
}

// ---- Sync manual de todas as fontes (botao do /admin) ----

export type SyncSourceStatus = "started" | "busy" | "skipped";

export interface ForcedSyncResult {
  results: {
    source: "lomadee" | "ml" | "awin" | "amazon";
    status: SyncSourceStatus;
  }[];
  // roda as fontes adquiridas — chamar dentro de after()
  run: () => Promise<void>;
}

// Adquire a trava de cada fonte disponível e devolve o status na hora.
// O trabalho pesado fica para run() (executar via after() na rota).
export async function startAllSyncs(): Promise<ForcedSyncResult> {
  const results: ForcedSyncResult["results"] = [];
  const tasks: (() => Promise<void>)[] = [];

  const apiKey = process.env.LOMADEE_API_KEY;
  const baseUrl = process.env.LOMADEE_API_URL ?? "https://api.lomadee.com.br";
  if (!apiKey) {
    results.push({ source: "lomadee", status: "skipped" });
  } else {
    await prisma.syncState.upsert({
      where: { key: STATE_KEY },
      create: { key: STATE_KEY },
      update: {},
    });
    const st = await prisma.syncState.findUnique({ where: { key: STATE_KEY } });
    if (busyFresh(st?.busyAt ?? null) || !(await acquireLock(STATE_KEY))) {
      results.push({ source: "lomadee", status: "busy" });
    } else {
      results.push({ source: "lomadee", status: "started" });
      tasks.push(() => runLomadeeLocked(apiKey, baseUrl));
    }
  }

  if (!process.env.ML_CLIENT_ID || !process.env.ML_CLIENT_SECRET) {
    results.push({ source: "ml", status: "skipped" });
  } else {
    await prisma.syncState.upsert({
      where: { key: ML_STATE_KEY },
      create: { key: ML_STATE_KEY, phase: "q:0", page: 1 },
      update: {},
    });
    const st = await prisma.syncState.findUnique({ where: { key: ML_STATE_KEY } });
    if (busyFresh(st?.busyAt ?? null) || !(await acquireLock(ML_STATE_KEY))) {
      results.push({ source: "ml", status: "busy" });
    } else {
      results.push({ source: "ml", status: "started" });
      tasks.push(() => runMLLocked());
    }
  }

  // Awin: product datafeeds — so inicia se AWIN_FEEDS estiver configurado
  const aw = await startAwinSync();
  if (aw.status === "started" && aw.run) tasks.push(aw.run);
  results.push({ source: "awin", status: aw.status });

  // Amazon: PA-API — so inicia se AMZ_API_KEY/SECRET estiverem configurados
  const amz = await startAmazonSync();
  if (amz.status === "started" && amz.run) tasks.push(amz.run);
  results.push({ source: "amazon", status: amz.status });

  return {
    results,
    run: async () => {
      await Promise.all(tasks.map((t) => t()));
    },
  };
}

// Chamado via after() junto do maybeSyncLomadee: nunca bloqueia a resposta
export async function maybeSyncML(force = false) {
  if (!process.env.ML_CLIENT_ID || !process.env.ML_CLIENT_SECRET) return;
  // ML_SYNC=0 desliga o loop: a API do ML bloqueia precos/itens de
  // terceiros (403 PolicyAgent) e nao existe feed de afiliado — o sync
  // rodava a cada ciclo retornando 0 produtos e queimando rate limit.
  // Ofertas do ML continuam entrando via Lomadee/Awin.
  if (process.env.ML_SYNC === "0") return;

  await prisma.syncState.upsert({
    where: { key: ML_STATE_KEY },
    create: { key: ML_STATE_KEY, phase: "q:0", page: 1 },
    update: {},
  });
  const state = await prisma.syncState.findUnique({
    where: { key: ML_STATE_KEY },
  });
  if (!state) return;

  const now = Date.now();
  const lockFresh =
    state.busyAt && now - state.busyAt.getTime() < LOCK_STALE_MS;
  const cycleFresh =
    !force &&
    state.phase === "done" &&
    state.lastCycleAt &&
    now - state.lastCycleAt.getTime() < CYCLE_TTL_MS;
  if (lockFresh || cycleFresh) return;
  if (!force && (await errorBackoffActive(ML_STATE_KEY))) return;
  if (!(await acquireLock(ML_STATE_KEY))) return;

  await runMLLocked();
}

// Chamado via after() nas paginas: nunca bloqueia a resposta
export async function maybeSyncLomadee(force = false) {
  // Validacao de links roda em ciclo proprio, independente do catalogo —
  // comeca antes dos early-returns para nao ficar refem do estado do sync.
  await maybeSyncLinks().catch(() => {});

  const apiKey = process.env.LOMADEE_API_KEY;
  if (!apiKey) return;
  const baseUrl = process.env.LOMADEE_API_URL ?? "https://api.lomadee.com.br";

  await prisma.syncState.upsert({
    where: { key: STATE_KEY },
    create: { key: STATE_KEY },
    update: {},
  });
  const state = await prisma.syncState.findUnique({ where: { key: STATE_KEY } });
  if (!state) return;

  const now = Date.now();
  const lockFresh =
    state.busyAt && now - state.busyAt.getTime() < LOCK_STALE_MS;
  const cycleFresh =
    !force &&
    state.phase === "done" &&
    state.lastCycleAt &&
    now - state.lastCycleAt.getTime() < CYCLE_TTL_MS;
  if (lockFresh || cycleFresh) return;
  if (!force && (await errorBackoffActive(STATE_KEY))) return;
  if (!(await acquireLock(STATE_KEY))) return;

  await runLomadeeLocked(apiKey, baseUrl);
}
