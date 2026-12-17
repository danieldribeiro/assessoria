import { describe, expect, it } from "vitest";
import type { ContaCaixa, ContaPlano, Contraparte } from "@/lib/financeiro/dominio";
import { acharCaixa, acharConta, acharFornecedor, conferirData, lancamentoRepetido, lerValor } from "@/lib/mcp/lancar";
import { ErroDeUso } from "@/lib/mcp/protocolo";

const conta = (id: string, codigo: string, nome: string, extra: Partial<ContaPlano> = {}) => ({ id, codigo, nome, tipo: "analitica", ativa: true, ...extra }) as ContaPlano;
const contas = [
  conta("g", "4.1", "Insumos", { tipo: "grupo" }),
  conta("a", "4.1.01", "Insumos da franqueadora"),
  conta("b", "4.1.02", "Embalagens"),
  conta("c", "4.1.03", "Embalagens"),
  conta("d", "4.1.04", "Antiga", { ativa: false }),
];
const caixas = [
  { id: "n", nome: "Nubank", ativa: true },
  { id: "x", nome: "Caixa antigo", ativa: false },
] as ContaCaixa[];
const fornecedores = [
  { id: "f1", nome: "Go Coffee Cafeteria e Franqueadora", documento: "28738804000292", ativa: true },
  { id: "f2", nome: "Di Sabore", documento: null, ativa: true },
] as Contraparte[];

describe("lançamento previsto pelo conector", () => {
  it("lê o valor em centavos e recusa zero, negativo e mais de duas casas", () => {
    expect(lerValor(1150.98)).toBe(115098);
    expect(lerValor(0.1 + 0.2)).toBe(30);
    expect(() => lerValor(0)).toThrow(ErroDeUso);
    expect(() => lerValor(-5)).toThrow(ErroDeUso);
    expect(() => lerValor(10.005)).toThrow(ErroDeUso);
  });
  it("confere a data de verdade", () => {
    expect(conferirData("2027-01-07", "vencimento")).toBe("2027-01-07");
    expect(() => conferirData("2027-02-30", "vencimento")).toThrow(ErroDeUso);
  });
  it("acha a conta analítica ativa pelo código ou pelo nome, sem acento nem caixa", () => {
    expect(acharConta(contas, "4.1.01").id).toBe("a");
    expect(acharConta(contas, " insumos da FRANQUEADORA ").id).toBe("a");
    expect(() => acharConta(contas, "4.1")).toThrow(/não encontrada/);
    expect(() => acharConta(contas, "Antiga")).toThrow(/não encontrada/);
    expect(() => acharConta(contas, "Embalagens")).toThrow(/4.1.02, 4.1.03/);
  });
  it("acha a conta de caixa ativa pelo nome", () => {
    expect(acharCaixa(caixas, "nubank").id).toBe("n");
    expect(() => acharCaixa(caixas, "Caixa antigo")).toThrow(/Ativas: Nubank/);
  });
  it("acha o fornecedor pelo CNPJ (com ou sem pontuação) ou pelo nome", () => {
    expect(acharFornecedor(fornecedores, "28.738.804/0002-92").id).toBe("f1");
    expect(acharFornecedor(fornecedores, "di sabore").id).toBe("f2");
    expect(() => acharFornecedor(fornecedores, "Zaffari")).toThrow(ErroDeUso);
  });
  it("reconhece o mesmo boleto já lançado, menos se estiver cancelado", () => {
    const l = { id: "l1", valor_total: "1150.98", data_vencimento: "2027-01-07", situacao: "previsto", documento: "NF 36576" };
    expect(lancamentoRepetido([l], "nf 36576", "2027-01-07", 115098)?.id).toBe("l1");
    expect(lancamentoRepetido([l], "NF 36576", "2027-01-07", 115000)).toBeUndefined();
    expect(lancamentoRepetido([l], "NF 36577", "2027-01-07", 115098)).toBeUndefined();
    expect(lancamentoRepetido([{ ...l, situacao: "cancelado" }], "NF 36576", "2027-01-07", 115098)).toBeUndefined();
  });
});
