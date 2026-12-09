// Scrape de catalogo Amazon Brasil a partir de paginas publicas
// (best-sellers, deals, categorias). Roda LOCALMENTE — a Amazon
// bloqueia IP de datacenter (GitHub Actions), entao NAO funciona la.
//
// Uso:  npx tsx --env-file=.env scripts/amz-scrape.ts [opcoes]
//   --pages N     limite de paginas (default: todas da lista)
//   --delay MS    pausa entre requests (default: 4000)
//   --only TRECHO filtra URLs que contenham o trecho (ex: deals)
//   --dry         so lista o que encontrou, nao grava no banco
//   --max-new N   maximo de produtos NOVOS gravados nesta execucao
//                 (existentes so atualizam). Ao atingir, para de buscar
//                 paginas — menos requests = menos risco de bloqueio.
//
// Se a Amazon mudar o HTML, o parser avisa "0 produtos numa pagina
// que deveria ter" — ajuste os regex de extract() abaixo.
import { prisma } from "../src/lib/db";
import { reportScrape } from "../src/lib/scrape-state";
import { amzUrl, amzAffiliateUrl } from "../src/lib/amazon";
import { upsertByExternalId } from "../src/lib/upsert";
import { capScrapeSources } from "../src/lib/product-purge";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { sleep } from "../src/lib/sleep";

const AMZ_STATE = join(homedir(), ".config/ofertacoradar/amz-state.json");
const AMZ_LIBS = join(
  homedir(),
  ".local/share/ofertacoradar-chromelibs/x86_64-linux-gnu",
);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Paginas fonte: deals e nichos quentes primeiro — com --max-new a cota
// enche pelas primeiras URLs, entao o que tem mais desconto/nicho vem antes.
// Buscas /s?k= usam o mesmo data-asin dos cards.
const SOURCES = [
  "https://www.amazon.com.br/deals",
  "https://www.amazon.com.br/gp/bestsellers",
  "https://www.amazon.com.br/gp/bestsellers/electronics",
  "https://www.amazon.com.br/gp/bestsellers/kitchen",
  "https://www.amazon.com.br/gp/bestsellers/beauty",
  "https://www.amazon.com.br/gp/bestsellers/baby",
  "https://www.amazon.com.br/s?k=celular",
  "https://www.amazon.com.br/s?k=iphone",
  "https://www.amazon.com.br/s?k=playstation",
  "https://www.amazon.com.br/s?k=smart+tv",
  "https://www.amazon.com.br/s?k=notebook",
  "https://www.amazon.com.br/s?k=air+fryer",
  "https://www.amazon.com.br/s?k=fone+bluetooth",
  "https://www.amazon.com.br/s?k=smartwatch",
  "https://www.amazon.com.br/s?k=tenis",
  "https://www.amazon.com.br/s?k=perfume",
  "https://www.amazon.com.br/s?k=creatina",
  "https://www.amazon.com.br/s?k=jogo+de+panelas",
  "https://www.amazon.com.br/s?k=panela+de+pressao",
  "https://www.amazon.com.br/s?k=echo+dot",
];


