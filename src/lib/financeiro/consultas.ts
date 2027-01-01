import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import type { Cartao, ContaCaixa, ContaPlano, Contraparte, Extrato, Fatura, Lancamento, Movimento, Saldo, Transferencia } from "@/lib/financeiro/dominio";
import { diaAnterior, resumoContagem, variacoesEstoque, type Contagem, type ItemEstoque, type LinhaContagem, type LinhaFicha, type LinhaVenda, type Produto, type VendaMes } from "@/lib/financeiro/estoque";
import { montarDre, parcelas } from "@/lib/financeiro/painel";
import type { Perda } from "@/lib/financeiro/perdas";
import { ultimoDiaDoMes } from "@/lib/financeiro/fluxo";
import type { MovimentoConta } from "@/lib/financeiro/fluxo";
import { criarCliente } from "@/lib/supabase/server";

// Tudo passa pela sessão de quem está logado: as regras de acesso do banco (pode_usar_financeiro) decidem o que volta.

// Tabela que ainda não existe no banco (migration não aplicada): a tela esconde o recurso em vez de quebrar.
function semTabela(error: { code?: string; message: string } | null) {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|Could not find the table/i.test(error.message));
}

// Na central da clínica (origem "central"), o cliente não lê a tabela empresas: o nome vem de
// central_financeiro_empresa, que volta vazio se a chave do financeiro estiver desligada.
async function carregarEmpresa(supabase: Awaited<ReturnType<typeof criarCliente>>, empresaId: string, origem: "equipe" | "central") {
  if (origem === "central") {
    const { data, error } = await supabase.rpc("central_financeiro_empresa", { p_empresa: empresaId });
    if (error && !/central_financeiro_empresa/.test(error.message)) throw new Error(error.message);
    return { data: (data ?? null) as Record<string, unknown> | null };
  }
  // "*" e não a lista de colunas: financeiro_na_central só existe depois da migration 0012.
  const { data } = await supabase.from("empresas").select("*").eq("id", empresaId).maybeSingle();
  return { data: (data ?? null) as Record<string, unknown> | null };
}

// cache: o título da página (generateMetadata) e a página usam a mesma leitura no mesmo carregamento.
export const carregarBaseFinanceira = cache(async (empresaId: string, origem: "equipe" | "central" = "equipe") => {
  const supabase = await criarCliente();
  const [
    { data: empresa },
    { data: contas, error: e1 },
    { data: caixas, error: e2 },
    { data: contrapartes, error: e3 },
    { error: e4 },
    { data: cartoes, error: e5 },
    { error: e6 },
    { error: e7 },
  ] = await Promise.all([
      carregarEmpresa(supabase, empresaId, origem),
      supabase.from("fin_contas").select("*").eq("empresa_id", empresaId),
      supabase.from("fin_contas_caixa").select("*").eq("empresa_id", empresaId).order("ordem").order("nome"),
      supabase.from("fin_contrapartes").select("id, empresa_id, nome, tipo, documento, ativa").eq("empresa_id", empresaId).order("nome"),
      supabase.from("fin_extratos").select("id").eq("empresa_id", empresaId).limit(1),
      supabase.from("fin_cartoes").select("id, empresa_id, nome, conta_caixa_id, dia_fechamento, dia_vencimento, ativo").eq("empresa_id", empresaId).order("nome"),
      supabase.from("fin_estoque_contagens").select("id").eq("empresa_id", empresaId).limit(1),
      supabase.from("fin_estoque_produtos").select("id").eq("empresa_id", empresaId).limit(1),
    ]);
  if (!empresa) notFound();
  if (e1 || e2) throw new Error((e1 ?? e2)!.message);
  if (e3 && !semTabela(e3)) throw new Error(e3.message);
  if (e4 && !semTabela(e4)) throw new Error(e4.message);
  if (e5 && !semTabela(e5)) throw new Error(e5.message);
  if (e6 && !semTabela(e6)) throw new Error(e6.message);
  if (e7 && !semTabela(e7)) throw new Error(e7.message);
  return {
    empresa: { id: empresa.id, nome: empresa.nome, segmento: empresa.segmento ?? null } as { id: string; nome: string; segmento: string | null },
    // A chave da 0012: o financeiro desta empresa aparece na central da clínica (só para ver).
    naCentral: empresa.financeiro_na_central === true,
    // A opção da 0018: esta empresa controla estoque (insumos, contagens e variação de estoque na DRE).
    // Na central, só quem edita o financeiro (0030) usa o estoque; quem só vê fica com o resultado sem a variação.
    estoqueAtivo: empresa.estoque_ativo === true && !e6 && (origem === "equipe" || empresa.edita === true),
    // A marcação da 0030: na central, esta pessoa lança e edita o financeiro desta empresa. A equipe sempre edita.
    edita: origem === "equipe" || empresa.edita === true,
    contas: (contas ?? []) as ContaPlano[],
    caixas: (caixas ?? []).map((c) => ({ ...c, saldo_inicial: Number(c.saldo_inicial) })) as ContaCaixa[],
    contrapartes: (contrapartes ?? []) as Contraparte[],
    cartoes: (cartoes ?? []) as Cartao[],
    // Recursos das migrations 0009, 0010 e 0011: só aparecem depois de aplicadas.
    recursos: { fornecedores: !e3, extratos: !e4, cartoes: !e5, estoque: !e6, fichas: !e7 },
  };
});

