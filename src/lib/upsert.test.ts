import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NormalizedProduct } from "./feed";

// Mock do client Prisma: upsert/product-purge falam com o banco real;
// aqui simulamos as respostas para testar a logica de decisao.
// vi.hoisted: vi.mock e içado p/ o topo do arquivo — as vars precisam
// existir antes da factory rodar.
const { product, $executeRaw, $queryRaw, deadLinkSetMock } = vi.hoisted(() => ({
  product: {
    updateMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
  deadLinkSetMock: vi.fn(),
}));

vi.mock("./db", () => ({
  syncPrisma: { product, $executeRaw, $queryRaw },
  prisma: { product, $executeRaw, $queryRaw },
}));

// Tombstones de link morto controlados por teste.
let deadIds = new Set<string>();
vi.mock("./product-purge", () => ({ deadLinkSet: deadLinkSetMock }));

import { upsertByExternalId } from "./upsert";

const base: NormalizedProduct = {
  externalId: "prod-lomadee:123",
  title: "Smartphone Samsung Galaxy A15 128GB",
  price: 899.9,
  oldPrice: 1299.9,
  imageUrl: "https://img.example.com/a15.jpg",
  merchant: "Magazine Luiza",
  url: "https://www.magazineluiza.com.br/p/smartphone-samsung-galaxy-a15",
  affiliateUrl: "https://www.lomadee.com.br/click?ad=1",
};

// updateMany e chamado ate 2x por upsert (url mudou? mesma url?).
// A fila define o count de cada chamada; o ultimo valor se repete.
function updateManySeq(counts: number[]) {
  let i = 0;
  product.updateMany.mockImplementation(() =>
    Promise.resolve({ count: counts[Math.min(i++, counts.length - 1)] }),
  );
}

beforeEach(() => {
  // resetAllMocks limpa implementacoes E a fila de Once — clearAllMocks
  // deixaria mockResolvedValueOnce vazados de testes anteriores.
  vi.resetAllMocks();
  deadIds = new Set();
  deadLinkSetMock.mockImplementation(async () => deadIds);
  $executeRaw.mockResolvedValue(0);
  $queryRaw.mockResolvedValue([{ id: 1 }]);
  product.updateMany.mockResolvedValue({ count: 0 });
  product.findFirst.mockResolvedValue(null);
  product.update.mockResolvedValue({});
  product.create.mockResolvedValue({ id: 1 });
});

describe("upsertByExternalId — rejeicoes", () => {
  it("pula URL de lojista bloqueada (rovitex)", async () => {
    const r = await upsertByExternalId({
      ...base,
      url: "https://www.rovitex.com.br/p/1",
      affiliateUrl: "https://www.rovitex.com.br/p/1",
    });
    expect(r).toBe("skipped");
    expect(product.create).not.toHaveBeenCalled();
  });

  it("pula merchant bloqueado mesmo com URL limpa", async () => {
    const r = await upsertByExternalId({ ...base, merchant: "Rovitex Store" });
    expect(r).toBe("skipped");
  });

  it("pula URL que nao e http(s)", async () => {
    const r = await upsertByExternalId({ ...base, url: "javascript:alert(1)" });
    expect(r).toBe("skipped");
  });

  it("pula preco zero ou negativo", async () => {
    expect(await upsertByExternalId({ ...base, price: 0 })).toBe("skipped");
    expect(await upsertByExternalId({ ...base, price: -10 })).toBe("skipped");
  });

  it("pula imageUrl invalida", async () => {
    const r = await upsertByExternalId({ ...base, imageUrl: "notaurl" });
    expect(r).toBe("skipped");
  });

  it("pula externalId tombado (link morto)", async () => {
    deadIds = new Set(["prod-lomadee:123"]);
    const r = await upsertByExternalId(base);
    expect(r).toBe("skipped");
    expect(product.create).not.toHaveBeenCalled();
  });

  it("pula produto sem externalId", async () => {
    const r = await upsertByExternalId({ ...base, externalId: undefined });
    expect(r).toBe("skipped");
  });
});

describe("upsertByExternalId — criacao", () => {
  it("cria produto valido com campos normalizados", async () => {
    const r = await upsertByExternalId(base);
    expect(r).toBe("created");
    const arg = product.create.mock.calls[0][0].data;
    expect(arg.externalId).toBe("prod-lomadee:123");
    expect(arg.title).toBe(base.title);
    expect(arg.active).toBe(true);
    expect(arg.discountPct).toBeGreaterThan(0);
  });

  it("NAO cria produto sem imagem", async () => {
    const r = await upsertByExternalId({ ...base, imageUrl: undefined });
    expect(r).toBe("skipped");
    expect(product.create).not.toHaveBeenCalled();
  });

  it("decodifica entidades HTML no titulo", async () => {
    await upsertByExternalId({
      ...base,
      title: "Cafeteira Expresso T&#xE9;rmica 3 X&#xED;caras",
    });
    const arg = product.create.mock.calls[0][0].data;
    expect(arg.title).toBe("Cafeteira Expresso Térmica 3 Xícaras");
  });
});

describe("upsertByExternalId — atualizacao e duplicatas", () => {
  it("URL mudou → updateMany com active:true", async () => {
    updateManySeq([1]);
    const r = await upsertByExternalId(base);
    expect(r).toBe("updated");
    expect(product.updateMany).toHaveBeenCalledTimes(1);
    expect(product.updateMany.mock.calls[0][0].data.active).toBe(true);
  });

  it("mesma URL → updateMany sem tocar em active", async () => {
    updateManySeq([0, 1]); // url nao mudou; externalId+url casa
    const r = await upsertByExternalId(base);
    expect(r).toBe("updated");
    expect(product.updateMany).toHaveBeenCalledTimes(2);
    const second = product.updateMany.mock.calls[1][0];
    expect(second.data.active).toBeUndefined();
  });

  it("duplicata mesma fonte+loja+titulo → atualiza a existente", async () => {
    updateManySeq([0, 0]); // nenhum updateMany casa
    product.findFirst
      .mockResolvedValueOnce({ id: 42 }) // dupe da mesma familia
      .mockResolvedValueOnce(null);       // crossDupe nao chega
    const r = await upsertByExternalId(base);
    expect(r).toBe("updated");
    expect(product.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 42 } }),
    );
    expect(product.create).not.toHaveBeenCalled();
  });

  it("duplicata cross-source por titulo → skipped, nao cria", async () => {
    updateManySeq([0, 0]);
    product.findFirst
      .mockResolvedValueOnce(null)   // mesma familia: nada
      .mockResolvedValueOnce({ id: 99 }); // cross-source: titulo igual
    const r = await upsertByExternalId({
      ...base,
      externalId: "ml:MLB123",
      title: base.title.toLowerCase(),
    });
    expect(r).toBe("skipped");
    expect(product.create).not.toHaveBeenCalled();
  });

  it("camp- isento da trava cross-source (cupons de lojas diferentes)", async () => {
    updateManySeq([0, 0]);
    product.findFirst.mockResolvedValue(null);
    const r = await upsertByExternalId({
      ...base,
      externalId: "camp-lomadee:999",
      title: "10% OFF na loja",
      price: 50,
    });
    expect(r).toBe("created");
    // cross-source findFirst NAO foi consultado para camp- (so a da
    // mesma familia rodou)
    expect(product.findFirst).toHaveBeenCalledTimes(1);
  });
});
