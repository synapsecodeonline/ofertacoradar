// Scrape de catalogo Shopee via sessao logada (Playwright).
// A Shopee e das mais agressivas em anti-bot: busca anonima volta
// verify/captcha e /daily_discover exige login (probe 07/12/2026).
// Com a sessao do shopee-login.ts as paginas de busca abrem — se
// voltar tudo verify/captcha, refaca o login.
//
// IMPORTANTE — o login roda no HOST (navegador visivel), mas o scrape
// roda no Docker como root: o perfil ~/.config/ofertacoradar/
// shopee-profile e compartilhado — mesmo esquema do ml-profile2.
//
// ATENCAO — link de afiliado: a Shopee NAO permite gerar link
// comissionado por URL de produto fora da API oficial. Ate a API de
// afiliados ser aprovada, os produtos shopee: entram com
// affiliateUrl vazio — o /ir/ cai no url (produto organic0, SEM
// comissao). Quando a API liberar, rodar conversao em lote
// (generate_short_link) para preencher affiliateUrl.
//
// Uso:  npx tsx --env-file=.env scripts/shopee-scrape.ts [opcoes]
//   --pages N     paginas de busca por query (default: 1)
//   --delay MS    pausa entre paginas (default: 5000)
//   --only TRECHO filtra queries que contenham o trecho
//   --dry         so lista, nao grava
//   --max-new N   maximo de produtos NOVOS gravados nesta execucao
import { chromium, type BrowserContext, type Page } from "playwright";
import { upsertByExternalId } from "../src/lib/upsert";
import { reportScrape } from "../src/lib/scrape-state";
import { purgeProductsByIds } from "../src/lib/product-purge";
import { prisma } from "../src/lib/db";
import { homedir } from "os";
import { join } from "path";
import { sleep } from "../src/lib/sleep";

const PROFILE = join(homedir(), ".config/ofertacoradar/shopee-profile");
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
// Rodada direcionada vai FUNDO (6 paginas); cron padrao raso.
const MAX_PAGES = Number(
  arg("pages") ?? (CUSTOM_QUERIES.length ? 6 : 1),
);
const DELAY = Number(arg("delay") ?? 5000);
const ONLY = arg("only")?.toLowerCase();
const DRY = process.argv.includes("--dry");
const MAX_NEW = Number(arg("max-new") ?? Infinity);

// Categorias que nenhum programa de afiliados paga (armas, adulto,
// usados) — mesmo filtro do ml-scrape, por titulo.
const EXCLUDED_RX = [
  /\barmas?\b/i, /\bmuni[cç][aã]o\b/i, /\bfogos? de artif[ií]cio\b/i,
  /\bcarros?\b/i, /\bmotos?\b/i, /\bcaminh[oõ]es?\b/i,
  /\bim[oó]ve(?:l|is)\b/i, /\bterrenos?\b/i,
  /\busad[oa]s?\b/i, /\brecondicionad[oa]s?\b/i,
  /\+18\b/i, /\bnsfw\b/i, /\bporn[oô]\b/i, /\ber[oó]tic[oa]s?\b/i,
  /\bsexu(?:al|ais)\b/i, /\bconte[uú]do adulto\b/i,
];
const isExcluded = (title: string) => EXCLUDED_RX.some((r) => r.test(title));

interface Found {
  itemKey: string; // "{shopid}_{itemid}" — vai no externalId shopee:
  title: string;
  price: number | null;
  oldPrice: number | null;
  imageUrl: string | null;
  url: string;
  sold: number | null;
}

