// Scrape de catalogo Mercado Livre via sessao logada (Playwright).
// O ML bloqueia API de precos (403 PolicyAgent) e busca anonima
// (account-verification), mas com a sessao do ml-login.ts as paginas
// lista.mercadolivre.com.br/*, /mais-vendidos, /black-friday e /c/* abrem.
//
// Uso:  npx tsx --env-file=.env scripts/ml-scrape.ts [opcoes]
//   --pages N     limite de paginas de busca (default: 1 por query)
//   --delay MS    pausa entre paginas (default: 5000)
//   --only TRECHO filtra queries/fontes que contenham o trecho
//   --dry         so lista, nao grava
//   --max-new N   maximo de produtos NOVOS gravados nesta execucao
//
// Rodar local (IP residencial + sessao). Sessao expira — se voltar
// account-verification em tudo, refaca scripts/ml-login.ts.
import { chromium, type BrowserContext, type Page } from "playwright";
import { upsertByExternalId } from "../src/lib/upsert";
import { reportScrape } from "../src/lib/scrape-state";
import { purgeProductsByIds, capScrapeSources } from "../src/lib/product-purge";
import { prisma } from "../src/lib/db";
import { homedir } from "os";
import { join } from "path";
import { sleep } from "../src/lib/sleep";

const PROFILE = join(homedir(), ".config/ofertacoradar/ml-profile2");
process.env.LD_LIBRARY_PATH = `${join(
  homedir(),
  ".local/share/ofertacoradar-chromelibs/x86_64-linux-gnu",
)}:${process.env.LD_LIBRARY_PATH ?? ""}`;

