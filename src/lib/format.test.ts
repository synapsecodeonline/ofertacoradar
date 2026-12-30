import { describe, it, expect } from "vitest";
import { formatPrice, discountPercent, discountPctOf, decodeEntities, cleanTitle } from "./format";

describe("formatPrice", () => {
  it("formata BRL sem centavos quando inteiro", () => {
    expect(formatPrice(1000)).toBe("R$ 1.000");
  });
  it("com centavos quando fracionado", () => {
    expect(formatPrice(99.9)).toContain("99,90");
  });
  it("null/undefined -> null", () => {
    expect(formatPrice(null)).toBeNull();
    expect(formatPrice(undefined)).toBeNull();
  });
});

describe("discountPercent", () => {
  it("calcula % corretamente", () => {
    expect(discountPercent(80, 100)).toBe(20);
  });
  it("sem oldPrice ou oldPrice <= price -> null", () => {
    expect(discountPercent(80)).toBeNull();
    expect(discountPercent(80, 80)).toBeNull();
    expect(discountPercent(80, 70)).toBeNull();
  });
  it("discountPctOf delega", () => {
    expect(discountPctOf({ price: 50, oldPrice: 100 })).toBe(50);
  });
});

describe("cleanTitle", () => {
  it("remove pontuacao pendurada no fim", () => {
    expect(cleanTitle("Paquímetro Digital 150mm/")).toBe("Paquímetro Digital 150mm");
    expect(cleanTitle("Fone Bluetooth Y.")).toBe("Fone Bluetooth Y");
    expect(cleanTitle("Smartwatch X!!!")).toBe("Smartwatch X");
  });
  it("colapsa espacos e tira espaco antes de pontuacao", () => {
    expect(cleanTitle("Mouse   sem   fio .")).toBe("Mouse sem fio");
    expect(cleanTitle("Teclado , mecânico")).toBe("Teclado, mecânico");
  });
  it("nao corta pontuacao no meio nem titulo limpo", () => {
    expect(cleanTitle("Cafeteira 12 Xícaras - Inox")).toBe("Cafeteira 12 Xícaras - Inox");
    expect(cleanTitle("  Produto  ")).toBe("Produto");
  });
});

describe("decodeEntities", () => {
  it("decodifica entidades HTML comuns", () => {
    expect(decodeEntities("Fone &amp; Capinha")).toBe("Fone & Capinha");
    expect(decodeEntities("&quot;Smart&quot;")).toContain('"');
  });
});

describe("merchantSlug", () => {
  it("gera slug url-safe de nomes de loja", async () => {
    const { merchantSlug } = await import("./format");
    expect(merchantSlug("Mercado Livre")).toBe("mercado-livre");
    expect(merchantSlug("Lojas Americanas")).toBe("lojas-americanas");
    expect(merchantSlug("Pão de Açúcar")).toBe("pao-de-acucar");
    expect(merchantSlug("C&A")).toBe("c-a");
    expect(merchantSlug("Shop.123")).toBe("shop-123");
  });
  it("colapsa espacos e pontuacao, remove acentos", async () => {
    const { merchantSlug } = await import("./format");
    expect(merchantSlug("  Net  Shoes!! ")).toBe("net-shoes");
    expect(merchantSlug("Zattini")).toBe("zattini");
  });
});
