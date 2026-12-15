// Arte de story (1080x1920) para cupom de loja + envio por email.
// Uso:
//   npx tsx --env-file=.env scripts/coupon-story.ts \
//     --code CHINAVALIDO --off "25% OFF" --store "China in Box" \
//     --img "https://.../logo.png" --until "31/12" --email voc@x.com
// Sem --email so gera o PNG em ./story-out/ (modo teste).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const W = 1080;
const H = 1920;

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
}
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const code = arg("code");
const off = arg("off") || "OFF";
const store = arg("store") || "";
const imgUrl = arg("img");
const until = arg("until");
const email = arg("email");
if (!code) {
  console.error("uso: --code OBRIGATORIO (+ --off --store --img --until --email)");
  process.exit(1);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#27272a"/>
      <stop offset="0.55" stop-color="#18181b"/>
      <stop offset="1" stop-color="#09090b"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.28" r="0.55">
      <stop offset="0" stop-color="#f59e0b" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <text x="${W / 2}" y="120" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="44" font-weight="800" letter-spacing="14" fill="#a1a1aa">OFERTAÇO RADAR</text>
  ${store ? `<text x="${W / 2}" y="205" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="34" font-weight="600" fill="#d4d4d8">em ${esc(store)}</text>` : ""}
  ${until ? `<text x="${W / 2}" y="1760" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="30" font-weight="600" fill="#71717a">Válido até ${esc(until)}</text>` : ""}
  <text x="${W / 2}" y="1860" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
        font-size="28" font-weight="700" letter-spacing="4" fill="#52525b">ofertacoradar.com.br</text>
</svg>`;

async function main() {
  let img: Buffer | null = null;
  if (imgUrl) {
    try {
      const r = await fetch(imgUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      if (r.ok) img = Buffer.from(await r.arrayBuffer());
    } catch {}
  }

  // camada base: fundo + textos fixos
  const base = await sharp(Buffer.from(svg)).png().toBuffer();

  // logo da loja ~ y 560-880
  const logo = img
    ? await sharp(img)
        .resize({ width: 420, height: 420, fit: "inside", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
    : null;
  const logoMeta = logo ? await sharp(logo).metadata() : null;
  const logoY = 560;

  // "25% OFF" gigante
  const offSize = off.length > 8 ? 120 : 170;
  const offSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="240">
    <text x="${W / 2}" y="170" text-anchor="middle" font-family="Arial, Helvetica, sans-serif"
          font-size="${offSize}" font-weight="900" fill="#fbbf24">${esc(off)}</text>
  </svg>`;
  const offPng = await sharp(Buffer.from(offSvg)).png().toBuffer();

  // caixa do cupom (codigo)
  const codeW = Math.max(640, code.length * 46 + 120);
  const x0 = (W - codeW) / 2;
  const boxSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="260">
    <rect x="${x0}" y="20" width="${codeW}" height="180" rx="24" fill="none"
          stroke="#fbbf24" stroke-width="6" stroke-dasharray="18 14"/>
    <text x="${W / 2}" y="135" text-anchor="middle" font-family="Courier New, monospace"
          font-size="76" font-weight="bold" fill="#fef3c7" letter-spacing="6">${esc(code)}</text>
  </svg>`;
  const boxPng = await sharp(Buffer.from(boxSvg)).png().toBuffer();

  // monta: base -> logo (y~560) -> off (y~960) -> box (y~1230)
  const layers = [
    { input: base },
    ...(logo && logoMeta
      ? [{
          input: logo,
          left: Math.round((W - (logoMeta.width ?? 0)) / 2),
          top: logoY,
        }]
      : []),
    { input: offPng, left: 0, top: 960 },
    { input: boxPng, left: 0, top: 1230 },
  ];
  const out = await sharp({
    create: { width: W, height: H, channels: 4, background: "#09090b" },
  })
    .composite(layers)
    .png()
    .toBuffer();

  mkdirSync("story-out", { recursive: true });
  const file = join("story-out", `${code.toLowerCase()}-story.png`);
  writeFileSync(file, out);
  console.log(`PNG: ${file} (${out.length} bytes)`);

  if (!email) {
    console.log("sem --email — so gerei o arquivo");
    return;
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.error("RESEND_API_KEY nao configurada");
    process.exit(1);
  }
  const from =
    process.env.RESEND_FROM ?? "Ofertaço Radar <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: `Story pronta — cupom ${code} (${store || "oferta"})`,
      html: `<div style="font-family:Arial,sans-serif;max-width:520px">
        <h2 style="margin:0 0 8px">Arte de story pronta 🎉</h2>
        <p style="color:#444;font-size:14px;line-height:1.5">
          Segue em anexo a arte 1080×1920 do cupom <b>${esc(code)}</b>
          ${store ? ` da <b>${esc(store)}</b>` : ""}${off ? ` — <b>${esc(off)}</b>` : ""}.
          É só postar nos stories e usar o sticker de link apontando pra
          ofertacoradar.com.br.</p>
        <p style="color:#888;font-size:12px">Gerado automaticamente pelo Ofertaço Radar.</p>
      </div>`,
      attachments: [
        {
          filename: `${code.toLowerCase()}-story.png`,
          content: out.toString("base64"),
        },
      ],
    }),
  });
  if (!r.ok) {
    console.error("Resend:", r.status, await r.text());
    process.exit(1);
  }
  console.log(`Email enviado para ${email}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
