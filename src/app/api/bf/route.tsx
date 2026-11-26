import { ImageResponse } from "next/og";
import sharp from "sharp";
import { prisma } from "@/lib/db";
import { formatPrice } from "@/lib/format";
import { siteUrl, SITE_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";

// Imagem de feed Black Friday (1080x1350, 4:5) — peca de marketing/
// patrocinio. Puxa o produto com MAIOR desconto real do banco na
// hora do request: a peca nunca sai defasada e cada regeneracao
// mostra uma oferta diferente. Uso: ofertacoradar.com.br/api/bf
// (?product=<id> fixa um produto; ?title=custom texto opcional)

const W = 1080;

let fontPromise: Promise<
  { name: string; data: ArrayBuffer; weight: 400 | 700 | 800 | 900; style: "normal" }[]
> | null = null;

function getFont() {
  fontPromise ??= (async () => {
    const css = await fetch(
      "https://fonts.googleapis.com/css2?family=Inter:wght@700;800;900&display=swap",
      { headers: { "User-Agent": "Mozilla/5.0" } },
    ).then((r) => r.text());
    const urls = [...css.matchAll(/src: url\((https:[^)]+\.ttf)\)/g)].map(
      (m) => m[1],
    );
    const data = await Promise.all(urls.map((u) => fetch(u).then((r) => r.arrayBuffer())));
    // Inter variable font: um arquivo cobre todos os pesos; declaramos 800
    return [{ name: "Inter", data: data[0], weight: 800, style: "normal" as const }];
  })();
  return fontPromise;
}

const imgCache = new Map<string, { uri: string; exp: number }>();

const BF_SELECT = {
  id: true, title: true, imageUrl: true, price: true,
  oldPrice: true, discountPct: true, currency: true, merchant: true,
} as const;

async function imageToDataUri(url: string): Promise<string | null> {
  const hit = imgCache.get(url);
  if (hit && hit.exp > Date.now()) return hit.uri;
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
      },
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 15_000_000) return null;
    const ct = (r.headers.get("content-type") ?? "").split(";")[0].trim();
    if (ct === "image/png" || ct === "image/jpeg" || ct === "image/jpg") {
      const uri = `data:${ct === "image/jpg" ? "image/jpeg" : ct};base64,${buf.toString("base64")}`;
      imgCache.set(url, { uri, exp: Date.now() + 6 * 3600_000 });
      return uri;
    }
    const png = await sharp(buf, { failOn: "none" })
      .rotate()
      .resize(800, 800, { fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 6 })
      .toBuffer();
    const uri = `data:image/png;base64,${png.toString("base64")}`;
    imgCache.set(url, { uri, exp: Date.now() + 6 * 3600_000 });
    return uri;
  } catch {
    return null;
  }
}

