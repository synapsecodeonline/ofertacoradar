import { describe, it, expect, vi, beforeEach } from "vitest";

// purgeProducts deleta produto + PriceHistory em chunks; Click sai em
// cascade no banco (nao testamos FK aqui). markDeadLinks grava
// tombstone em ScriptState p/ o feed nao recriar link morto.
const scriptState = {
  findUnique: vi.fn(),
  upsert: vi.fn().mockResolvedValue({}),
};
const priceHistory = { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) };
const product = {
  findMany: vi.fn(),
  deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
};
const client = { scriptState, priceHistory, product };

vi.mock("./db", () => ({ syncPrisma: client, prisma: client }));

// deadLinkSet tem cache de 5min em nivel de modulo — resetModules
// garante isolamento entre testes.
async function load() {
  vi.resetModules();
  return import("./product-purge");
}

beforeEach(() => {
  vi.clearAllMocks();
  scriptState.findUnique.mockResolvedValue(null);
  priceHistory.deleteMany.mockResolvedValue({ count: 0 });
  product.deleteMany.mockResolvedValue({ count: 0 });
});

describe("purgeProductsByIds", () => {
  it("lista vazia nao toca no banco", async () => {
    const { purgeProductsByIds } = await load();
    expect(await purgeProductsByIds([])).toBe(0);
    expect(product.deleteMany).not.toHaveBeenCalled();
    expect(priceHistory.deleteMany).not.toHaveBeenCalled();
  });

  it("apaga PriceHistory antes do Product", async () => {
    const { purgeProductsByIds } = await load();
    const n = await purgeProductsByIds([1, 2, 3]);
    expect(n).toBe(3);
    expect(priceHistory.deleteMany).toHaveBeenCalledWith({
      where: { productId: { in: [1, 2, 3] } },
    });
    expect(product.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2, 3] } },
    });
    const priceOrder = priceHistory.deleteMany.mock.invocationCallOrder[0];
    const prodOrder = product.deleteMany.mock.invocationCallOrder[0];
    expect(priceOrder).toBeLessThan(prodOrder);
  });

  it("divide em chunks de 500", async () => {
    const { purgeProductsByIds } = await load();
    const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
    await purgeProductsByIds(ids);
    expect(product.deleteMany).toHaveBeenCalledTimes(3);
    expect(product.deleteMany.mock.calls[2][0].where.id.in).toHaveLength(200);
  });
});

describe("purgeProducts", () => {
  it("resolve ids pelo where e delega", async () => {
    const { purgeProducts } = await load();
    product.findMany.mockResolvedValue([{ id: 7 }, { id: 8 }]);
    const n = await purgeProducts({ active: false });
    expect(n).toBe(2);
    expect(product.findMany).toHaveBeenCalledWith({
      where: { active: false },
      select: { id: true },
    });
    expect(product.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 8] } },
    });
  });
});

describe("markDeadLinks / deadLinkSet", () => {
  it("deadLinkSet retorna set vazio sem tombstone", async () => {
    const { deadLinkSet } = await load();
    expect((await deadLinkSet()).size).toBe(0);
  });

  it("markDeadLinks faz merge sem duplicar e invalida o cache", async () => {
    const { markDeadLinks, deadLinkSet } = await load();
    scriptState.findUnique.mockResolvedValue({
      value: ["ml:1", "prod-lomadee:2"],
    });
    await deadLinkSet(); // popula cache
    await markDeadLinks(["prod-lomadee:2", "amz:3", null]);
    const saved = scriptState.upsert.mock.calls[0][0].update.value;
    expect(saved).toEqual(["ml:1", "prod-lomadee:2", "amz:3"]);
    // apos markDeadLinks o cache foi limpo — rele do "banco" (o mock
    // de findUnique agora devolve o que foi persistido) acha os 3
    scriptState.findUnique.mockResolvedValue({ value: saved });
    expect((await deadLinkSet()).size).toBe(3);
  });

  it("respeita o cap de 20000 tombstones (mantem os mais recentes)", async () => {
    const { markDeadLinks } = await load();
    scriptState.findUnique.mockResolvedValue({
      value: Array.from({ length: 20000 }, (_, i) => `old:${i}`),
    });
    await markDeadLinks(["new:1"]);
    const saved = scriptState.upsert.mock.calls[0][0].update.value;
    expect(saved).toHaveLength(20000);
    expect(saved.at(-1)).toBe("new:1");
    expect(saved).not.toContain("old:0");
  });
});