export type BaseFinanceira = Awaited<ReturnType<typeof carregarBaseFinanceira>>;

export async function carregarExtratos(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_extratos")
    .select("*")
    .eq("empresa_id", empresaId)
    .order("importado_em", { ascending: false })
    .limit(30);
  if (error) throw new Error(error.message);
  return (data ?? []).map((e) => ({ ...e, saldo_banco: e.saldo_banco === null ? null : Number(e.saldo_banco) })) as Extrato[];
}

// Faturas com vencimento ou pagamento no período, e as compras de cada uma (com o rateio atual).
export async function carregarFaturas(empresaId: string, inicio: string, fim: string, cartao?: string | null) {
  const supabase = await criarCliente();
  let consulta = supabase
    .from("fin_faturas")
    .select("*")
    .eq("empresa_id", empresaId)
    .or(`and(data_vencimento.gte.${inicio},data_vencimento.lte.${fim}),and(data_pagamento.gte.${inicio},data_pagamento.lte.${fim})`);
  if (cartao) consulta = consulta.eq("cartao_id", cartao);
  const { data, error } = await consulta.order("data_vencimento", { ascending: false });
  if (error) {
    if (semTabela(error)) return [];
    throw new Error(error.message);
  }
  const faturas = (data ?? []).map((f) => ({ ...f, valor_pago: f.valor_pago === null ? null : Number(f.valor_pago) })) as Fatura[];
  const compras = await carregarComprasDasFaturas(empresaId, faturas.map((f) => f.id));
  return faturas.map((f) => ({ ...f, compras: compras.filter((c) => c.fatura_id === f.id) }));
}

export async function carregarFaturasPorId(empresaId: string, ids: string[]) {
  if (!ids.length) return [];
  const supabase = await criarCliente();
  const { data, error } = await supabase.from("fin_faturas").select("*").eq("empresa_id", empresaId).in("id", ids);
  if (error) throw new Error(error.message);
  return (data ?? []).map((f) => ({ ...f, valor_pago: f.valor_pago === null ? null : Number(f.valor_pago) })) as Fatura[];
}

export async function carregarComprasDasFaturas(empresaId: string, faturas: string[]) {
  if (!faturas.length) return [];
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_lancamentos")
    .select("*, rateios:fin_lancamento_rateios(conta_id, valor)")
    .eq("empresa_id", empresaId)
    .in("fatura_id", faturas)
    .is("rateios.substituido_em", null)
    .order("data_competencia")
    .order("criado_em");
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => ({
    ...l,
    valor_total: Number(l.valor_total),
    rateios: (l.rateios ?? []).map((r: { conta_id: string; valor: number }) => ({ ...r, valor: Number(r.valor) })),
  })) as Lancamento[];
}

// Faturas já ligadas a uma movimentação do extrato.
export async function carregarFaturasConciliadas(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase.from("fin_extrato_movimentos").select("fatura_id").eq("empresa_id", empresaId).not("fatura_id", "is", null);
  if (error) {
    if (semTabela(error) || /fatura_id/.test(error.message)) return new Set<string>();
    throw new Error(error.message);
  }
  return new Set((data ?? []).map((m) => m.fatura_id as string));
}