function wrapTitle(title: string, maxChars = 60): string[] {
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxChars) {
      if (cur) lines.push(cur);
      cur = w;
    } else {
      cur = (cur + " " + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 2);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const fixedId = url.searchParams.get("product");
  const headline = url.searchParams.get("title");
  const sizeParam = url.searchParams.get("size");
  const isStory = sizeParam === "story";
  const isSquare = sizeParam === "square";
  const H = isStory ? 1920 : isSquare ? 1080 : 1350;
  const compact = isSquare; // quadrado (1080): layout mais apertado

  // headline aceita \n (ou %0A na URL) pra quebrar em ate 3 linhas;
  // fonte encolhe conforme o tamanho total do texto
  const DEFAULT_HEADLINE =
    "O menor preço do ano\nnão está na loja. Está aqui.";
  const headlineText = headline ?? DEFAULT_HEADLINE;
  const headlineLines = headlineText.split(/\n/).filter(Boolean).slice(0, 3);
  const hLen = headlineLines.join("").length;
  const hSize = isStory
    ? hLen > 90 ? 52 : hLen > 60 ? 62 : 74
    : compact
      ? hLen > 90 ? 34 : hLen > 60 ? 42 : hLen > 35 ? 48 : 54
      : hLen > 90 ? 40 : hLen > 60 ? 48 : hLen > 35 ? 56 : 64;

  const product = fixedId
    ? await prisma.product.findUnique({
        where: { id: Number(fixedId) },
        select: BF_SELECT,
      })
    : await prisma.product.findFirst({
        where: {
          price: { gt: 0 },
          imageUrl: { not: null },
          discountPct: { gte: 30 },
        },
        orderBy: { discountPct: "desc" },
        select: BF_SELECT,
      });

  // ?ids=1,2,3 -> fileira de mini-cards (feed/story comparativo)
  const idList = (url.searchParams.get("ids") ?? "")
    .split(",")
    .map(Number)
    .filter((n) => n > 0)
    .slice(0, 6);
  const multi = idList.length
    ? (
        await Promise.all(
          idList.map((id) =>
            prisma.product.findUnique({ where: { id }, select: BF_SELECT }),
          ),
        )
      ).filter((p): p is NonNullable<typeof p> => !!p)
    : [];
  const multiWithImg = await Promise.all(
    multi.map(async (p) => ({
      ...p,
      img: p.imageUrl ? await imageToDataUri(p.imageUrl) : null,
    })),
  );
  // fileiras de 3 (2 linhas quando ha 4-6 produtos)
  const multiRows: (typeof multiWithImg)[] = [];
  for (let i = 0; i < multiWithImg.length; i += 3) {
    multiRows.push(multiWithImg.slice(i, i + 3));
  }

  const IMG = compact ? 190 : 300;
  const imgUri = product?.imageUrl ? await imageToDataUri(product.imageUrl) : null;
  const fonts = await getFont().catch(() => null);
  const host = new URL(siteUrl()).host;
  const discount = product?.discountPct
    ? Math.round(product.discountPct)
    : null;
  const titleLines = product ? wrapTitle(product.title) : [];

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "linear-gradient(180deg, #000000 0%, #0d0d0d 60%, #111111 100%)",
          fontFamily: "Inter",
          position: "relative",
          overflow: "hidden",
        }}
      >
        {/* brilho amarelo no topo */}
        <div
          style={{
            position: "absolute",
            top: -320,
            left: "50%",
            transform: "translateX(-50%)",
            width: 1400,
            height: 700,
            borderRadius: "50%",
            background: "radial-gradient(ellipse, rgba(255,214,10,0.28) 0%, rgba(255,214,10,0) 65%)",
          }}
        />

        {/* selo BLACK FRIDAY */}
        <div
          style={{
            display: "flex",
            marginTop: isStory ? 96 : compact ? 44 : 72,
            alignSelf: "center",
            flexShrink: 0,
            background: "#FFD60A",
            color: "#000000",
            fontSize: isStory ? 54 : compact ? 36 : 44,
            fontWeight: 900,
            letterSpacing: 6,
            lineHeight: 1.1,
            paddingTop: isStory ? 30 : compact ? 14 : 20,
            paddingBottom: isStory ? 30 : compact ? 14 : 20,
            paddingLeft: isStory ? 60 : compact ? 40 : 52,
            paddingRight: isStory ? 60 : compact ? 40 : 52,
            borderRadius: 16,
            boxShadow: "0 12px 40px rgba(255,214,10,0.35)",
          }}
        >
          BLACK FRIDAY
        </div>

        {/* headline */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            marginTop: isStory ? 80 : compact ? 34 : 56,
            padding: isStory ? "0 90px" : compact ? "0 56px" : "0 80px",
            textAlign: "center",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
            }}
          >
            {headlineLines.map((l, i) => (
              <div
                key={i}
                style={{
                  fontSize: hSize,
                  fontWeight: 900,
                  color: "#ffffff",
                  lineHeight: 1.15,
                  letterSpacing: -1,
                  textAlign: "center",
                }}
              >
                {l}
              </div>
            ))}
          </div>
          <div
            style={{
              marginTop: isStory ? 40 : compact ? 18 : 28,
              fontSize: isStory ? 38 : compact ? 24 : 30,
              fontWeight: 700,
              color: "#FFD60A",
            }}
          >
            {(() => { const md = multiWithImg.length ? Math.max(...multiWithImg.map((p) => p.discountPct ?? 0)) : (discount ?? 0); return md > 0 ? `até ${Math.round(md)}% OFF agora mesmo` : "ofertas todos os dias"; })()}
          </div>
        </div>

        {/* fileira de mini-cards (?ids=) */}
        {multiWithImg.length > 1 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              marginTop: isStory ? 80 : compact ? 36 : 48,
              marginLeft: isStory ? 90 : compact ? 56 : 80,
              marginRight: isStory ? 90 : compact ? 56 : 80,
              justifyContent: "space-between",
              flexShrink: 0,
            }}
          >
            {multiRows.map((row, ri) => (
            <div
              key={ri}
              style={{
                display: "flex",
                justifyContent: "space-between",
                width: "100%",
                flexShrink: 0,
                marginTop: ri > 0 ? (isStory ? 30 : compact ? 22 : 16) : 0,
              }}
            >
            {row.map((p) => {
              const d = p.discountPct ? Math.round(p.discountPct) : null;
              const lines = wrapTitle(p.title ?? "", 30).slice(0, 2);
              const thumb = isStory ? 185 : compact ? 150 : 150;
              return (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    background: "#ffffff",
                    borderRadius: 22,
                    padding: compact ? 14 : isStory ? 16 : 22,
                    width: "31.5%",
                    boxShadow: "0 16px 50px rgba(0,0,0,0.5)",
                  }}
                >
                  {p.img && (
                    <div
                      style={{
                        display: "flex",
                        width: thumb,
                        height: thumb,
                        borderRadius: 14,
                        overflow: "hidden",
                        background: "#f4f4f5",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.img}
                        width={thumb}
                        height={thumb}
                        style={{ objectFit: "contain", width: thumb, height: thumb }}
                      />
                    </div>
                  )}
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      marginTop: compact ? 10 : 14,
                    }}
                  >
                    {lines.map((l, i) => (
                      <div
                        key={i}
                        style={{
                          fontSize: isStory ? 25 : compact ? 18 : 19,
                          fontWeight: 800,
                          color: "#111111",
                          lineHeight: 1.2,
                          textAlign: "center",
                        }}
                      >
                        {l}
                      </div>
                    ))}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "baseline",
                      marginTop: compact ? 8 : 12,
                    }}
                  >
                    {p.oldPrice && p.oldPrice > (p.price ?? 0) && (
                      <div
                        style={{
                          fontSize: isStory ? 17 : compact ? 13 : 15,
                          fontWeight: 700,
                          color: "#9ca3af",
                          textDecoration: "line-through",
                          marginRight: 10,
                        }}
                      >
                        {formatPrice(p.oldPrice, p.currency)}
                      </div>
                    )}
                    <div
                      style={{
                        fontSize: isStory ? 32 : compact ? 23 : 24,
                        fontWeight: 900,
                        color: "#059669",
                      }}
                    >
                      {formatPrice(p.price, p.currency)}
                    </div>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      marginTop: compact ? 8 : 10,
                    }}
                  >
                    {d != null && (
                      <div
                        style={{
                          background: "#FFD60A",
                          color: "#000",
                          fontSize: isStory ? 23 : compact ? 16 : 17,
                          fontWeight: 900,
                          padding: "5px 14px",
                          borderRadius: 10,
                          marginRight: 10,
                        }}
                      >
                        {`-${d}%`}
                      </div>
                    )}
                    <div
                      style={{
                        fontSize: isStory ? 14 : compact ? 11 : 13,
                        fontWeight: 700,
                        color: "#6b7280",
                      }}
                    >
                      {p.merchant}
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
            ))}
          </div>
        )}

        {/* card do produto (produto unico) */}
        {multiWithImg.length <= 1 && product && (
          <div
            style={{
              display: "flex",
              marginTop: isStory ? 90 : compact ? 30 : 56,
              marginLeft: isStory ? 90 : compact ? 56 : 80,
              marginRight: isStory ? 90 : compact ? 56 : 80,
              background: "#ffffff",
              borderRadius: 28,
              padding: compact ? 22 : 36,
              alignItems: "center",
              boxShadow: "0 24px 80px rgba(0,0,0,0.6)",
              flexShrink: 0,
            }}
          >
            {imgUri && (
              <div
                style={{
                  display: "flex",
                  width: IMG,
                  height: IMG,
                  borderRadius: 20,
                  overflow: "hidden",
                  background: "#f4f4f5",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imgUri}
                  width={IMG}
                  height={IMG}
                  style={{ objectFit: "contain", width: IMG, height: IMG }}
                />
              </div>
            )}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                marginLeft: imgUri ? (compact ? 22 : 36) : 0,
                flex: 1,
                minWidth: 0,
              }}
            >
              {titleLines.map((l, i) => (
                <div
                  key={i}
                  style={{
                    fontSize: compact ? 26 : 34,
                    fontWeight: 800,
                    color: "#111111",
                    lineHeight: 1.2,
                    display: "flex",
                  }}
                >
                  {l}
                </div>
              ))}
              <div style={{ display: "flex", alignItems: "baseline", marginTop: compact ? 12 : 20 }}>
                {product.oldPrice && product.oldPrice > (product.price ?? 0) && (
                  <div
                    style={{
                      fontSize: compact ? 21 : 28,
                      fontWeight: 700,
                      color: "#9ca3af",
                      textDecoration: "line-through",
                      marginRight: 18,
                    }}
                  >
                    {formatPrice(product.oldPrice, product.currency)}
                  </div>
                )}
                <div style={{ fontSize: compact ? 38 : 52, fontWeight: 900, color: "#059669" }}>
                  {formatPrice(product.price, product.currency)}
                </div>
              </div>
              <div style={{ display: "flex", marginTop: compact ? 10 : 16, alignItems: "center" }}>
                {discount != null && (
                  <div
                    style={{
                      background: "#FFD60A",
                      color: "#000",
                      fontSize: compact ? 20 : 26,
                      fontWeight: 900,
                      padding: "8px 20px",
                      borderRadius: 12,
                      marginRight: 16,
                    }}
                  >
                    {`-${discount}%`}
                  </div>
                )}
                <div style={{ fontSize: compact ? 19 : 24, fontWeight: 700, color: "#6b7280" }}>
                  {product.merchant}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* spacer empurra o rodape pro fundo (satori nao garante margin auto) */}
        <div style={{ display: "flex", flexGrow: 1 }} />

        {/* rodape CTA */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            paddingBottom: isStory ? 80 : compact ? 40 : 72,
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: isStory ? 52 : compact ? 32 : 40, fontWeight: 900, color: "#ffffff" }}>
            {SITE_NAME}
          </div>
          <div
            style={{
              marginTop: compact ? 8 : 16,
              fontSize: isStory ? 38 : compact ? 24 : 30,
              fontWeight: 800,
              color: "#FFD60A",
              background: "rgba(255,214,10,0.12)",
              paddingTop: compact ? 8 : 14,
              paddingBottom: compact ? 8 : 14,
              paddingLeft: compact ? 26 : 40,
              paddingRight: compact ? 26 : 40,
              borderRadius: 14,
            }}
          >
            {host}
          </div>
          <div
            style={{
              marginTop: compact ? 10 : 22,
              fontSize: isStory ? 30 : compact ? 19 : 24,
              fontWeight: 600,
              color: "#a1a1aa",
            }}
          >
            ofertas verificadas todo dia — a Black Friday nunca acaba por aqui
          </div>
          {isStory && (
            <div
              style={{
                marginTop: 26,
                fontSize: 30,
                fontWeight: 800,
                color: "#ffffff",
                background: "#FFD60A",
                paddingTop: 16,
                paddingBottom: 16,
                paddingLeft: 44,
                paddingRight: 44,
                borderRadius: 14,
              }}
            >
              arrasta pra cima e garante a sua
            </div>
          )}
        </div>
      </div>
    ),
    {
      width: W,
      height: H,
      fonts: fonts ?? undefined,
    },
  );
}