const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
// --queries "a,b,c" substitui SOURCES por buscas /s?k= das
// palavras-chave (rodada direcionada pedida no admin). Vai FUNDO:
// 5 paginas por termo — o admin espera o catalogo todo, nao so
// os 2 primeiros resultados.
const CUSTOM_QUERIES = (arg("queries") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SOURCES_ALL = CUSTOM_QUERIES.length
  ? CUSTOM_QUERIES.flatMap((q) =>
      Array.from({ length: 5 }, (_, i) =>
        `https://www.amazon.com.br/s?k=${encodeURIComponent(q)}${i ? `&page=${i + 1}` : ""}`,
      ),
    )
  : SOURCES;
const MAX_PAGES = Number(arg("pages") ?? SOURCES_ALL.length);
const DELAY = Number(arg("delay") ?? 5000);
const ONLY = arg("only")?.toLowerCase();
const DRY = process.argv.includes("--dry");
const MAX_NEW = Number(arg("max-new") ?? Infinity);

type Found = {
  asin: string;
  title: string;
  price: number | null;
  oldPrice: number | null;
  imageUrl: string | null;
  imageUrls: string[];
};

const brl = (s: string) =>
  Number(s.replace(/[^\d,]/g, "").replace(/\./g, "").replace(",", ".")) || null;

// Quebra o HTML em blocos por data-asin e extrai os campos de cada card.
// ASIN Amazon BR: B0 + 8 chars (ex: B0CX8MT2M2)
function extract(html: string): Found[] {
  const out: Found[] = [];
  const re = /data-asin="(B0[A-Z0-9]{8})"/g;
  let m: RegExpExecArray | null;
  // data-asin repete dentro do mesmo card — agrupa ocorrencias
  // consecutivas do MESMO asin; o bloco vai ate o proximo asin diferente
  const marks: { asin: string; at: number }[] = [];
  while ((m = re.exec(html))) {
    if (marks[marks.length - 1]?.asin !== m[1]) {
      marks.push({ asin: m[1], at: m.index });
    }
  }

  const decode = (s: string) =>
    s
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();

  for (let i = 0; i < marks.length; i++) {
    const chunk = html.slice(marks[i].at, marks[i + 1]?.at ?? marks[i].at + 60000);
    if (chunk.length < 1500) continue; // bloco cortado/rabo de pagina

    // Titulo: best-sellers usa p13n-sc-truncate; outras paginas usam
    // a-size-base-plus, headings ou o alt da imagem do produto
    let title =
      chunk.match(/p13n-sc-truncate[^>]*>([^<]{10,300})</)?.[1] ??
      chunk.match(/a-size-base-plus[^>]*>([^<]{10,300})</)?.[1] ??
      chunk.match(/<h[23][^>]*>[\s\S]{0,500}?>([^<]{10,300})</)?.[1] ??
      chunk.match(/alt="([^"]{15,300})"/)?.[1] ??
      "";
    title = decode(title).replace(/\s*\|\s*$/, "");
    if (!title || /^(patrocinado|ver mais|oferta|pular)/i.test(title)) continue;

    // Preco atual: primeiro "R$ 1.234,56" visivel no bloco do card.
    // Instalments tipo "12x de R$ X" vem DEPOIS do preco cheio, entao
    // o primeiro match e o preco do produto.
    const priceM = chunk.match(/R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/);
    const price = priceM ? brl(priceM[1]) : null;

    // Preco antigo so com marcador explicito de "de/riscar" —
    // best-sellers nao mostra, paginas de deal sim
    let oldPrice: number | null = null;
    const oldM =
      chunk.match(/a-text-price[\s\S]{0,200}?R\$\s*([\d.,]+)/) ??
      chunk.match(/list-price[\s\S]{0,200}?R\$\s*([\d.,]+)/) ??
      chunk.match(/De:<\/span>[\s\S]{0,120}?R\$\s*([\d.,]+)/);
    if (oldM) {
      const v = brl(oldM[1]);
      if (v && price && v > price) oldPrice = v;
    }

    // Imagem: ssl-images (best-sellers) ou media-amazon (busca/deals).
    // A Amazon tambem serve URLs embrulhadas no DOM renderizado:
    //   m.media-amazon.com/images/W/BW_.../images/I/<id>._AC_UL320_.jpg
    // — o /images/I/ NAO fica colado no dominio. Sem aceitar esse
    // formato, o unico match que sobrava era um placeholder generico
    // (111mHoVK0kL) compartilhado por varios produtos -> foto errada.
    // Coleta TODAS as candidatas (dedup por id de imagem) pra resolver
    // colisao depois: mesma imagem em produtos diferentes = suspeita.
    const imgCandidates: string[] = [];
    const seenImgId = new Set<string>();
    for (const x of chunk.matchAll(
      /https:\/\/(?:images-na\.ssl-images-amazon\.com|m\.media-amazon\.com)\/(?:images\/W\/[^"'\s]*?\/)?images\/I\/[^"'\s]+/g,
    )) {
      const raw = x[0].replace(/&amp;/g, "&");
      // ignora assets que nao sao foto de produto (sprite, badge etc.)
      if (
        !/\.(jpe?g|png|webp|avif)([?#&]|$)/i.test(raw) &&
        !/\._(AC|SS)\d*_|_FM(webp|png)_/.test(raw)
      ) {
        continue;
      }
      const id = raw.match(/\/images\/I\/([A-Za-z0-9_-]+)/)?.[1] ?? raw;
      if (seenImgId.has(id)) continue;
      seenImgId.add(id);
      imgCandidates.push(
        // sobe p/ 640px mantendo sufixos (_FMwebp_QL65_ etc.):
        // _AC_UL320_FMwebp_QL65_.jpg -> _AC_UL640_FMwebp_QL65_.jpg
        raw.replace(/_AC_(?:UL|SX|SY|SL)\d+_/, "_AC_UL640_"),
      );
    }
    const imageUrl = imgCandidates[0] ?? null;

    // Regra: produto precisa de titulo + imagem + preco pra entrar
    if (title && imageUrl && price) {
      out.push({ asin: marks[i].asin, title, price, oldPrice, imageUrl, imageUrls: imgCandidates });
    }
  }

  // Colisao de imagem: se a 1a candidata de produtos diferentes e a
  // mesma, provavelmente e placeholder/widget — cada um tenta a
  // proxima candidata que seja unica na pagina. Sem alternativa unica
  // mantem a original (variacoes legitimas compartilham foto da familia).
  const imgKey = (u: string) =>
    u.match(/\/images\/I\/([A-Za-z0-9_-]+)/)?.[1] ?? u;
  const useCount = new Map<string, number>();
  for (const p of out) {
    const k = imgKey(p.imageUrls[0] ?? p.imageUrl ?? "");
    useCount.set(k, (useCount.get(k) ?? 0) + 1);
  }
  for (const p of out) {
    const firstKey = imgKey(p.imageUrls[0] ?? "");
    if ((useCount.get(firstKey) ?? 0) <= 1) continue;
    const alt = p.imageUrls
      .slice(1)
      .find((u) => (useCount.get(imgKey(u)) ?? 0) <= 1);
    if (alt) {
      console.log(
        `  ⚠️  ${p.asin}: imagem compartilhada — usando candidata alternativa`,
      );
      p.imageUrl = alt;
    }
  }
  return out;
}

async function fetchPage(
  url: string,
): Promise<{ html: string | null; blocked?: boolean }> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "pt-BR,pt;q=0.9",
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8",
    },
    redirect: "follow",
  });
  if (!res.ok) {
    console.log(`  HTTP ${res.status} em ${url}`);
    return { html: null };
  }
  const html = await res.text();
  // Pagina de captcha/bloqueio da Amazon e minuscula (~4KB) vs ~700KB
  // de uma pagina de catalogo normal.
  if (html.length < 50_000) {
    console.log(
      "  🚫 Amazon devolveu pagina de bloqueio/captcha — IP temporariamente\n" +
        "     limitado. Aguarde alguns minutos antes de rodar de novo.",
    );
    return { html: null, blocked: true };
  }
  return { html };
}