const QUERIES = [
  "iphone", "celular", "galaxy s24", "notebook", "notebook gamer",
  "ps5", "playstation", "nintendo switch", "xbox", "smart tv",
  "smart tv 55", "fone de ouvido bluetooth", "caixa de som jbl",
  "echo dot", "echo show", "airfryer", "perfume", "tenis",
  "smartwatch", "mi band", "drone", "geladeira", "lava e seca",
  "aspirador de po", "cafeteira", "console", "monitor gamer",
  "cadeira gamer", "tablet", "power bank", "ssd", "mochila",
  "oculos de sol", "creatina", "whey protein", "serum facial",
  "jogo de panelas", "panela de pressao", "garrafa termica",
  "squeeze", "repetidor wifi", "roteador", "hd externo",
];
const DEAL_PAGES = [
  "https://www.mercadolivre.com.br/mais-vendidos",
  "https://www.mercadolivre.com.br/black-friday",
];

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
// --queries "a,b,c" substitui a lista padrao (rodada direcionada
// pedida pelo botao do admin com palavras-chave do usuario)
const CUSTOM_QUERIES = (arg("queries") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const QUERIES_ALL = CUSTOM_QUERIES.length ? CUSTOM_QUERIES : QUERIES;
// Rodada direcionada (--queries) vai FUNDO: 6 paginas/query (~288
// itens) — pedido do admin espera o catalogo todo do termo, nao so
// o top 48. O cron padrao continua raso (1 pagina) p/ nao queimar
// a sessao ML.
const MAX_PAGES = Number(
  arg("pages") ?? (CUSTOM_QUERIES.length ? 6 : 1),
);
const DELAY = Number(arg("delay") ?? 5000);
const ONLY = arg("only")?.toLowerCase();
const DRY = process.argv.includes("--dry");
const MAX_NEW = Number(arg("max-new") ?? Infinity);

// Categorias que o Programa de Afiliados do ML exclui — produto
// cadastrado nelas NUNCA gera comissao. Sem API de elegibilidade,
// o filtro e por titulo (word boundary p/ nao pegar "farmacia" em "arma").
const EXCLUDED_RX = [
  /\barmas?\b/i, /\bmuni[cç][aã]o\b/i, /\bfogos? de artif[ií]cio\b/i,
  /\bcarros?\b/i, /\bmotos?\b/i, /\bcaminh[oõ]es?\b/i,
  /\bim[oó]ve(?:l|is)\b/i, /\bterrenos?\b/i,
  /\busad[oa]s?\b/i, /\brecondicionad[oa]s?\b/i,
  // conteudo adulto: so termos inequivocos — "adulto" sozinho pega
  // falso positivo ("videogame para adultos e criancas")
  /\+18\b/i, /\bnsfw\b/i, /\bporn[oô]\b/i, /\ber[oó]tic[oa]s?\b/i,
  /\bsexu(?:al|ais)\b/i, /\bconte[uú]do adulto\b/i,
];
const isExcluded = (title: string) => EXCLUDED_RX.some((r) => r.test(title));

interface Found {
  catalogId: string;
  title: string;
  price: number | null;
  oldPrice: number | null;
  imageUrl: string | null;
  url: string;
}

// Extrai os cards da pagina renderizada (DOM real — o HTML vem com
// web components, entao regex no source nao resolve).
// NOTA: page.evaluate recebe uma STRING — funcao TS seria serializada
// com helpers do esbuild (__name) que nao existem no browser.
const EXTRACT_FN = `(() => {
  const num = (el) => {
    if (!el) return null;
    const f = el.querySelector(".andes-money-amount__fraction")?.textContent;
    return f ? Number(f.replace(/[^\\d]/g, "")) || null : null;
  };
  const out = [];
  const cards = document.querySelectorAll("li.ui-search-layout__item");
  for (const card of cards) {
    const a = card.querySelector("a.poly-component__title");
    const href = a?.href ?? "";
    const m = href.match(/\\/p\\/(MLB\\d+)/);
    if (!a || !m) continue;
    const title = (a.textContent ?? "").replace(/\\s+/g, " ").trim();
    const price = num(card.querySelector(".poly-price__current .andes-money-amount"));
    const oldPrice = num(card.querySelector(".andes-money-amount--previous"));
    const img = card.querySelector("img.poly-component__picture");
    let imageUrl = null;
    if (img) {
      const set = img.getAttribute("srcset") ?? "";
      const cands = set.split(",").map((s) => s.trim().split(/\\s+/)[0]).filter(Boolean);
      imageUrl = cands.find((u) => u.includes("-L.webp")) ?? cands[cands.length - 1] ?? img.src ?? null;
      imageUrl = imageUrl?.replace(/&amp;/g, "&") ?? null;
    }
    out.push({
      catalogId: m[1],
      title,
      price,
      oldPrice: oldPrice && price && oldPrice > price ? oldPrice : null,
      imageUrl,
      url: "https://www.mercadolivre.com.br/p/" + m[1],
    });
  }
  return out;
})()`;

async function extract(page: Page): Promise<Found[]> {
  return (await page.evaluate(EXTRACT_FN)) as Found[];
}

async function scrapePage(
  page: Page,
  url: string,
): Promise<{ items: Found[]; blocked: boolean }> {
  try {
    const res = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(3000);
    // bloqueio = redirect para tela de verificacao (URL final). O HTML
    // das paginas validas menciona "captcha"/"account-verification" em
    // strings de JS — nao serve como sinal.
    const blocked = /account-verification|captcha\/wall|web-risk-verification/i.test(
      page.url(),
    );
    if (blocked) {
      console.log(`  BLOQUEADO -> ${page.url().slice(0, 90)}`);
      return { items: [], blocked: true };
    }
    if (!res || res.status() >= 400) {
      console.log(`  HTTP ${res?.status()}`);
      return { items: [], blocked: false };
    }
    const items = await extract(page);
    return { items, blocked: false };
  } catch (e) {
    console.log(
      `  erro: ${e instanceof Error ? e.message.slice(0, 90) : e}`,
    );
    return { items: [], blocked: false };
  }
}

let blockedStreak = 0;

async function run() {
  const ctx: BrowserContext = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    viewport: { width: 1366, height: 900 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    // @ts-expect-error
    window.chrome = { runtime: {} };
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());

  // warmup: home + scroll humano (sem isso o ML desconfia)
  await page.goto("https://www.mercadolivre.com.br/", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(600);
  }
  console.log("sessao:", page.url());

  // fontes: paginas de oferta + buscas (_Desde_N = offset de 48/pagina)
  const urls: string[] = [];
  // com --queries a rodada e direcionada: so as palavras-chave do
  // usuario, sem as paginas genericas de ofertas
  if (!CUSTOM_QUERIES.length)
    for (const d of DEAL_PAGES) if (!ONLY || d.includes(ONLY)) urls.push(d);
  for (const q of QUERIES_ALL) {
    if (ONLY && !q.includes(ONLY)) continue;
    for (let p = 0; p < MAX_PAGES; p++) {
      const off = p * 48;
      // lista.mercadolivre.com.br usa slug com hifens — %20 devolve
      // pagina sem cards
      const slug = q.trim().toLowerCase().replace(/\s+/g, "-");
      urls.push(
        `https://lista.mercadolivre.com.br/${encodeURIComponent(slug)}${off ? `?_Desde_${off}` : ""}`,
      );
    }
  }
  console.log(`${urls.length} pagina(s).\n`);

  const existing = new Set(
    (
      await prisma.product.findMany({
        where: { externalId: { startsWith: "ml:" } },
        select: { externalId: true },
      })
    ).map((p) => p.externalId!),
  );

  // Poda continua: remove ml: ativos em categorias excluidas do
  // programa de afiliados — produto assim NUNCA gera comissao.
  const allMl = await prisma.product.findMany({
    where: { active: true, externalId: { startsWith: "ml:" } },
    select: { id: true, title: true },
  });
  const excludedIds = allMl
    .filter((p) => isExcluded(p.title))
    .map((p) => p.id);
  if (excludedIds.length) {
    await purgeProductsByIds(excludedIds);
    console.log(
      `  ${excludedIds.length} ml: removidos (categoria excluida de comissao)`,
    );
  }

  let total = 0, newCount = 0, updated = 0, skipped = 0, errors = 0;
  const seen = new Set<string>();
  // Candidatos NOVOS vao p/ buffer — no fim ordenamos por desconto e
  // gravamos so os mais atraentes ate a cota. Sem isso a cota enchia
  // com os primeiros da pagina, nao com as melhores ofertas.
  const pendingNew: Found[] = [];
  const MAX_BUFFER = 400;

  for (const url of urls) {
    console.log(`→ ${url.slice(0, 100)}`);
    const { items, blocked } = await scrapePage(page, url);
    blockedStreak = blocked ? blockedStreak + 1 : 0;
    if (blockedStreak >= 3) {
      console.log(
        "\n3 bloqueios seguidos — sessao provavelmente expirou.\n" +
          "Rode: npx tsx scripts/ml-login.ts",
      );
      break;
    }
    if (items.length === 0) {
      console.log("  0 cards");
    } else {
      console.log(`  ${items.length} cards`);
    }
    for (const it of items) {
      if (seen.has(it.catalogId)) {
        skipped++;
        continue;
      }
      seen.add(it.catalogId);
      total++;
      const ext = `ml:${it.catalogId}`;
      const isNew = !existing.has(ext);
      if (isExcluded(it.title)) {
        skipped++; // categoria excluida do programa de afiliados
        continue;
      }
      if (!it.price || !it.imageUrl) {
        skipped++;
        continue;
      }
      if (DRY) {
        console.log(
          `   [dry] ${it.catalogId} | ${it.title.slice(0, 55)} | R$ ${it.price}`,
        );
        continue;
      }
      if (isNew) {
        // buffer — gravacao adiada p/ o fim, ordenada por desconto
        if (pendingNew.length < MAX_BUFFER) pendingNew.push(it);
        else skipped++;
        continue;
      }
      try {
        // upsert tambem nos existentes: preco do ML muda e o card
        // precisa refletir — upsertByExternalId so grava PriceHistory
        // quando o preco muda de verdade. O retorno diz o que
        // ACONTECEU de verdade: created/updated/skipped (dedup
        // cross-source, tombstone, dado invalido) — antes o scrape
        // contava "novo" mesmo quando nada era gravado.
        const res = await upsertByExternalId({
          externalId: ext,
          title: it.title,
          imageUrl: it.imageUrl,
          price: it.price,
          oldPrice: it.oldPrice ?? undefined,
          merchant: "Mercado Livre",
          url: it.url,
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
      } catch (e) {
        console.log(
          `   erro ${it.catalogId}: ${e instanceof Error ? e.message.slice(0, 80) : e}`,
        );
        errors++;
      }
      await sleep(120);
    }
    await sleep(DELAY);
  }

  // Flush dos candidatos novos: maior desconto primeiro (sort
  // estavel — empate mantem a ordem das paginas, que ja e deals/
  // best-sellers antes das buscas). A cota so corta os piores.
  if (!DRY && pendingNew.length) {
    const disc = (it: Found) =>
      it.oldPrice && it.price ? (1 - it.price / it.oldPrice) * 100 : 0;
    pendingNew.sort((a, b) => disc(b) - disc(a));
    console.log(
      `\n${pendingNew.length} candidatos novos — gravando os ${MAX_NEW === Infinity ? "melhores" : `top ${MAX_NEW}`} por desconto...`,
    );
    for (const it of pendingNew) {
      if (newCount >= MAX_NEW) break;
      try {
        const res = await upsertByExternalId({
          externalId: `ml:${it.catalogId}`,
          title: it.title,
          imageUrl: it.imageUrl!,
          price: it.price!,
          oldPrice: it.oldPrice ?? undefined,
          merchant: "Mercado Livre",
          url: it.url,
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
      } catch (e) {
        console.log(
          `   erro ${it.catalogId}: ${e instanceof Error ? e.message.slice(0, 80) : e}`,
        );
        errors++;
      }
      await sleep(120);
    }
  }

  await ctx.close();
  const ativos = await prisma.product.count({
    where: { active: true, externalId: { startsWith: "ml:" } },
  });
  console.log(
    `\nPronto: ${total} unicos | ${newCount} novos + ${updated} atualizados | ${skipped} pulados | ${errors} erros.\n` +
      `ML ativos no site: ${ativos}`,
  );
  if (!DRY) {
    for (const line of await capScrapeSources()) console.log(`cap: ${line}`);
    await reportScrape("ml", true, {
      total, novos: newCount, atualizados: updated, pulados: skipped,
      erros: errors, ativos,
    });
  }
}

run()
  .catch(async (e) => {
    console.error(e);
    await reportScrape("ml", false, { erro: String(e).slice(0, 200) });
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
