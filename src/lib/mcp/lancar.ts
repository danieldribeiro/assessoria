// Regras do lançamento previsto que o Claude cria pelo conector (pedido de 17/12/2026): os boletos de cada nota fiscal
// entram como contas a pagar assim que a nota chega. Aqui ficam só as conferências, sem banco, para dar para testar.
// Quem grava é a ferramenta criar_lancamento_previsto (ferramentas.ts), pela mesma função do banco que a tela usa.

import type { ContaCaixa, ContaPlano, Contraparte } from "@/lib/financeiro/dominio";
import { ErroDeUso } from "@/lib/mcp/protocolo";

const normal = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
const digitos = (t: string) => t.replace(/\D/g, "");

// Valor em reais com no máximo duas casas, maior que zero. Devolve centavos.
export function lerValor(valor: number) {
  const centavos = Math.round(valor * 100);
  if (!Number.isFinite(valor) || Math.abs(centavos - valor * 100) > 1e-6) throw new ErroDeUso("valor tem no máximo duas casas decimais.");
  if (centavos <= 0) throw new ErroDeUso("valor precisa ser maior que zero.");
  return centavos;
}

export function conferirData(dia: string, campo: string) {
  if (new Date(`${dia}T00:00:00Z`).toISOString().slice(0, 10) !== dia) throw new ErroDeUso(`${campo} não é uma data válida.`);
  return dia;
}

// Conta do plano pelo código (ex.: 4.1.01) ou pelo nome. Só conta analítica e ativa recebe lançamento.
export function acharConta(contas: ContaPlano[], busca: string) {
  const b = normal(busca);
  const candidatas = contas.filter((c) => c.ativa && c.tipo === "analitica");
  const achadas = candidatas.filter((c) => normal(c.codigo) === b).length
    ? candidatas.filter((c) => normal(c.codigo) === b)
    : candidatas.filter((c) => normal(c.nome) === b);
  if (achadas.length === 1) return achadas[0];
  if (achadas.length > 1) throw new ErroDeUso(`Mais de uma conta se chama "${busca}". Use o código: ${achadas.map((c) => c.codigo).join(", ")}.`);
  throw new ErroDeUso(`Conta "${busca}" não encontrada entre as contas analíticas ativas. Veja plano_de_contas.`);
}

export function acharCaixa(caixas: ContaCaixa[], busca: string) {
  const ativas = caixas.filter((c) => c.ativa);
  const achada = ativas.find((c) => normal(c.nome) === normal(busca));
  if (achada) return achada;
  throw new ErroDeUso(`Conta de caixa "${busca}" não encontrada. Ativas: ${ativas.map((c) => c.nome).join(", ") || "nenhuma"}.`);
}

// Fornecedor pelo CPF/CNPJ (com ou sem pontuação) ou pelo nome. Não cria fornecedor novo.
export function acharFornecedor(contrapartes: Contraparte[], busca: string) {
  const ativas = contrapartes.filter((c) => c.ativa);
  const doc = digitos(busca);
  const achada =
    (doc.length === 11 || doc.length === 14 ? ativas.find((c) => c.documento === doc) : undefined) ??
    ativas.find((c) => normal(c.nome) === normal(busca));
  if (achada) return achada;
  throw new ErroDeUso(`Fornecedor "${busca}" não encontrado. Cadastre-o no AXIS ou lance sem fornecedor.`);
}

type Existente = { id: string; valor_total: number | string; data_vencimento: string | null; situacao: string; documento: string | null };

// Mesmo documento, mesmo vencimento e mesmo valor, sem estar cancelado: é o mesmo boleto lançado de novo.
export function lancamentoRepetido(existentes: Existente[], documento: string, vencimento: string, centavos: number) {
  return existentes.find(
    (l) =>
      l.situacao !== "cancelado" &&
      normal(l.documento ?? "") === normal(documento) &&
      l.data_vencimento === vencimento &&
      Math.round(Number(l.valor_total) * 100) === centavos,
  );
}
