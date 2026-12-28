import type { Metadata } from "next";
import Link from "next/link";
import { SITE_NAME, COMPANY_NAME, COMPANY_CNPJ } from "@/lib/site";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Sobre o Ofertaço Radar",
  description: `Conheça o ${SITE_NAME}: vitrine de ofertas verificadas diariamente, com links de afiliado para as lojas oficiais.`,
  alternates: { canonical: "/sobre" },
};

export default function SobrePage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10">
      <h1 className="text-3xl font-extrabold tracking-tight">
        Sobre o {SITE_NAME}
      </h1>
      <p className="mt-2 text-sm text-zinc-500">
        O que é, como funciona e por que você pode confiar.
      </p>

      <div className="mt-6 flex flex-col gap-5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            O que é
          </h2>
          <p>
            O {SITE_NAME} é uma vitrine de ofertas: reunimos produtos e
            cupons de dezenas de lojas parceiras — Mercado Livre, Amazon,
            Magalu, Casas Bahia, Americanas, Shopee e muitas outras — em um
            só lugar, com preço e estoque atualizados todos os dias.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            Como funciona
          </h2>
          <p>
            Ao clicar em uma oferta, você é levado para a página do produto
            na loja oficial, onde finaliza a compra normalmente. O{" "}
            {SITE_NAME} não vende nada, não tem carrinho e não pede cadastro
            nem dados de pagamento — é só um atalho para a melhor oferta.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            Preço e desconto reais
          </h2>
          <p>
            Só exibimos o desconto quando o &quot;de/por&quot; informado pela
            loja é crível — âncoras impossíveis (preço &quot;de&quot; várias
            vezes maior que o atual, ou preço de produto novo em item usado)
            são descartadas na entrada do catálogo. Produto sem foto, sem
            estoque ou com preço zerado não aparece.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            Transparência de afiliado
          </h2>
          <p>
            Alguns links são de afiliado: se você comprar pela nossa
            indicação, a loja nos paga uma pequena comissão — para você, o
            preço é o mesmo. Isso não influencia a ordenação das ofertas,
            que segue desconto, preço e atualização. Medicamentos de
            prescrição não são promovidos no site.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            Quem opera
          </h2>
          <p>
            O site é operado por {COMPANY_NAME}, CNPJ {COMPANY_CNPJ}. Você
            também encontra as ofertas em vídeo no nosso{" "}
            <a
              href={
                process.env.NEXT_PUBLIC_INSTAGRAM_URL ??
                "https://instagram.com/ofertacoradar"
              }
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              Instagram
            </a>{" "}
            e no nosso{" "}
            <a
              href={
                process.env.NEXT_PUBLIC_TIKTOK_URL ??
                "https://www.tiktok.com/@ofertacoradar"
              }
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              TikTok
            </a>
            .
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            Contato
          </h2>
          <p>
            Dúvidas, parcerias ou encontrou uma oferta errada? Escreva para{" "}
            <a
              href="mailto:kit@ofertacoradar.com.br"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              kit@ofertacoradar.com.br
            </a>
            . Também publicamos as regras de{" "}
            <Link
              href="/termos"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              Termos de Uso
            </Link>{" "}
            e nossa{" "}
            <Link
              href="/politica-de-privacidade"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              Política de Privacidade
            </Link>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
