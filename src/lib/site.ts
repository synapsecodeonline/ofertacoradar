// URL canonica do site. Defina NEXT_PUBLIC_SITE_URL em producao.
export function siteUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  return raw.replace(/\/$/, "");
}

export const SITE_NAME = "Ofertaço Radar";
export const SITE_TAGLINE = "Radar de Ofertas";
export const COMPANY_NAME =
  "TIAGO DE SOUZA MARQUES RODRIGUES TECNOLOGIA DA INFORMACAO LTDA";
export const COMPANY_CNPJ = "64.146.787/0001-87";
