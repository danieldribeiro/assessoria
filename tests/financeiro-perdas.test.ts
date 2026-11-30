import { describe, expect, it } from "vitest";
import { agruparPerdas, linhasDaPerdaProduto, resumoPerdas, rotuloMotivo, valorPerda } from "@/lib/financeiro/perdas";

describe("perdas de estoque", () => {
  it("valoriza pela quantidade × custo gravado, em centavos", () => {
    expect(valorPerda({ quantidade: 2.5, custo_unitario: 5.99 })).toBe(1498);
    expect(valorPerda({ quantidade: 3, custo_unitario: null })).toBe(0);
  });

  it("soma por motivo, na ordem da lista, e conta as que ficaram sem custo", () => {
    const r = resumoPerdas([
      { quantidade: 1, custo_unitario: 10, motivo: "quebra" },
      { quantidade: 2, custo_unitario: 4, motivo: "vencido" },
      { quantidade: 1, custo_unitario: 1.5, motivo: "vencido" },
      { quantidade: 1, custo_unitario: null, motivo: "outro" },
    ]);
    expect(r.total).toBe(1950);
    expect(r.semCusto).toBe(1);
    expect(r.porMotivo).toEqual([
      { motivo: "vencido", rotulo: "Vencido", valor: 950 },
      { motivo: "quebra", rotulo: "Quebra ou dano", valor: 1000 },
      { motivo: "outro", rotulo: "Outro", valor: 0 },
    ]);
    expect(rotuloMotivo("cortesia")).toBe("Cortesia");
  });
});

describe("perda de produto pronto (0028)", () => {
  it("multiplica a ficha pela quantidade perdida, na unidade de cada insumo", () => {
    expect(
      linhasDaPerdaProduto(
        [
          { item_id: "leite", quantidade: 0.3 },
          { item_id: "calda", quantidade: 0.000667 },
          { item_id: "copo", quantidade: 1 },
        ],
        2,
      ),
    ).toEqual([
      { item_id: "leite", quantidade: 0.6 },
      { item_id: "calda", quantidade: 0.001334 },
      { item_id: "copo", quantidade: 2 },
    ]);
    expect(linhasDaPerdaProduto([], 1)).toEqual([]);
  });

  it("junta as linhas do mesmo produto numa entrada só, na posição da primeira", () => {
    const base = { data: "2026-11-29", motivo: "preparo" as const, observacao: null };
    const e = agruparPerdas([
      { ...base, id: "1", item_id: "leite", quantidade: 0.3, custo_unitario: 5, produto_id: "frappe", produto_quantidade: 1, grupo: "g1" },
      { ...base, id: "2", item_id: "cafe", quantidade: 2, custo_unitario: 1, motivo: "vencido" },
      { ...base, id: "3", item_id: "copo", quantidade: 1, custo_unitario: null, produto_id: "frappe", produto_quantidade: 1, grupo: "g1" },
    ]);
    expect(e.map((x) => x.tipo)).toEqual(["produto", "insumo"]);
    expect(e[0]).toMatchObject({ grupo: "g1", produto_id: "frappe", produto_quantidade: 1, valor: 150, semCusto: 1 });
    if (e[0].tipo === "produto") expect(e[0].linhas.map((l) => l.id)).toEqual(["1", "3"]);
  });
});