// Extrai os cards da pagina renderizada. Links de produto Shopee:
//   /{slug}-i.{shopid}.{itemid}   e   /product/{shopid}/{itemid}
// O preco vem do texto do card ("R$ 1.299,90") — primeiro amount =
// preco atual; um segundo amount MAIOR = preco "de". Parcela
// ("em ate Xx de R$") fica DEPOIS do preco no card, entao nao
// confunde a ordem.
// NOTA: page.evaluate recebe uma STRING — funcao TS seria serializada
// com helpers do esbuild (__name) que nao existem no browser.
const EXTRACT_FN = `(() => {
  const brl = (t) => {
    const m = (t || "").match(/R\\$\\s?([\\d.]+,\\d{2})/);
    if (!m) return null;
    const n = parseFloat(m[1].replace(/\\./g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const anchors = document.querySelectorAll(
    'a[href*="-i."], a[href*="/product/"]'
  );
  const seen = new Set();
  const out = [];
  for (const a of anchors) {
    const href = a.href || "";
    let shopid = null, itemid = null;
    let m = href.match(/-i\\.(\\d+)\\.(\\d+)/);
    if (m) { shopid = m[1]; itemid = m[2]; }
    else {
      m = href.match(/\\/product\\/(\\d+)\\/(\\d+)/);
      if (m) { shopid = m[1]; itemid = m[2]; }
    }
    if (!shopid || !itemid) continue;
    const key = shopid + "_" + itemid;
    if (seen.has(key)) continue;
    seen.add(key);
    // sobe do <a> ate achar o card que contem o preco (innerText
    // com "R$"). Para no primeiro ancestral que tem — evita pegar
    // o container da pagina inteira.
    let card = a;
    for (let i = 0; i < 10 && card.parentElement; i++) {
      card = card.parentElement;
      const t = card.innerText || "";
      if (/R\\$\\s?\\d/.test(t) && t.length < 3000) break;
    }
    const text = card.innerText || "";
    const amounts = [];
    const re = /R\\$\\s?([\\d.]+,\\d{2})/g;
    let mm;
    while ((mm = re.exec(text)) && amounts.length < 4) {
      const n = parseFloat(mm[1].replace(/\\./g, "").replace(",", "."));
      if (Number.isFinite(n) && n > 0) amounts.push(n);
    }
    if (!amounts.length) continue;
    const price = amounts[0];
    // "de R$" so vale se for maior que o atual e nao for parcela
    // (parcela vem depois e e menor — a regra do maior ja filtra)
    const oldPrice = amounts.find((v) => v > price * 1.05) ?? null;
    const title =
      (a.getAttribute("title") || a.textContent || "")
        .replace(/\\s+/g, " ")
        .trim()
        .slice(0, 300) ||
      (card.querySelector("[class*='title'], [class*='Title']")?.textContent || "")
        .replace(/\\s+/g, " ")
        .trim()
        .slice(0, 300);
    // imagem: primeiro <img> do card cujo src seja CDN de produto
    // (cf.shopee) — ignora avatar/icone.
    let imageUrl = null;
    for (const img of card.querySelectorAll("img")) {
      const src = img.currentSrc || img.src || "";
      if (/cf\\.shopee|susercontent|down-|file\\//.test(src) && src.startsWith("http")) {
        imageUrl = src;
        break;
      }
    }
    // vendidos: "1,2mil vendidos", "123 vendidos" etc.
    let sold = null;
    const sm = text.match(/([\\d.,]+)\\s*(mil|k)?\\s*(vendidos|vendas)/i);
    if (sm) {
      let n = parseFloat(sm[1].replace(/\\./g, "").replace(",", "."));
      if (sm[2] && /mil|k/i.test(sm[2])) n *= 1000;
      if (Number.isFinite(n)) sold = Math.round(n);
    }
    out.push({
      itemKey: key,
      title,
      price,
      oldPrice,
      imageUrl,
      url: "https://shopee.com.br/product/" + shopid + "/" + itemid,
      sold,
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
    // scroll p/ disparar o lazy-load/infinite scroll da busca
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, 1200);
      await page.waitForTimeout(1200);
    }
    await page.waitForTimeout(2000);
    // bloqueio = tela de verificacao (URL final) — HTML de paginas
    // validas menciona captcha em strings de JS, nao serve.
    const blocked = /verify|captcha|punish/i.test(page.url());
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

  // warmup: home + scroll humano (Shopee mede comportamento)
  await page.goto("https://shopee.com.br/", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(700);
  }
  console.log("sessao:", page.url());

  // fontes: so buscas — a busca Shopee ja ordena por relevancia/
  // vendidos; nao ha pagina "mais vendidos" estavel como a do ML.
  const urls: string[] = [];
  for (const q of QUERIES_ALL) {
    if (ONLY && !q.includes(ONLY)) continue;
    for (let p = 1; p <= MAX_PAGES; p++) {
      // page= e o parametro legado de paginacao da busca; se a Shopee
      // ignorar, os itens repetem e o dedup `seen` absorve.
      urls.push(
        `https://shopee.com.br/search?keyword=${encodeURIComponent(q)}${p > 1 ? `&page=${p}` : ""}`,
      );
    }
  }
  console.log(`${urls.length} pagina(s).\n`);

  const existing = new Set(
    (
      await prisma.product.findMany({
        where: { externalId: { startsWith: "shopee:" } },
        select: { externalId: true },
      })
    ).map((p) => p.externalId!),
  );

  // Poda: remove shopee: ativos em categorias excluidas.
  const allShopee = await prisma.product.findMany({
    where: { active: true, externalId: { startsWith: "shopee:" } },
    select: { id: true, title: true },
  });
  const excludedIds = allShopee
    .filter((p) => isExcluded(p.title))
    .map((p) => p.id);
  if (excludedIds.length) {
    await purgeProductsByIds(excludedIds);
    console.log(
      `  ${excludedIds.length} shopee: removidos (categoria excluida)`,
    );
  }

  let total = 0, newCount = 0, updated = 0, skipped = 0, errors = 0;
  const seen = new Set<string>();
  const pendingNew: Found[] = [];
  const MAX_BUFFER = 400;

  for (const url of urls) {
    console.log(`→ ${url.slice(0, 110)}`);
    const { items, blocked } = await scrapePage(page, url);
    blockedStreak = blocked ? blockedStreak + 1 : 0;
    if (blockedStreak >= 3) {
      console.log(
        "\n3 bloqueios seguidos — sessao provavelmente expirou ou a\n" +
          "Shopee endureceu o anti-bot.\n" +
          "Rode: npx tsx scripts/shopee-login.ts",
      );
      break;
    }
    if (items.length === 0) {
      console.log("  0 cards");
    } else {
      console.log(`  ${items.length} cards`);
    }
    for (const it of items) {
      if (seen.has(it.itemKey)) {
        skipped++;
        continue;
      }
      seen.add(it.itemKey);
      total++;
      const ext = `shopee:${it.itemKey}`;
      const isNew = !existing.has(ext);
      if (isExcluded(it.title)) {
        skipped++;
        continue;
      }
      if (!it.price || !it.imageUrl || !it.title) {
        skipped++;
        continue;
      }
      if (DRY) {
        console.log(
          `   [dry] ${it.itemKey} | ${it.title.slice(0, 55)} | R$ ${it.price}` +
            `${it.sold ? ` | ${it.sold} vendidos` : ""}`,
        );
        continue;
      }
      if (isNew) {
        if (pendingNew.length < MAX_BUFFER) pendingNew.push(it);
        else skipped++;
        continue;
      }
      try {
        // affiliateUrl fica VAZIO de proposito: sem API de afiliado
        // aprovada nao ha link comissionado — /ir/ usa product.url
        // (pagina organica Shopee). Quando a API liberar, preencher
        // affiliateUrl em lote via generate_short_link.
        const res = await upsertByExternalId({
          externalId: ext,
          title: it.title,
          imageUrl: it.imageUrl,
          price: it.price,
          oldPrice: it.oldPrice ?? undefined,
          merchant: "Shopee",
          url: it.url,
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
      } catch (e) {
        console.log(
          `   erro ${it.itemKey}: ${e instanceof Error ? e.message.slice(0, 80) : e}`,
        );
        errors++;
      }
      await sleep(120);
    }
    await sleep(DELAY);
  }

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
          externalId: `shopee:${it.itemKey}`,
          title: it.title,
          imageUrl: it.imageUrl!,
          price: it.price!,
          oldPrice: it.oldPrice ?? undefined,
          merchant: "Shopee",
          url: it.url,
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
      } catch (e) {
        console.log(
          `   erro ${it.itemKey}: ${e instanceof Error ? e.message.slice(0, 80) : e}`,
        );
        errors++;
      }
      await sleep(120);
    }
  }

  await ctx.close();
  const ativos = await prisma.product.count({
    where: { active: true, externalId: { startsWith: "shopee:" } },
  });
  console.log(
    `\nPronto: ${total} unicos | ${newCount} novos + ${updated} atualizados | ${skipped} pulados | ${errors} erros.\n` +
      `Shopee ativos no site: ${ativos}`,
  );
  if (!DRY)
    await reportScrape("shopee", true, {
      total, novos: newCount, atualizados: updated, pulados: skipped,
      erros: errors, ativos,
    });
}

run()
  .catch(async (e) => {
    console.error(e);
    await reportScrape("shopee", false, { erro: String(e).slice(0, 200) });
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
