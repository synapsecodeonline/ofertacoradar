import type { Metadata } from "next";
import Link from "next/link";
import { SITE_NAME, COMPANY_NAME, COMPANY_CNPJ } from "@/lib/site";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Termos de Uso",
  description: `Termos de uso do ${SITE_NAME}: o que o site faz, o que não faz e as regras de uso da vitrine de ofertas.`,
  alternates: { canonical: "/termos" },
};

export default function TermosPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10">
      <h1 className="text-3xl font-extrabold tracking-tight">Termos de Uso</h1>
      <p className="mt-2 text-sm text-zinc-500">
        Última atualização: {new Date().getFullYear()}
      </p>

      <div className="mt-6 flex flex-col gap-5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            1. O que o site é
          </h2>
          <p>
            O {SITE_NAME} é uma vitrine informativa de ofertas. Reunimos
            produtos e cupons de lojas parceiras e exibimos preço, foto e
            link de destino. <strong>Não vendemos produtos</strong>, não
            processamos pagamentos e não temos carrinho ou área de membros.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            2. Compra acontece na loja
          </h2>
          <p>
            Ao clicar em uma oferta você é redirecionado para o site da loja
            oficial (Mercado Livre, Amazon, Magalu etc.), que é a única
            responsável pela venda: preço final, estoque, entrega, troca e
            reembolso seguem as regras da loja. Confira o carrinho antes de
            confirmar.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            3. Precisão das informações
          </h2>
          <p>
            Fazemos o possível para manter preços e cupons atualizados —
            os dados vêm das próprias lojas e são conferidos diariamente —
            mas promoções podem acabar, preços podem mudar e links podem
            quebrar entre a exibição e o seu clique. Trate o valor exibido
            como referência e confirme sempre na loja.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            4. Links de afiliado
          </h2>
          <p>
            Parte dos links contém rastreamento de afiliado: se você comprar
            por eles, o {SITE_NAME} pode receber comissão da loja, sem
            custo adicional para você. Medicamentos que exigem prescrição
            não são promovidos no site.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            5. Conteúdo e uso indevido
          </h2>
          <p>
            O conteúdo do site (textos, seleção de ofertas, identidade
            visual) pertence a {COMPANY_NAME}, CNPJ {COMPANY_CNPJ}, e não
            pode ser reproduzido sem autorização. É proibido usar o site
            para coleta automatizada de dados (scraping), sobrecarregar a
            infraestrutura ou qualquer uso que degrade o serviço para os
            demais visitantes.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            6. Limitação de responsabilidade
          </h2>
          <p>
            O {SITE_NAME} não se responsabiliza por problemas ocorridos na
            loja parceira (produto fora de estoque, preço divergente,
            entrega, garantia, fraude). Nossa responsabilidade limita-se à
            disponibilidade e precisão razoável da vitrine. Reclamações
            sobre compras devem ser feitas diretamente à loja.
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 text-base font-bold text-zinc-800 dark:text-zinc-100">
            7. Privacidade e contato
          </h2>
          <p>
            O tratamento de dados segue a{" "}
            <Link
              href="/politica-de-privacidade"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              Política de Privacidade
            </Link>
            . Dúvidas sobre estes termos:{" "}
            <a
              href="mailto:kit@ofertacoradar.com.br"
              className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
            >
              kit@ofertacoradar.com.br
            </a>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
