// Demo video do fluxo TikTok p/ auditoria do Content Posting API.
// Grava (Playwright video) o fluxo completo no site:
//   login admin -> OAuth TikTok -> /admin/tt -> sortear oferta ->
//   privacidade + consent -> publicar -> PUBLISH_COMPLETE
// O usuario so intervem no login do TikTok (QR ou senha) na janela.
//
// Uso: ADMIN_PW=... node scripts/demo-tt-video.mjs
// Saida: video em ./demo-out/*.webm

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = "https://ofertacoradar.com.br";
const ADMIN_PW = process.env.ADMIN_PW ?? "";
const OUT = "demo-out";
mkdirSync(OUT, { recursive: true });

if (!ADMIN_PW) {
  console.error("ADMIN_PW nao definido");
  process.exit(1);
}

const browser = await chromium.launch({ headless: false });
const ctx = await browser.newContext({
  viewport: { width: 540, height: 960 },
  deviceScaleFactor: 2,
  recordVideo: { dir: OUT, size: { width: 540, height: 960 } },
  locale: "pt-BR",
});
const page = await ctx.newPage();
page.setDefaultTimeout(60000);

const shot = async (name) => {
  await page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {});
};

try {
  // 1. Login admin via API (cookie de sessao same-origin)
  await page.goto(`${BASE}/login`);
  await page.evaluate(async (pw) => {
    await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pw }),
    });
  }, ADMIN_PW);
  await page.waitForTimeout(1000);

  // 2. OAuth TikTok — redireciona p/ tiktok.com; usuario loga/autoriza
  console.log(">>> FACA LOGIN + AUTORIZE NO TIKTOK NA JANELA (QR ou senha) <<<");
  await shot("01-pre-oauth");
  await page.goto(`${BASE}/api/tt-auth/start`);
  // Espera voltar pro nosso dominio (callback -> /admin?tt=ok)
  await page.waitForURL(/ofertacoradar\.com\.br/, { timeout: 300000 });
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(2500);
  await shot("02-pos-oauth");

  // 3. Pagina de post
  await page.goto(`${BASE}/admin/tt`);
  await page.waitForSelector("text=conectado", { timeout: 45000 });
  await page.waitForTimeout(3000);
  await shot("03-conta-conectada");

  // 4. Sortear oferta
  await page.click("text=Sortear oferta");
  await page.waitForSelector('img[alt="preview"]', { timeout: 45000 });
  await page.waitForTimeout(4000);
  await shot("04-oferta-preview");

  // 5. Privacidade — "Só eu" (SELF_ONLY, honesto p/ app nao auditado)
  await page.selectOption("select", "SELF_ONLY");
  await page.waitForTimeout(1200);
  await shot("05-privacidade");

  // 6. Interacoes — marca "Permitir comentários" (1o checkbox)
  const boxes = page.locator('input[type="checkbox"]');
  const n = await boxes.count();
  // ordem no DOM: comment, duet, stitch, commercial, consent(ultimo)
  if (n >= 4) {
    await boxes.nth(0).check().catch(() => {}); // comentarios
    await page.waitForTimeout(600);
  }
  await shot("06-interacoes");

  // 7. Consentimento (ultimo checkbox da pagina)
  await boxes.nth(n - 1).check();
  await page.waitForTimeout(1200);
  await shot("07-consent");

  // 8. Publicar
  await page.click('button:has-text("Publicar no TikTok")');
  console.log(">>> PUBLICANDO — aguardando PUBLISH_COMPLETE (ate ~3min) <<<");
  await page.waitForSelector("text=PUBLISH_COMPLETE", { timeout: 240000 });
  await page.waitForSelector("text=Publicado", { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(5000);
  await shot("08-publicado");

  console.log(">>> FIM — video salvo em", OUT);
} catch (e) {
  console.error("ERRO:", String(e).slice(0, 400));
  await shot("99-erro");
  await page.waitForTimeout(8000);
} finally {
  await ctx.close(); // finaliza o .webm
  await browser.close();
}
