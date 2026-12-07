// Probe: testa quais URLs da Shopee abrem sem verify/captcha.
// Uso: npx tsx scripts/shopee-probe.ts   (ou via docker compose run)
import { chromium } from "playwright";
import { homedir } from "os";
import { join } from "path";

const PROFILE = join(homedir(), ".config/ofertacoradar/shopee-profile");
process.env.LD_LIBRARY_PATH = `${join(
  homedir(),
  ".local/share/ofertacoradar-chromelibs/x86_64-linux-gnu",
)}:${process.env.LD_LIBRARY_PATH ?? ""}`;

const URLS = [
  "https://shopee.com.br/search?keyword=airfryer",
  "https://shopee.com.br/search?keyword=airfryer&sortBy=sales",
  "https://shopee.com.br/search?keyword=airfryer&order=desc&page=1",
  "https://shopee.com.br/daily_discover",
  "https://shopee.com.br/m/airfryer",
  "https://shopee.com.br/c/100637",
];

async function main() {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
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
  await page.goto("https://shopee.com.br/", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(700);
  }
  console.log("warmup:", page.url());

  for (const url of URLS) {
    try {
      const res = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      await page.waitForTimeout(4000);
      const blocked = /verify|captcha|punish/i.test(page.url());
      // conta anchors de produto como prova de cards
      const n = await page.evaluate(
        `document.querySelectorAll('a[href*="-i."], a[href*="/product/"]').length`,
      );
      console.log(
        `${blocked ? "BLOQ" : "OK "} http=${res?.status()} cards=${n} -> ${page.url().slice(0, 100)}`,
      );
    } catch (e) {
      console.log(`ERR ${url.slice(0, 60)}: ${e instanceof Error ? e.message.slice(0, 80) : e}`);
    }
    await page.waitForTimeout(4000);
  }
  await ctx.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