// Fallback via Chromium logado (sessao SiteStripe): quando o fetch puro
// toma 503/bloqueio, o browser real passa — fingerprint TLS diferente.
let pwPage: import("playwright").Page | null = null;
let pwBrowser: import("playwright").Browser | null = null;

async function fetchViaBrowser(url: string): Promise<string | null> {
  try {
    if (!pwBrowser) {
      process.env.LD_LIBRARY_PATH = `${AMZ_LIBS}:${process.env.LD_LIBRARY_PATH ?? ""}`;
      const { chromium } = await import("playwright");
      pwBrowser = await chromium.launch({ headless: true });
      const ctx = await pwBrowser.newContext({
        storageState: existsSync(AMZ_STATE) ? AMZ_STATE : undefined,
        locale: "pt-BR",
      });
      pwPage = await ctx.newPage();
    }
    const res = await pwPage!.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    if (!res || res.status() >= 400) {
      console.log(`  browser HTTP ${res?.status()} em ${url}`);
      return null;
    }
    await pwPage!.waitForTimeout(3000);
    const html = await pwPage!.content();
    return html.length > 50_000 ? html : null;
  } catch (e) {
    console.log(`  browser falhou: ${e instanceof Error ? e.message.slice(0, 80) : e}`);
    return null;
  }
}

