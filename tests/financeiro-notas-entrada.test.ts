import { describe, expect, it } from "vitest";
import { cabecalhoDoPdf, centavosDeReais, itensComDePara, pedidoDoTexto } from "@/lib/financeiro/notas-entrada";

const chave = "43261007727113000132550010000357201000357201"; // fictícia: AAMM 2610, CNPJ 07727113000132, série 001, nº 35720

describe("nota que chega por e-mail", () => {
  it("lê valores em reais de vários jeitos", () => {
    expect(centavosDeReais(1736.19)).toBe(173619);
    expect(centavosDeReais("1736.19")).toBe(173619);
    expect(centavosDeReais("1.736,19")).toBe(173619);
    expect(centavosDeReais("R$ 23,15")).toBe(2315);
    expect(centavosDeReais("")).toBeNull();
  });

  it("monta o cabeçalho do PDF e completa número, série e CNPJ pela chave", () => {
    const c = cabecalhoDoPdf({ chave, valor_total: "1736.19", emitente_nome: "Di Sabore", emissao: "2026-10-20" });
    expect(c).toMatchObject({ tipo: "produto", numero: "35720", serie: "1", emitente_documento: "07727113000132", valor_total: 173619, emissao: "2026-10-20" });
  });

  it("recusa PDF sem chave ou sem valor", () => {
    expect(cabecalhoDoPdf({ valor_total: 10 })).toHaveProperty("erro");
    expect(cabecalhoDoPdf({ chave })).toHaveProperty("erro");
  });

  it("acha o pedido no texto da nota", () => {
    expect(pedidoDoTexto("Inf. Cont.: NF 35720 PEDIDO 143713")).toBe("143713");
    expect(pedidoDoTexto("Pedido nº 98765")).toBe("98765");
    expect(pedidoDoTexto("sem nada")).toBeNull();
  });

  it("liga o item ao insumo que o de-para do fornecedor já conhece", () => {
    const itens = [
      { codigo: "LEI", descricao: "LEITE", unidade: "CX", quantidade: 2, valor: 10000 },
      { codigo: "X", descricao: "BRINDE", unidade: "UN", quantidade: 1, valor: 0 },
    ];
    const r = itensComDePara(itens, "07727113000132", [
      { fornecedor: "07727113", chave: "LEI", item_id: "i1", fator: 12, ignorar: false },
      { fornecedor: "07727113", chave: "X", item_id: null, fator: 1, ignorar: true },
    ]);
    expect(r.map((i) => [i.item_id, i.fator, i.valor])).toEqual([["i1", 12, 100], [null, 1, 0]]);
  });
});