export async function carregarMovimentosExtrato(empresaId: string, inicio: string, fim: string, caixa?: string | null, comFatura = false) {
  const supabase = await criarCliente();
  let consulta = supabase
    .from("fin_extrato_movimentos")
    .select("id, extrato_id, conta_caixa_id, data, valor, tipo_ofx, descricao, fitid, documento, situacao, lancamento_id, transferencia_id, motivo" + (comFatura ? ", fatura_id" : ""))
    .eq("empresa_id", empresaId)
    .gte("data", inicio)
    .lte("data", fim);
  if (caixa) consulta = consulta.eq("conta_caixa_id", caixa);
  const { data, error } = await consulta.order("data", { ascending: false }).order("valor");
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as Movimento[]).map((m) => ({ ...m, valor: Number(m.valor) }));
}

// Movimentações do extrato ligadas a estes lançamentos (para marcar "conciliado" na lista).
export async function carregarConciliados(empresaId: string, lancamentos: string[]) {
  if (!lancamentos.length) return new Set<string>();
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_extrato_movimentos")
    .select("lancamento_id")
    .eq("empresa_id", empresaId)
    .in("lancamento_id", lancamentos);
  if (error) {
    if (semTabela(error)) return new Set<string>();
    throw new Error(error.message);
  }
  return new Set((data ?? []).map((m) => m.lancamento_id as string));
}

// Chaves e "assinaturas" (data|valor|descrição) já gravadas na conta de caixa, para a prévia da importação.
export async function carregarChavesExistentes(empresaId: string, caixa: string, inicio: string, fim: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_extrato_movimentos")
    .select("chave, data, valor, descricao")
    .eq("empresa_id", empresaId)
    .eq("conta_caixa_id", caixa)
    .gte("data", inicio)
    .lte("data", fim);
  if (error) throw new Error(error.message);
  return (data ?? []).map((m) => ({ ...m, valor: Number(m.valor) })) as { chave: string; data: string; valor: number; descricao: string }[];
}

export async function carregarMovimentos(empresaId: string, inicio: string, fim: string, base: "realizado" | "previsto") {
  const supabase = await criarCliente();
  const { data, error } = await supabase.rpc("fin_fluxo_caixa", { p_empresa: empresaId, p_inicio: inicio, p_fim: fim, p_base: base });
  if (error) throw new Error(error.message);
  return (data ?? []) as MovimentoConta[];
}

export async function carregarSaldos(empresaId: string, data: string) {
  const supabase = await criarCliente();
  const { data: linhas, error } = await supabase.rpc("fin_saldos", { p_empresa: empresaId, p_data: data });
  if (error) throw new Error(error.message);
  return ((linhas ?? []) as Saldo[]).map((s) => ({
    ...s,
    saldo_inicial: Number(s.saldo_inicial),
    saldo: s.saldo === null ? null : Number(s.saldo),
  }));
}

// Lançamentos do período. Pelo movimento: liquidação (realizado) ou vencimento (previsto e cancelado sem liquidação).
// Pela competência: data de competência, em qualquer situação.
export async function carregarLancamentos(
  empresaId: string,
  inicio: string,
  fim: string,
  criterio: "movimento" | "competencia" = "movimento",
) {
  const supabase = await criarCliente();
  let consulta = supabase
    .from("fin_lancamentos")
    .select("*, rateios:fin_lancamento_rateios(conta_id, valor)")
    .eq("empresa_id", empresaId)
    .is("rateios.substituido_em", null);
  consulta =
    criterio === "competencia"
      ? consulta.gte("data_competencia", inicio).lte("data_competencia", fim)
      : consulta.or(
          `and(data_liquidacao.gte.${inicio},data_liquidacao.lte.${fim}),and(data_liquidacao.is.null,data_vencimento.gte.${inicio},data_vencimento.lte.${fim})`,
        );
  const { data, error } = await consulta
    .order("data_liquidacao", { ascending: false, nullsFirst: false })
    .order("data_vencimento", { ascending: false })
    .order("criado_em", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => ({
    ...l,
    valor_total: Number(l.valor_total),
    rateios: (l.rateios ?? []).map((r: { conta_id: string; valor: number }) => ({ ...r, valor: Number(r.valor) })),
  })) as Lancamento[];
}

// Previstos (contas a pagar e a receber) que vencem até a data, inclusive os já vencidos.
export async function carregarPrevistos(empresaId: string, ate: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_lancamentos")
    .select("*, rateios:fin_lancamento_rateios(conta_id, valor)")
    .eq("empresa_id", empresaId)
    .eq("situacao", "previsto")
    .lte("data_vencimento", ate)
    .is("rateios.substituido_em", null)
    .order("data_vencimento")
    .order("criado_em");
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => ({
    ...l,
    valor_total: Number(l.valor_total),
    rateios: (l.rateios ?? []).map((r: { conta_id: string; valor: number }) => ({ ...r, valor: Number(r.valor) })),
  })) as Lancamento[];
}