// statement_timeout do Postgres e transitorio quando o sync
// compete — mesmo padrao do withRetry do daily-kit.
async function withRetry<T>(
  fn: () => Promise<T>,
  tries = 4,
  waitMs = 10_000,
): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      console.log(
        `Query falhou (tentativa ${i + 1}/${tries}):`,
        String(e).slice(0, 140),
      );
      if (i < tries - 1) {
        await new Promise((r) => setTimeout(r, waitMs * (i + 1)));
      }
    }
  }
  throw last;
}

async function main() {
  const urls = SOURCES_ALL.filter((u) => !ONLY || u.includes(ONLY)).slice(0, MAX_PAGES);
  console.log(`${urls.length} pagina(s) para raspar.\n`);

  const seen = new Set<string>();
  // ASINs ja cadastrados: externalId -> oldPrice. A listagem nao mostra
  // "De: R$ X", entao o oldPrice gravado pelo verify e preservado no update
  // (senao cada scrape apagaria o desconto).
  const existing = new Map(
    (
      await withRetry(() =>
        prisma.product.findMany({
          where: { externalId: { startsWith: "amz:" } },
          select: { externalId: true, oldPrice: true },
        }),
      )
    ).map((p) => [p.externalId!, p.oldPrice] as const),
  );
  // blocklist do verify: {asin: expiresAt} — 0 = permanente (inelegivel),
  // futuro = temporario (sem desconto; expira e pode voltar com oferta)
  const blockedFile = join(
    homedir(),
    ".config/ofertacoradar/amz-blocked.json",
  );
  const blockedMap: Record<string, number> = existsSync(blockedFile)
    ? JSON.parse(readFileSync(blockedFile, "utf8"))
    : {};
  const isBlocked = (ext: string) => {
    const t = blockedMap[ext];
    return t === 0 || (t != null && t > Date.now());
  };
  let total = 0, inserted = 0, updated = 0, skipped = 0, errors = 0, newCount = 0;
  // Candidatos NOVOS vao p/ buffer — no fim ordenamos por desconto e
  // gravamos so os mais atraentes ate a cota (antes a cota enchia
  // com os primeiros da pagina). Itens sem oldPrice ficam com
  // desconto 0 e o sort estavel preserva a ordem das fontes
  // (deals/bestsellers primeiro).
  const pendingNew: Found[] = [];
  const MAX_BUFFER = 500;

  for (const url of urls) {
    console.log(`→ ${url}`);
    const fetched = await fetchPage(url);
    let { html } = fetched;
    const { blocked } = fetched;
    if (!html) {
      // fetch bloqueado/503 -> tenta via Chromium logado
      console.log("  tentando via browser logado...");
      html = await fetchViaBrowser(url);
      if (!html) {
        errors++;
        if (blocked) break; // IP bloqueado — proximas paginas vao falhar igual
        await sleep(DELAY);
        continue;
      }
    }
    let items = extract(html);
    // Paginas JS-rendered (ex: /deals -> /blackfriday) vem como shell
    // de ~1.2MB sem nenhum data-asin no HTML estatico — o fetch puro
    // nao ve os cards. Se extraiu 0, renderiza via Chromium logado.
    if (items.length === 0 && html.length > 50_000) {
      console.log("  0 no HTML estatico — tentando render via browser...");
      const rendered = await fetchViaBrowser(url);
      if (rendered) {
        const renderedItems = extract(rendered);
        if (renderedItems.length > 0) {
          console.log(`  browser renderizou ${renderedItems.length} produtos`);
          items = renderedItems;
        }
      }
    }
    // Detector de mudanca de layout: pagina valida sem nenhum ASIN
    if (items.length === 0) {
      console.log(
        "  ⚠️  0 produtos extraidos — a Amazon pode ter mudado o layout.\n" +
          "     Se persistir, me avise que eu ajusto o parser (extract()).",
      );
    } else {
      console.log(`  ${items.length} produtos encontrados`);
    }

    for (const p of items) {
      if (seen.has(p.asin)) {
        skipped++;
        continue;
      }
      seen.add(p.asin);
      total++;
      if (isBlocked(`amz:${p.asin}`)) {
        skipped++;
        continue; // rejeitado pelo verify (inelegivel ou sem desconto)
      }
      const isNew = !existing.has(`amz:${p.asin}`);
      const prevOld = existing.get(`amz:${p.asin}`);
      // Sem imagem nao cadastra: produto sem foto nao aparece no site
      if (!p.imageUrl || !p.price) {
        skipped++;
        continue;
      }
      if (DRY) {
        console.log(`   [dry] ${p.asin} | ${p.title.slice(0, 60)} | R$ ${p.price}`);
        continue;
      }
      if (isNew) {
        // buffer — gravacao adiada p/ o fim, ordenada por desconto
        if (pendingNew.length < MAX_BUFFER) pendingNew.push(p);
        else skipped++;
        continue;
      }
      try {
        // upsertByExternalId (mesmo caminho das outras fontes):
        // dedup cross-source por titulo, validacao de URL/preco e
        // retorno real created/updated/skipped — antes o
        // addAmazonProduct contava "gravado" ate quando a dedup
        // cross-source impedia a criacao de verdade.
        const res = await upsertByExternalId({
          externalId: `amz:${p.asin}`,
          title: p.title,
          imageUrl: p.imageUrl ?? undefined,
          price: p.price,
          // listagem nao tem "De: R$" — preserva o oldPrice que o verify gravou
          oldPrice: p.oldPrice ?? prevOld ?? undefined,
          merchant: "Amazon",
          url: amzUrl(p.asin),
          affiliateUrl: amzAffiliateUrl(amzUrl(p.asin)),
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
        if (res !== "skipped") inserted++;
      } catch (e) {
        console.log(`   erro ${p.asin}: ${e instanceof Error ? e.message : e}`);
      }
      await sleep(150); // respiro entre inserts
    }
    await sleep(DELAY);
  }

  // Flush dos candidatos novos: maior desconto primeiro (estavel —
  // empate mantem a ordem das fontes). A cota corta so os piores.
  if (!DRY && pendingNew.length) {
    const disc = (p: Found) =>
      p.oldPrice && p.price ? (1 - p.price / p.oldPrice) * 100 : 0;
    pendingNew.sort((a, b) => disc(b) - disc(a));
    console.log(
      `\n${pendingNew.length} candidatos novos — gravando os ${MAX_NEW === Infinity ? "melhores" : `top ${MAX_NEW}`} por desconto...`,
    );
    for (const p of pendingNew) {
      if (newCount >= MAX_NEW) break;
      try {
        const res = await upsertByExternalId({
          externalId: `amz:${p.asin}`,
          title: p.title,
          imageUrl: p.imageUrl ?? undefined,
          price: p.price!,
          oldPrice: p.oldPrice ?? undefined,
          merchant: "Amazon",
          url: amzUrl(p.asin),
          affiliateUrl: amzAffiliateUrl(amzUrl(p.asin)),
        });
        if (res === "created") newCount++;
        else if (res === "updated") updated++;
        else skipped++;
        if (res !== "skipped") inserted++;
      } catch (e) {
        console.log(`   erro ${p.asin}: ${e instanceof Error ? e.message : e}`);
      }
      await sleep(150);
    }
  }

  await pwBrowser?.close().catch(() => {});

  const ativos = await prisma.product.count({
    where: { active: true, externalId: { startsWith: "amz:" } },
  });
  console.log(
    `\nPronto: ${total} unicos | ${inserted} gravados (${newCount} novos, ${updated} atualizados) | ${skipped} pulados | ${errors} paginas com erro.\n` +
      `Amazon ativos no site: ${ativos}`,
  );
  if (!DRY) {
    for (const line of await capScrapeSources()) console.log(`cap: ${line}`);
    await reportScrape("amz", true, {
      total, gravados: inserted, novos: newCount, atualizados: updated,
      pulados: skipped, erros: errors, ativos,
    });
  }
}

main()
  .catch(async (e) => {
    console.error(e);
    await reportScrape("amz", false, { erro: String(e).slice(0, 200) });
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
