// GET /api/unsubscribe?email=x — remove o email da lista de
// subscribers (e dos searchAlerts). Link vai no rodape do digest
// semanal; GET com efeito e pragmatico pra link de email (mesmo
// padrao de unsubscribe one-click que MUAs exigem).
import { prisma } from "@/lib/db";
import { siteUrl } from "@/lib/site";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const email = (url.searchParams.get("email") ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 200);
  const base = siteUrl();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return new Response(
      page("E-mail inválido", "O link de descadastro está incompleto.", base),
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  try {
    await prisma.$transaction([
      prisma.subscriber.deleteMany({ where: { email } }),
      prisma.searchAlert.deleteMany({ where: { email } }),
      prisma.priceAlert.deleteMany({ where: { email } }),
    ]);
  } catch {
    return new Response(
      page(
        "Tente de novo",
        "Não conseguimos processar agora. Tente novamente em instantes ou escreva para kit@ofertacoradar.com.br.",
        base,
      ),
      { headers: { "Content-Type": "text/html; charset=utf-8" }, status: 503 },
    );
  }

  return new Response(
    page(
      "Descadastro feito",
      "Você não vai mais receber nossas ofertas por e-mail. Obrigado por ter feito parte.",
      base,
    ),
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

function page(title: string, body: string, base: string) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — Ofertaço Radar</title></head>
<body style="font-family:sans-serif;max-width:480px;margin:80px auto;padding:0 20px;color:#18181b;text-align:center">
<h1 style="color:#059669">${title}</h1>
<p style="color:#52525b;line-height:1.6">${body}</p>
<p style="margin-top:32px"><a href="${base}" style="color:#059669;font-weight:700">← Voltar ao Ofertaço Radar</a></p>
</body></html>`;
}