// Data do primeiro lançamento realizado da empresa: a estimativa da projeção só aparece com 28 dias de histórico.
export async function carregarPrimeiroRealizado(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_lancamentos")
    .select("data_liquidacao")
    .eq("empresa_id", empresaId)
    .eq("situacao", "realizado")
    .not("data_liquidacao", "is", null)
    .order("data_liquidacao")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.data_liquidacao as string | undefined) ?? null;
}

export async function carregarTransferencias(empresaId: string, inicio: string, fim: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_transferencias")
    .select("*")
    .eq("empresa_id", empresaId)
    .gte("data", inicio)
    .lte("data", fim)
    .order("data", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((t) => ({ ...t, valor: Number(t.valor) })) as Transferencia[];
}

// ---------------------------------------------------------------------------
// Estoque (0018)
// ---------------------------------------------------------------------------

const numeroOuNulo = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function carregarItensEstoque(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase.from("fin_estoque_itens").select("*").eq("empresa_id", empresaId).order("categoria", { nullsFirst: false }).order("nome");
  if (error) throw new Error(error.message);
  // conteudo só existe depois da 0021: sem ela, fica undefined e a ficha não converte g/ml de insumo contado por unidade.
  return (data ?? []).map((i) => ({
    ...i,
    custo_unitario: numeroOuNulo(i.custo_unitario),
    ...("conteudo" in i ? { conteudo: numeroOuNulo(i.conteudo) } : {}),
    ...("compra_preco" in i ? { compra_preco: numeroOuNulo(i.compra_preco), compra_quantidade: numeroOuNulo(i.compra_quantidade) } : {}), // 0031
  })) as ItemEstoque[];
}

const lerLinha = (l: Record<string, unknown>) =>
  ({ ...l, quantidade: Number(l.quantidade), custo_unitario: numeroOuNulo(l.custo_unitario) }) as LinhaContagem;

// Contagens com as linhas (poucas por mês: cabem inteiras).
export async function carregarContagens(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_estoque_contagens")
    .select("*, linhas:fin_estoque_contagem_itens(*)")
    .eq("empresa_id", empresaId)
    .order("data", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map(({ linhas, ...c }) => ({
    ...(c as Contagem),
    linhas: ((linhas ?? []) as Record<string, unknown>[]).map(lerLinha).sort((a, b) => a.ordem - b.ordem),
  }));
}

// Valor de cada contagem fechada entre as datas, para a variação de estoque da DRE.
export async function carregarValoresContagens(empresaId: string, inicio: string, fim: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_estoque_contagens")
    .select("data, situacao, linhas:fin_estoque_contagem_itens(quantidade, custo_unitario, fora_do_cmv)")
    .eq("empresa_id", empresaId)
    .eq("situacao", "fechada")
    .gte("data", inicio)
    .lte("data", fim);
  if (error) {
    if (semTabela(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []).map((c) => ({
    data: c.data as string,
    situacao: c.situacao as Contagem["situacao"],
    centavos: resumoContagem(((c.linhas ?? []) as Record<string, unknown>[]).map((l) => ({
      quantidade: Number(l.quantidade),
      custo_unitario: numeroOuNulo(l.custo_unitario),
      fora_do_cmv: l.fora_do_cmv === true,
    }))).centavos,
  }));
}

// Variação de estoque de cada mês (para a linha 5 da DRE), pelas contagens fechadas.
export async function carregarVariacoes(empresaId: string, meses: string[], inicio: string, fim: string) {
  if (!meses.length) return [];
  const contagens = await carregarValoresContagens(empresaId, diaAnterior(meses[0]), fim);
  return variacoesEstoque(contagens, meses, inicio, fim);
}

// Produtos vendidos com a ficha técnica de cada um (0019).
export async function carregarProdutos(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_estoque_produtos")
    .select("*, ficha:fin_estoque_ficha_itens(*)")
    .eq("empresa_id", empresaId)
    .order("nome");
  if (error) throw new Error(error.message);
  return (data ?? []).map(({ ficha, ...p }) => ({
    ...(p as Produto),
    ...("preco_venda" in p ? { preco_venda: numeroOuNulo(p.preco_venda) } : {}),
    ficha: ((ficha ?? []) as LinhaFicha[]).map((l) => ({ ...l, quantidade: Number(l.quantidade) })).sort((a, b) => a.ordem - b.ordem),
  }));
}

// Relatórios de vendas importados, do mês mais recente para o mais antigo, com as linhas.
export async function carregarVendas(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_estoque_vendas")
    .select("*, linhas:fin_estoque_vendas_itens(*)")
    .eq("empresa_id", empresaId)
    .order("mes", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map(({ linhas, ...v }) => ({
    ...(v as VendaMes),
    linhas: ((linhas ?? []) as LinhaVenda[])
      .map((l) => ({ ...l, quantidade: Number(l.quantidade), valor: l.valor === null ? null : Number(l.valor), ...("custo_unitario" in l ? { custo_unitario: numeroOuNulo(l.custo_unitario) } : {}) }))
      .sort((a, b) => a.ordem - b.ordem),
  }));
}

// CMV real de um mês (AAAA-MM-01), em centavos: compras da linha 5 da DRE (competência) menos a variação de estoque.
// Sem as duas contagens fechadas, a variação fica null e o CMV real são só as compras.
export async function carregarCmvReal(empresaId: string, contas: ContaPlano[], mes: string) {
  const fim = ultimoDiaDoMes(mes.slice(0, 7));
  const [lancamentos, [variacao]] = await Promise.all([
    carregarLancamentos(empresaId, mes, fim, "competencia"),
    carregarVariacoes(empresaId, [mes], mes, fim),
  ]);
  const dre = montarDre(parcelas(lancamentos, contas, "competencia", {}, mes, fim), [mes], contas);
  const compras = -Math.round(dre.linhas[4].total * 100);
  const centavos = variacao?.centavos ?? null;
  return { compras, variacao: centavos, cmv: centavos === null ? compras : compras - centavos, motivo: centavos === null ? variacao : null };
}

// ---------------------------------------------------------------------------
// Notas de compra (0026)
// ---------------------------------------------------------------------------

export type LinhaNota = {
  id: string;
  ordem: number;
  codigo: string | null;
  descricao: string;
  unidade: string | null;
  quantidade: number;
  valor: number; // centavos, como os demais valores das notas
  servico: number;
  frete: number;
  custo: number;
  item_id: string | null;
  fator: number;
};
export type NotaCompra = {
  id: string;
  tipo: "produto" | "servico";
  chave: string | null;
  numero: string | null;
  serie: string | null;
  emissao: string | null;
  entrada: string | null; // vazio = aguardando recebimento (0029)
  pedido: string | null; // 0029
  contraparte_id: string | null;
  emitente_documento: string | null;
  emitente_nome: string;
  valor_total: number;
  valor_frete: number;
  nota_produto_id: string | null;
  remessa: string | null;
  origem: "xml" | "manual";
  arquivo_nome: string | null;
  observacoes: string | null;
  itens: LinhaNota[];
  lancamentos: string[];
  arquivos: { id: string; nome_arquivo: string }[]; // 0029
};

const centavos = (v: unknown) => Math.round(Number(v ?? 0) * 100);

// Notas com recebimento a partir da data (a tela mostra os últimos meses) e as que aguardam recebimento.
// null = a 0026 ainda não foi aplicada. versao0029: a 0029 já está no banco (arquivos, pedido, recebimento opcional).
export async function carregarNotas(empresaId: string, desde: string): Promise<{ notas: NotaCompra[]; versao0029: boolean } | null> {
  const supabase = await criarCliente();
  const consulta = (com0029: boolean) =>
    supabase
      .from("fin_estoque_notas")
      .select(
        (`*, itens:fin_estoque_notas_itens(*), lancamentos:fin_estoque_notas_lancamentos(lancamento_id)` +
          (com0029 ? ", arquivos:fin_notas_arquivos(id, nome_arquivo, enviado_em)" : "")) as "*",
      )
      .eq("empresa_id", empresaId)
      .or(`entrada.gte.${desde},entrada.is.null`)
      .order("entrada", { ascending: false, nullsFirst: true })
      .order("criado_em", { ascending: false });
  let versao0029 = true;
  let { data, error } = await consulta(true);
  if (error && !semTabela(error) && /fin_notas_arquivos/.test(error.message)) {
    versao0029 = false;
    ({ data, error } = await consulta(false));
  }
  if (semTabela(error)) return null;
  if (error) throw new Error(error.message);
  const notas = ((data ?? []) as Record<string, unknown>[]).map(({ itens, lancamentos, arquivos, ...n }) => ({
    ...(n as Omit<NotaCompra, "itens" | "lancamentos" | "arquivos">),
    pedido: (n.pedido as string | null | undefined) ?? null,
    arquivos: ((arquivos ?? []) as { id: string; nome_arquivo: string; enviado_em: string }[])
      .sort((a, b) => a.enviado_em.localeCompare(b.enviado_em))
      .map(({ id, nome_arquivo }) => ({ id, nome_arquivo })),
    valor_total: centavos(n.valor_total),
    valor_frete: centavos(n.valor_frete),
    itens: ((itens ?? []) as Record<string, unknown>[])
      .map((i) => ({
        ...(i as unknown as LinhaNota),
        quantidade: Number(i.quantidade),
        fator: Number(i.fator),
        valor: centavos(i.valor),
        servico: centavos(i.servico),
        frete: centavos(i.frete),
        custo: centavos(i.custo),
      }))
      .sort((a, b) => a.ordem - b.ordem),
    lancamentos: ((lancamentos ?? []) as { lancamento_id: string }[]).map((l) => l.lancamento_id),
  }));
  return { notas, versao0029 };
}

// Notas para escolher no lançamento (o boleto que paga a nota): as que aguardam recebimento e as recebidas a partir da
// data. Vazio antes da 0026.
export type NotaParaLancar = {
  id: string;
  tipo: "produto" | "servico";
  numero: string | null;
  pedido: string | null;
  emitente_nome: string;
  emissao: string | null;
  entrada: string | null;
  valor_total: number; // centavos
};
export async function carregarNotasParaLancar(empresaId: string, desde: string): Promise<NotaParaLancar[]> {
  const supabase = await criarCliente();
  const consulta = (com0029: boolean) =>
    supabase
      .from("fin_estoque_notas")
      .select(`id, tipo, numero, emitente_nome, emissao, entrada, valor_total${com0029 ? ", pedido" : ""}`)
      .eq("empresa_id", empresaId)
      .or(`entrada.gte.${desde},entrada.is.null`)
      .order("entrada", { ascending: false, nullsFirst: true })
      .limit(500);
  let { data, error } = await consulta(true);
  if (error && !semTabela(error) && /pedido/.test(error.message)) ({ data, error } = await consulta(false));
  if (error) return [];
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((n) => ({
    id: n.id as string,
    tipo: n.tipo as "produto" | "servico",
    numero: (n.numero as string | null) ?? null,
    pedido: (n.pedido as string | null | undefined) ?? null,
    emitente_nome: n.emitente_nome as string,
    emissao: (n.emissao as string | null) ?? null,
    entrada: (n.entrada as string | null) ?? null,
    valor_total: centavos(n.valor_total),
  }));
}

// A nota de cada lançamento (para mostrar na lista e abrir na edição). Lançamento pode pagar mais de uma nota.
export type NotaDoLancamento = {
  id: string;
  tipo: "produto" | "servico";
  numero: string | null;
  entrada: string | null;
  emitente_nome: string;
  valor_total: number;
  arquivos: { id: string; nome_arquivo: string }[]; // 0029
};
export async function carregarNotasDosLancamentos(empresaId: string, lancamentos: string[]): Promise<Map<string, NotaDoLancamento[]>> {
  const mapa = new Map<string, NotaDoLancamento[]>();
  if (!lancamentos.length) return mapa;
  const supabase = await criarCliente();
  let com0029 = true;
  for (let i = 0; i < lancamentos.length; i += 300) {
    const consulta = () =>
      supabase
        .from("fin_estoque_notas_lancamentos")
        .select(
          (`lancamento_id, nota:fin_estoque_notas(id, tipo, numero, entrada, emitente_nome, valor_total` +
            (com0029 ? ", arquivos:fin_notas_arquivos(id, nome_arquivo))" : ")")) as "*",
        )
        .eq("empresa_id", empresaId)
        .in("lancamento_id", lancamentos.slice(i, i + 300));
    let { data, error } = await consulta();
    if (error && com0029 && /fin_notas_arquivos/.test(error.message)) {
      com0029 = false;
      ({ data, error } = await consulta());
    }
    if (error) return mapa; // antes da 0026, ou sem permissão de ler as notas: a lista fica sem
    for (const x of (data ?? []) as unknown as { lancamento_id: string; nota: (NotaDoLancamento & { valor_total: unknown }) | null }[]) {
      if (x.nota)
        mapa.set(x.lancamento_id, [
          ...(mapa.get(x.lancamento_id) ?? []),
          { ...x.nota, valor_total: centavos(x.nota.valor_total), arquivos: x.nota.arquivos ?? [] },
        ]);
    }
  }
  return mapa;
}

export type DeParaNota = { fornecedor: string; chave: string; item_id: string | null; fator: number; ignorar: boolean };

export async function carregarDePara(empresaId: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase.from("fin_estoque_depara").select("fornecedor, chave, item_id, fator, ignorar").eq("empresa_id", empresaId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((d) => ({ ...d, fator: Number(d.fator) })) as DeParaNota[];
}

// Pagamentos (saídas não canceladas) com competência ou vencimento a partir da data, para ligar à nota.
export type SaidaParaLigar = {
  id: string;
  descricao: string | null;
  documento: string | null;
  contraparte_id: string | null;
  valor: number; // centavos
  competencia: string;
  vencimento: string | null;
  situacao: string;
};
export async function carregarSaidasParaLigar(empresaId: string, desde: string) {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_lancamentos")
    .select("id, descricao, documento, contraparte_id, valor_total, data_competencia, data_vencimento, situacao")
    .eq("empresa_id", empresaId)
    .eq("direcao", "saida")
    .neq("situacao", "cancelado")
    .gte("data_competencia", desde)
    .order("data_competencia", { ascending: false })
    .limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => ({
    id: l.id,
    descricao: l.descricao,
    documento: l.documento,
    contraparte_id: l.contraparte_id,
    valor: centavos(l.valor_total),
    competencia: l.data_competencia,
    vencimento: l.data_vencimento,
    situacao: l.situacao,
  })) as SaidaParaLigar[];
}

// ---------------------------------------------------------------------------
// Perdas de estoque (0027). null = a migração ainda não foi aplicada.
// ---------------------------------------------------------------------------

export async function carregarPerdas(empresaId: string, inicio: string, fim: string): Promise<Perda[] | null> {
  const supabase = await criarCliente();
  const { data, error } = await supabase
    .from("fin_estoque_perdas")
    .select("*") // com a 0028 vêm também produto_id, produto_quantidade e grupo
    .eq("empresa_id", empresaId)
    .gte("data", inicio)
    .lte("data", fim)
    .order("data", { ascending: false })
    .order("criado_em", { ascending: false });
  if (semTabela(error)) return null;
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => ({
    ...p,
    quantidade: Number(p.quantidade),
    custo_unitario: numeroOuNulo(p.custo_unitario),
    ...("produto_quantidade" in p ? { produto_quantidade: numeroOuNulo(p.produto_quantidade) } : {}),
  })) as Perda[];
}

// A perda de produto pronto só aparece depois da 0028 (colunas novas em fin_estoque_perdas).
export async function temPerdaDeProduto(empresaId: string) {
  const supabase = await criarCliente();
  const { error } = await supabase.from("fin_estoque_perdas").select("grupo", { head: true, count: "exact" }).eq("empresa_id", empresaId).limit(1);
  return !error;
}

// Quantos itens esperam ação em cada aba (a bolinha vermelha do menu). Tabela que ainda não existe conta zero.
async function contar(consulta: PromiseLike<{ count: number | null; error: { code?: string; message: string } | null }>) {
  const { count, error } = await consulta;
  if (error) {
    if (semTabela(error) || /entrada|situacao/.test(error.message)) return 0;
    throw new Error(error.message);
  }
  return count ?? 0;
}

// Notas que chegaram (por e-mail ou cadastradas) e ainda esperam o "Recebi".
export async function contarNotasAguardando(empresaId: string) {
  const supabase = await criarCliente();
  return contar(supabase.from("fin_estoque_notas").select("id", { count: "exact", head: true }).eq("empresa_id", empresaId).is("entrada", null));
}

// Movimentações de extrato ainda não conciliadas nem ignoradas.
export async function contarMovimentosPendentes(empresaId: string) {
  const supabase = await criarCliente();
  return contar(
    supabase.from("fin_extrato_movimentos").select("id", { count: "exact", head: true }).eq("empresa_id", empresaId).eq("situacao", "pendente"),
  );
}
