"use client";

import { FileUp, Paperclip, PenLine, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, useState, useTransition, type ReactNode } from "react";
import { guardarArquivoNota } from "@/components/arquivo-nota";
import { avisar } from "@/components/avisos";
import { EntradaMoeda } from "@/components/entrada-moeda";
import { Botao, Campo, Entrada, Selecao, classeBotao, classeInput, cx } from "@/components/ui";
import { referenciaDaCompra } from "@/lib/financeiro/cartao";
import { chaveNome, fatorMedida, menorUnidade } from "@/lib/financeiro/estoque";
import {
  chaveItemNota,
  conferirNota,
  custosDosItens,
  lerNotaFiscal,
  raizCnpj,
  servicoEstimado,
  type FinanceiroNota,
  type NotaEnviada,
  type NotaLida,
} from "@/lib/financeiro/notas";
import { ACEITA_NOTA } from "@/lib/financeiro/arquivos-nota";
import { carregarPdfJs, paginasDoPdf } from "@/lib/financeiro/ler-pdf";
import { lerNotaPdf } from "@/lib/financeiro/notas-pdf";
import { somarMeses } from "@/lib/financeiro/periodo";
import { moedaParaCampo } from "@/lib/moeda";
import { lerNumeroBR, paraCampoBR } from "@/lib/numeros";
import { salvarNota } from "@/server/estoque";
import { Avisos } from "./importar-estoque";

// Tipos que a aba manda para o editor (só o que ele usa).
export type InsumoNota = { id: string; nome: string; unidade: string };
export type DeParaNotaCliente = { fornecedor: string; chave: string; item_id: string | null; fator: number; ignorar: boolean };
export type ContraparteNota = { id: string; nome: string; documento: string | null; parte_nfe: number | null };
export type OpcaoNota = { valor: string; rotulo: string };
export type CartaoNota = OpcaoNota & { dia_fechamento: number; dia_vencimento: number };
export type SaidaNota = {
  id: string;
  descricao: string | null;
  documento: string | null;
  contraparte_id: string | null;
  valor: number;
  competencia: string;
  vencimento: string | null;
  situacao: string;
  ligada: boolean; // já ligada a outra nota
};
export type NotaProdutoRef = { id: string; numero: string | null; emitente_nome: string; emitente_documento: string | null; entrada: string | null };
// Nota já gravada, para editar.
export type NotaGravada = Omit<NotaEnviada, "itens" | "financeiro"> & {
  id: string;
  itens: { codigo: string | null; descricao: string; unidade: string | null; quantidade: number; valor: number; item_id: string | null; fator: number }[];
  lancamentos: string[];
};

type Contexto = {
  empresaId: string;
  estoque: boolean; // controle de estoque ligado: itens viram insumos e custo médio
  versao0029: boolean; // a 0029 está no banco: recebimento opcional, pedido e arquivos
  hoje: string;
  insumos: InsumoNota[];
  depara: DeParaNotaCliente[];
  contrapartes: ContraparteNota[];
  contas: OpcaoNota[];
  contaPadrao: string;
  caixas: OpcaoNota[];
  cartoes: CartaoNota[];
  saidas: SaidaNota[];
  notasProduto: NotaProdutoRef[];
};

const DadosNotas = createContext<Contexto | null>(null);
export function ContextoNotas({ valor, children }: { valor: Contexto; children: ReactNode }) {
  return <DadosNotas.Provider value={valor}>{children}</DadosNotas.Provider>;
}

type ItemForm = {
  k: number;
  codigo: string | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  valor: string; // moeda mascarada
  insumo: string; // nome do insumo (existente ou novo)
  unidadeNova: string; // unidade do insumo novo
  ignorar: boolean;
  fator: string;
};
type VencForm = { k: number; vencimento: string; valor: string };
type Form = {
  id: string | null;
  tipo: "produto" | "servico";
  chave: string | null;
  numero: string;
  serie: string | null;
  emissao: string;
  recebida: boolean; // falso = aguardando recebimento (0029)
  entrada: string; // data do recebimento
  pedido: string;
  emitente_documento: string;
  emitente_nome: string;
  contraparte_id: string;
  total: string;
  frete: string;
  remessa: string;
  nota_produto_id: string;
  notaReferida: string | null;
  origem: "xml" | "pdf" | "manual"; // do PDF: itens lidos linha a linha, então ficam editáveis como na nota à mão
  arquivo: string | null;
  arquivos: File[]; // guardados na nota depois de gravar (0029)
  informacoes: string | null;
  observacoes: string;
  avisos: string[];
  itens: ItemForm[];
  modo: FinanceiroNota["modo"];
  conta_id: string;
  caixa_id: string;
  cartao_id: string;
  data_compra: string; // no cartão: decide a fatura
  parcelas: string;
  primeira_fatura: string; // AAAA-MM; vazio = automática, pelo dia de fechamento
  vencimentos: VencForm[];
  ligar: string[];
  temLancamentos: boolean;
};

let proximaChave = 1;
const k = () => proximaChave++;
const real = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const custoUn = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 6 });
const dataBR = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "");
const NAO_INSUMO = "Não é insumo";

// Nota em KG e insumo em g: 1 KG = 1000 g. Quando não converte, 1, para a pessoa informar.
const fatorInicial = (daNota: string | null | undefined, doInsumo?: string) => fatorMedida(daNota, doInsumo ?? menorUnidade(daNota ?? "")) ?? 1;

function centavosDe(texto: string): number | null {
  const l = lerNumeroBR(texto);
  return l.estado === "valido" ? Math.round(l.valor * 100) : l.estado === "vazio" ? 0 : null;
}
const numeroDe = (texto: string) => {
  const l = lerNumeroBR(texto);
  return l.estado === "valido" ? l.valor : NaN;
};

// Lançamentos que parecem pagar a nota: mesmo fornecedor, valor igual (até 1%) ou o número da nota no documento.
function candidatos(f: Form, ctx: Contexto) {
  const total = centavosDe(f.total) ?? 0;
  const pontos = (s: SaidaNota) =>
    (f.contraparte_id && s.contraparte_id === f.contraparte_id ? 2 : 0) +
    (total && Math.abs(s.valor - total) <= Math.max(100, total * 0.01) ? 2 : 0) +
    (f.numero && `${s.documento ?? ""} ${s.descricao ?? ""}`.includes(f.numero) ? 3 : 0);
  return ctx.saidas
    .map((s) => ({ s, p: pontos(s) }))
    .filter((x) => x.p > 0 || f.ligar.includes(x.s.id))
    .sort((a, b) => b.p - a.p || Math.abs(Date.parse(a.s.competencia) - Date.parse(f.entrada || f.emissao)) - Math.abs(Date.parse(b.s.competencia) - Date.parse(f.entrada || f.emissao)))
    .slice(0, 12)
    .map((x) => x.s);
}

function acharContraparte(ctx: Contexto, documento: string | null, nome: string) {
  const d = (documento ?? "").replace(/\D/g, "");
  return (
    (d && ctx.contrapartes.find((c) => c.documento === d)) ||
    (d.length === 14 && ctx.contrapartes.find((c) => c.documento?.length === 14 && raizCnpj(c.documento) === raizCnpj(d))) ||
    ctx.contrapartes.find((c) => chaveNome(c.nome) === chaveNome(nome)) ||
    null
  );
}

// Nota lida do XML → formulário, com o de-para e os lançamentos que parecem pagá-la.
// O nº do pedido costuma vir no texto da nota ("PEDIDO 143713").
const pedidoDoTexto = (t: string | null) => /PEDIDO\W{0,3}(?:N[º°O.]*\s*)?(\d{3,})/i.exec(t ?? "")?.[1] ?? "";

function formDaNota(n: NotaLida, arquivo: File, ctx: Contexto, origem: "xml" | "pdf" = "xml"): Form {
  const raiz = raizCnpj(n.emitente.documento);
  const porId = new Map(ctx.insumos.map((i) => [i.id, i]));
  const porNome = new Map(ctx.insumos.map((i) => [chaveNome(i.nome), i]));
  const contraparte = acharContraparte(ctx, n.emitente.documento, n.emitente.nome);
  const entrada = n.saida ?? n.emissao ?? "";
  const f: Form = {
    id: null,
    tipo: n.tipo,
    chave: n.chave,
    numero: n.numero ?? "",
    serie: n.serie,
    emissao: n.emissao ?? "",
    // Com a 0029, a nota importada fica aguardando o recebimento (a data de saída da nota é só uma sugestão).
    recebida: !ctx.versao0029,
    entrada,
    pedido: pedidoDoTexto(n.informacoes),
    emitente_documento: n.emitente.documento ?? "",
    emitente_nome: n.emitente.nome,
    contraparte_id: contraparte?.id ?? "",
    total: moedaParaCampo(n.valorTotal / 100),
    frete: moedaParaCampo(n.frete / 100),
    remessa: "",
    nota_produto_id: "",
    notaReferida: n.notaReferida,
    origem,
    arquivo: arquivo.name,
    arquivos: ctx.versao0029 ? [arquivo] : [],
    informacoes: n.informacoes,
    observacoes: "",
    avisos: n.avisos,
    itens: n.itens.map((i) => {
      const dp = ctx.estoque ? ctx.depara.find((d) => d.fornecedor === raiz && d.chave === chaveItemNota(i)) : undefined;
      const insumo = !ctx.estoque ? undefined : dp?.item_id ? porId.get(dp.item_id) : porNome.get(chaveNome(i.descricao));
      return {
        k: k(),
        codigo: i.codigo,
        descricao: i.descricao,
        unidade: i.unidade ?? "",
        quantidade: paraCampoBR(i.quantidade),
        valor: moedaParaCampo(i.valor / 100),
        insumo: insumo?.nome ?? "",
        unidadeNova: menorUnidade((i.unidade ?? "un").toLowerCase()),
        ignorar: !ctx.estoque || !!dp?.ignorar,
        fator: paraCampoBR(dp && !dp.ignorar ? dp.fator : fatorInicial(i.unidade, insumo?.unidade)),
      };
    }),
    modo: "criar",
    conta_id: ctx.contaPadrao,
    caixa_id: ctx.caixas[0]?.valor ?? "",
    cartao_id: ctx.cartoes.length === 1 ? ctx.cartoes[0].valor : "",
    data_compra: "",
    parcelas: "1",
    primeira_fatura: "",
    vencimentos: n.duplicatas.map((d) => ({ k: k(), vencimento: d.vencimento, valor: moedaParaCampo(d.valor / 100) })),
    ligar: [],
    temLancamentos: false,
  };
  if (!f.vencimentos.length) f.vencimentos = [{ k: k(), vencimento: "", valor: f.total }];
  // NFS-e: a NF-e citada no texto, do mesmo fornecedor (pela raiz do CNPJ).
  if (n.tipo === "servico" && n.notaReferida) {
    const ref = ctx.notasProduto.find((p) => p.numero && String(Number(p.numero)) === n.notaReferida && (!raiz || raizCnpj(p.emitente_documento) === raiz));
    if (ref) {
      f.nota_produto_id = ref.id;
      if (ref.entrada) {
        f.entrada = ref.entrada;
        f.recebida = true;
      }
    }
  }
  // Já existe um lançamento que paga a nota (ex.: as compras de outubro lançadas antes): ligar em vez de criar outro.
  const provaveis = candidatos(f, ctx).filter((s) => !s.ligada && Math.abs(s.valor - n.valorTotal) <= 1);
  const mesmo = provaveis.find((s) => s.contraparte_id && s.contraparte_id === f.contraparte_id) ?? (provaveis.length === 1 ? provaveis[0] : undefined);
  if (mesmo) {
    f.modo = "ligar";
    f.ligar = [mesmo.id];
  }
  return f;
}

function formVazio(ctx: Contexto): Form {
  return {
    id: null,
    tipo: "produto",
    chave: null,
    numero: "",
    serie: null,
    emissao: "",
    recebida: !ctx.versao0029,
    entrada: "",
    pedido: "",
    emitente_documento: "",
    emitente_nome: "",
    contraparte_id: "",
    total: "",
    frete: "",
    remessa: "",
    nota_produto_id: "",
    notaReferida: null,
    origem: "manual",
    arquivo: null,
    arquivos: [],
    informacoes: null,
    observacoes: "",
    avisos: [],
    itens: ctx.estoque ? [itemVazio()] : [],
    modo: "criar",
    conta_id: ctx.contaPadrao,
    caixa_id: ctx.caixas[0]?.valor ?? "",
    cartao_id: ctx.cartoes.length === 1 ? ctx.cartoes[0].valor : "",
    data_compra: "",
    parcelas: "1",
    primeira_fatura: "",
    vencimentos: [{ k: k(), vencimento: "", valor: "" }],
    ligar: [],
    temLancamentos: false,
  };
}
const itemVazio = (): ItemForm => ({ k: k(), codigo: null, descricao: "", unidade: "", quantidade: "", valor: "", insumo: "", unidadeNova: "un", ignorar: false, fator: "1" });

function formDaGravada(n: NotaGravada, ctx: Contexto): Form {
  const porId = new Map(ctx.insumos.map((i) => [i.id, i]));
  return {
    ...formVazio(ctx),
    id: n.id,
    tipo: n.tipo,
    chave: n.chave,
    numero: n.numero ?? "",
    serie: n.serie,
    emissao: n.emissao ?? "",
    recebida: !!n.entrada,
    entrada: n.entrada ?? "",
    pedido: n.pedido ?? "",
    emitente_documento: n.emitente_documento ?? "",
    emitente_nome: n.emitente_nome,
    contraparte_id: n.contraparte_id ?? "",
    total: moedaParaCampo(n.valor_total / 100),
    frete: moedaParaCampo(n.valor_frete / 100),
    remessa: n.remessa ?? "",
    nota_produto_id: n.nota_produto_id ?? "",
    origem: n.origem === "xml" && /\.pdf$/i.test(n.arquivo_nome ?? "") ? "pdf" : n.origem,
    arquivo: n.arquivo_nome,
    informacoes: n.informacoes,
    observacoes: n.observacoes ?? "",
    itens: n.itens.map((i) => ({
      k: k(),
      codigo: i.codigo,
      descricao: i.descricao,
      unidade: i.unidade ?? "",
      quantidade: paraCampoBR(i.quantidade),
      valor: moedaParaCampo(i.valor / 100),
      insumo: i.item_id ? (porId.get(i.item_id)?.nome ?? "") : "",
      unidadeNova: menorUnidade((i.unidade ?? "un").toLowerCase()),
      ignorar: !i.item_id,
      fator: paraCampoBR(i.fator),
    })),
    modo: "manter",
    ligar: n.lancamentos,
    temLancamentos: n.lancamentos.length > 0,
  };
}

// Formulário → o que vai para o servidor. Devolve o motivo quando falta algo.
function montar(f: Form, ctx: Contexto): NotaEnviada | string {
  const porNome = new Map(ctx.insumos.map((i) => [chaveNome(i.nome), i]));
  const total = centavosDe(f.total);
  const frete = centavosDe(f.frete);
  if (total === null) return "Valor total inválido.";
  if (frete === null) return "Frete inválido.";
  if (f.recebida && !f.entrada) return "Informe a data em que a mercadoria chegou (ou marque que ainda aguarda).";
  const itens: NotaEnviada["itens"] = [];
  if (f.tipo === "produto") {
    for (const i of f.itens) {
      if (!i.descricao.trim() && !i.quantidade.trim() && !i.valor.trim()) continue;
      const valor = centavosDe(i.valor);
      if (valor === null) return `Valor inválido em ${i.descricao || "um item"}.`;
      const nome = ctx.estoque ? i.insumo.trim() : "";
      const ignorar = i.ignorar || !ctx.estoque;
      if (!ignorar && !nome) return `Escolha o insumo de "${i.descricao}" ou marque que não é insumo.`;
      const existente = nome ? porNome.get(chaveNome(nome)) : undefined;
      itens.push({
        codigo: i.codigo,
        descricao: i.descricao.trim(),
        unidade: i.unidade.trim() || null,
        quantidade: numeroDe(i.quantidade),
        valor,
        item_id: ignorar ? null : (existente?.id ?? null),
        fator: ignorar ? 1 : numeroDe(i.fator),
        criar_insumo: !ignorar && !existente ? { nome, unidade: i.unidadeNova.trim() || "un" } : null,
      });
    }
  }
  let financeiro: FinanceiroNota;
  if (f.modo === "criar") {
    const duplicatas = [];
    for (const v of f.vencimentos) {
      const valor = centavosDe(v.valor);
      if (valor === null) return "Valor de vencimento inválido.";
      duplicatas.push({ numero: null, vencimento: v.vencimento, valor });
    }
    financeiro = { modo: "criar", conta_caixa_id: f.caixa_id, conta_id: f.conta_id, duplicatas };
  } else if (f.modo === "cartao") {
    financeiro = {
      modo: "cartao",
      cartao_id: f.cartao_id,
      conta_id: f.conta_id,
      data_compra: f.data_compra || f.emissao || f.entrada || ctx.hoje,
      parcelas: Number(f.parcelas),
      primeira_fatura: f.primeira_fatura || null,
    };
  } else if (f.modo === "ligar") financeiro = { modo: "ligar", lancamentos: f.ligar };
  else financeiro = { modo: f.modo };
  const nota: NotaEnviada = {
    tipo: f.tipo,
    chave: f.chave,
    numero: f.numero.trim() || null,
    serie: f.serie,
    emissao: f.emissao || null,
    entrada: f.recebida ? f.entrada : null,
    pedido: f.pedido.trim() || null,
    contraparte_id: f.contraparte_id || null,
    emitente_documento: f.emitente_documento.replace(/\D/g, "") || null,
    emitente_nome: f.emitente_nome.trim() || ctx.contrapartes.find((c) => c.id === f.contraparte_id)?.nome || "",
    valor_total: total,
    valor_frete: f.tipo === "produto" ? frete : 0,
    nota_produto_id: f.tipo === "servico" ? f.nota_produto_id || null : null,
    remessa: f.tipo === "produto" ? f.remessa.trim() || null : null,
    origem: f.origem === "manual" ? "manual" : "xml", // nota de PDF grava como importada de arquivo
    arquivo_nome: f.arquivo,
    informacoes: f.informacoes,
    observacoes: f.observacoes.trim() || null,
    itens,
    financeiro,
  };
  return conferirNota(nota) ?? nota;
}

// ---------------------------------------------------------------------------

type Modo = { tipo: "xml" } | { tipo: "manual" } | { tipo: "editar"; nota: NotaGravada };

export function EditorNotas({ modo }: { modo: Modo }) {
  const ctx = useContext(DadosNotas)!;
  const dialogo = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [fila, setFila] = useState<Form[]>([]);
  const [lidas, setLidas] = useState<{ total: number; erros: string[] }>({ total: 0, erros: [] });
  const [gravadas, setGravadas] = useState<NotaProdutoRef[]>([]);
  const [erro, setErro] = useState<string>();
  const [chaveArquivo, setChaveArquivo] = useState(0);
  const [ocupado, iniciar] = useTransition();
  const f = fila[0];
  const contexto: Contexto = { ...ctx, notasProduto: [...gravadas, ...ctx.notasProduto] };

  function abrir() {
    setErro(undefined);
    setGravadas([]);
    setLidas({ total: 0, erros: [] });
    setChaveArquivo((c) => c + 1);
    setFila(modo.tipo === "manual" ? [formVazio(ctx)] : modo.tipo === "editar" ? [formDaGravada(modo.nota, ctx)] : []);
    dialogo.current?.showModal();
  }

  async function ler(arquivos: FileList | null) {
    setErro(undefined);
    const erros: string[] = [];
    const notas: Form[] = [];
    for (const a of Array.from(arquivos ?? []).slice(0, 30)) {
      if (a.size > 5 * 1024 * 1024) {
        erros.push(`${a.name}: arquivo grande demais.`);
        continue;
      }
      const pdf = a.type === "application/pdf" || /\.pdf$/i.test(a.name);
      try {
        const lida = pdf ? lerNotaPdf(await paginasDoPdf(await carregarPdfJs(), await a.arrayBuffer())) : lerNotaFiscal(await a.text());
        if ("erro" in lida) erros.push(`${a.name}: ${lida.erro}`);
        else notas.push(formDaNota(lida, a, contexto, pdf ? "pdf" : "xml"));
      } catch {
        erros.push(`${a.name}: não consegui abrir o ${pdf ? "PDF (arquivo com senha ou danificado?)" : "arquivo"}.`);
      }
    }
    // Produtos antes dos serviços: a NFS-e se liga à NF-e gravada logo antes.
    notas.sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === "produto" ? -1 : 1));
    setLidas({ total: notas.length, erros });
    setFila(notas);
  }

  const mudar = (m: Partial<Form>) => setFila((fs) => [{ ...fs[0], ...m }, ...fs.slice(1)]);
  const mudarItem = (chave: number, m: Partial<ItemForm>) => mudar({ itens: f.itens.map((i) => (i.k === chave ? { ...i, ...m } : i)) });
  const pular = () => setFila((fs) => fs.slice(1));

  function gravar() {
    setErro(undefined);
    const nota = montar(f, contexto);
    if (typeof nota === "string") return setErro(nota);
    iniciar(async () => {
      const r = await salvarNota(ctx.empresaId, f.id, nota);
      if ("erro" in r) return setErro(r.erro);
      avisar(f.id ? "Nota salva" : `Nota ${nota.numero ?? ""} lançada`);
      // Os arquivos vão depois de a nota existir (a pasta é a da nota). Falhar aqui não desfaz a nota: dá para anexar na lista.
      for (const a of f.arquivos) {
        const falha = await guardarArquivoNota(ctx.empresaId, r.id, a);
        if (falha) avisar(`${a.name}: ${falha} A nota foi gravada; anexe o arquivo pela lista.`, "erro");
      }
      if (nota.tipo === "produto") {
        setGravadas((g) => [{ id: r.id, numero: nota.numero, emitente_nome: nota.emitente_nome, emitente_documento: nota.emitente_documento, entrada: nota.entrada }, ...g]);
        // A NFS-e que cita esta nota, mais adiante na fila, já se liga a ela.
        setFila((fs) =>
          fs.slice(1).map((x) =>
            x.tipo === "servico" && !x.nota_produto_id && x.notaReferida && nota.numero && String(Number(nota.numero)) === x.notaReferida
              ? { ...x, nota_produto_id: r.id, ...(nota.entrada && !x.recebida ? { entrada: nota.entrada, recebida: true } : {}) }
              : x,
          ),
        );
      } else pular();
      router.refresh();
      if (fila.length <= 1) dialogo.current?.close();
    });
  }

  const titulo = modo.tipo === "editar" ? "Editar nota" : modo.tipo === "manual" ? "Lançar nota à mão" : "Importar notas (XML ou PDF)";
  return (
    <>
      {modo.tipo === "editar" ? (
        <button type="button" onClick={abrir} className={classeBotao("secundario", true)}>
          Editar
        </button>
      ) : (
        <button type="button" onClick={abrir} className={classeBotao(modo.tipo === "xml" ? "primario" : "secundario", true)}>
          {modo.tipo === "xml" ? <FileUp className="size-4" /> : <PenLine className="size-4" />}
          {modo.tipo === "xml" ? "Importar XML ou PDF" : "Lançar à mão"}
        </button>
      )}
      <dialog
        ref={dialogo}
        className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-3xl whitespace-normal bg-superficie p-0 text-left shadow-xl"
        onClick={(e) => e.target === dialogo.current && !ocupado && dialogo.current?.close()}
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">
              {titulo}
              {modo.tipo === "xml" && lidas.total > 1 && f && <span className="ml-2 text-sm font-normal text-slate-500">nota {lidas.total - fila.length + 1} de {lidas.total}</span>}
            </h2>
            <button type="button" onClick={() => dialogo.current?.close()} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Fechar">
              ✕
            </button>
          </div>
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm">
            {modo.tipo === "xml" && (
              <div className="space-y-2">
                <input
                  key={chaveArquivo}
                  type="file"
                  multiple
                  accept=".xml,.pdf,text/xml,application/xml,application/pdf"
                  onChange={(e) => ler(e.target.files)}
                  className="block w-full text-sm text-slate-700 file:mr-3 file:rounded-lg file:border file:border-slate-200 file:bg-superficie file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
                />
                <p className="text-xs text-slate-500">
                  Selecione um ou mais arquivos da NF-e (produtos) e da NFS-e (serviço): o XML, ou o PDF quando não tiver o XML. Cada nota é conferida
                  aqui antes de gravar. O PDF precisa ser o original, em que dá para selecionar o texto; nota escaneada ou foto, use{" "}
                  <strong>Lançar à mão</strong>.
                </p>
                <Avisos titulo="Arquivos não lidos" linhas={lidas.erros} />
                {lidas.total > 0 && !f && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">Todas as notas foram conferidas.</p>}
              </div>
            )}
            {f && <FormNota f={f} ctx={contexto} mudar={mudar} mudarItem={mudarItem} />}
            {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{erro}</p>}
          </div>
          <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-4">
            {modo.tipo === "xml" && fila.length > 1 && (
              <button type="button" onClick={pular} disabled={ocupado} className={classeBotao("secundario")}>
                Pular esta nota
              </button>
            )}
            <button type="button" onClick={() => dialogo.current?.close()} className={classeBotao("secundario")}>
              {f ? "Cancelar" : "Fechar"}
            </button>
            {f && (
              <Botao type="button" onClick={gravar} disabled={ocupado}>
                {ocupado ? "Gravando..." : fila.length > 1 ? "Gravar e ir para a próxima" : "Gravar nota"}
              </Botao>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}

function FormNota({ f, ctx, mudar, mudarItem }: { f: Form; ctx: Contexto; mudar: (m: Partial<Form>) => void; mudarItem: (k: number, m: Partial<ItemForm>) => void }) {
  const porNome = new Map(ctx.insumos.map((i) => [chaveNome(i.nome), i]));
  const lista = `insumos-nota-${f.chave ?? "manual"}`;
  const total = centavosDe(f.total) ?? 0;
  const frete = centavosDe(f.frete) ?? 0;
  const valores = f.itens.map((i) => centavosDe(i.valor) ?? 0);
  const somaItens = valores.reduce((s, v) => s + v, 0);
  const estimado = servicoEstimado(somaItens, ctx.contrapartes.find((c) => c.id === f.contraparte_id)?.parte_nfe);
  const custos = custosDosItens(valores.map((valor) => ({ valor })), estimado, frete);
  const diferenca = total - somaItens - frete;
  const somaVenc = f.vencimentos.reduce((s, v) => s + (centavosDe(v.valor) ?? 0), 0);
  const cands = candidatos(f, ctx);
  const servicoLigado = f.tipo === "servico" && f.nota_produto_id ? ctx.notasProduto.find((p) => p.id === f.nota_produto_id) : null;
  const opcoesProduto = ctx.notasProduto.slice(0, 60).map((p) => ({ valor: p.id, rotulo: `NF ${p.numero ?? "s/n"} · ${p.emitente_nome} · ${p.entrada ? dataBR(p.entrada) : "aguardando"}` }));

  return (
    <div className="space-y-5">
      <Avisos titulo="Confira antes de gravar" linhas={f.avisos} />

      {/* Cabeçalho */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {f.origem === "manual" && !f.id ? (
            <Selecao
              value={f.tipo}
              onChange={(e) => mudar({ tipo: e.target.value as Form["tipo"] })}
              opcoes={[
                { valor: "produto", rotulo: "NF-e de produtos" },
                { valor: "servico", rotulo: "NFS-e (serviço)" },
              ]}
              className="w-auto"
              aria-label="Tipo de nota"
            />
          ) : (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{f.tipo === "produto" ? "NF-e de produtos" : "NFS-e (serviço)"}</span>
          )}
          {f.arquivo && <span className="truncate text-xs text-slate-500">{f.arquivo}</span>}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Campo rotulo="Número">
            <Entrada value={f.numero} onChange={(e) => mudar({ numero: e.target.value })} />
          </Campo>
          <Campo rotulo="Emissão">
            <Entrada type="date" value={f.emissao} onChange={(e) => mudar({ emissao: e.target.value })} />
          </Campo>
          {ctx.versao0029 && (
            <Campo rotulo="Nº do pedido" dica="Para achar a nota pelo pedido.">
              <Entrada value={f.pedido} onChange={(e) => mudar({ pedido: e.target.value })} placeholder="Opcional" />
            </Campo>
          )}
        </div>
        <Recebimento f={f} ctx={ctx} mudar={mudar} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Campo rotulo="Fornecedor" dica={f.emitente_documento ? `CNPJ ${f.emitente_documento}` : undefined}>
            <Selecao
              value={f.contraparte_id}
              onChange={(e) => mudar({ contraparte_id: e.target.value })}
              vazio={f.emitente_nome ? `Cadastrar novo: ${f.emitente_nome}` : "Cadastrar novo (digite abaixo)"}
              opcoes={ctx.contrapartes.map((c) => ({ valor: c.id, rotulo: c.nome }))}
            />
          </Campo>
          {!f.contraparte_id ? (
            <Campo rotulo="Nome do fornecedor novo">
              <Entrada value={f.emitente_nome} onChange={(e) => mudar({ emitente_nome: e.target.value })} />
            </Campo>
          ) : (
            <Campo rotulo="Valor total da nota">
              <EntradaMoeda value={f.total} onChange={(total) => mudar({ total })} />
            </Campo>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {!f.contraparte_id && (
            <Campo rotulo="Valor total da nota">
              <EntradaMoeda value={f.total} onChange={(total) => mudar({ total })} />
            </Campo>
          )}
          {f.tipo === "produto" && (
            <>
              <Campo rotulo="Frete (dentro do total)">
                <EntradaMoeda value={f.frete} onChange={(frete) => mudar({ frete })} />
              </Campo>
              <Campo rotulo="Remessa" dica="Notas da mesma entrega com o mesmo nome dividem o frete.">
                <Entrada value={f.remessa} onChange={(e) => mudar({ remessa: e.target.value })} placeholder="Ex.: pedido 143713" />
              </Campo>
            </>
          )}
        </div>
        {f.tipo === "servico" && (
          <Campo
            rotulo="NF-e de produtos desta nota de serviço"
            dica={
              servicoLigado
                ? "O valor desta nota é rateado entre os itens da NF-e, na proporção do valor de cada um, e entra no custo dos insumos."
                : f.notaReferida
                  ? `O texto da nota cita a NF ${f.notaReferida}, que ainda não foi lançada. Lance a NF-e antes, ou grave sem ligar e ligue depois.`
                  : "Sem NF-e ligada, o valor do serviço não entra no custo dos insumos."
            }
          >
            <Selecao value={f.nota_produto_id} onChange={(e) => mudar({ nota_produto_id: e.target.value })} vazio="Nenhuma" opcoes={opcoesProduto} />
          </Campo>
        )}
      </section>

      {/* Itens: sem o estoque ligado, ficam só como registro do que veio */}
      {f.tipo === "produto" && !ctx.estoque && <ItensRegistro f={f} mudar={mudar} mudarItem={mudarItem} total={total} frete={frete} />}
      {f.tipo === "produto" && ctx.estoque && (
        <section className="space-y-2">
          <h3 className="font-semibold text-slate-900">Itens</h3>
          <p className="text-xs text-slate-500">
            Ligue cada item ao insumo do estoque e diga quanto vem em 1 unidade da nota (ex.: 1 KG = 1000 g; 1 CX = 12 un). Digite um nome novo para criar o insumo. O
            Axis lembra a escolha para as próximas notas deste fornecedor.{ctx.versao0029 && " Compra que não é de estoque pode ficar sem itens."}
          </p>
          <datalist id={lista}>
            {ctx.insumos.map((i) => (
              <option key={i.id} value={i.nome} />
            ))}
          </datalist>
          <div className="space-y-3">
            {f.itens.map((i, idx) => {
              const insumo = porNome.get(chaveNome(i.insumo));
              const novo = !i.ignorar && i.insumo.trim() !== "" && !insumo;
              const unidadeInsumo = insumo?.unidade ?? (i.unidadeNova || "un");
              const q = numeroDe(i.quantidade) * numeroDe(i.fator);
              const unit = q > 0 && !i.ignorar ? custos[idx].custo / 100 / q : null;
              return (
                <div key={i.k} className="rounded-lg border border-slate-200 p-3">
                  <div className="grid grid-cols-[1fr_4.5rem_1.4fr_2rem] gap-2 sm:grid-cols-[1fr_6rem_5rem_8rem_2rem]">
                    {f.origem !== "xml" ? (
                      <input value={i.descricao} onChange={(e) => mudarItem(i.k, { descricao: e.target.value })} placeholder="Descrição na nota" aria-label="Descrição" className={cx(classeInput, "col-span-4 sm:col-span-1")} />
                    ) : (
                      <p className="col-span-4 self-center font-medium text-slate-800 sm:col-span-1">
                        {i.descricao}
                        {i.codigo && <span className="ml-1 text-xs font-normal text-slate-400">cód. {i.codigo}</span>}
                      </p>
                    )}
                    <input value={i.quantidade} onChange={(e) => mudarItem(i.k, { quantidade: e.target.value })} inputMode="decimal" placeholder="Quant." aria-label="Quantidade" className={cx(classeInput, "text-right tabular-nums")} />
                    <input value={i.unidade} onChange={(e) => mudarItem(i.k, { unidade: e.target.value })} placeholder="Unid." aria-label="Unidade na nota" className={classeInput} />
                    <EntradaMoeda value={i.valor} onChange={(valor) => mudarItem(i.k, { valor })} aria-label="Valor do item" />
                    {f.origem !== "xml" ? (
                      <button
                        type="button"
                        onClick={() => mudar({ itens: f.itens.filter((x) => x.k !== i.k) })}
                        aria-label="Apagar item"
                        className="flex items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-red-600"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                  <div className="mt-2 grid items-center gap-2 sm:grid-cols-[1fr_auto]">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={i.ignorar ? NAO_INSUMO : i.insumo}
                        disabled={i.ignorar}
                        onChange={(e) => {
                          const escolhido = porNome.get(chaveNome(e.target.value));
                          const f = escolhido && fatorMedida(i.unidade, escolhido.unidade);
                          mudarItem(i.k, { insumo: e.target.value, ...(f ? { fator: paraCampoBR(f) } : {}) });
                        }}
                        list={lista}
                        placeholder="Insumo do estoque"
                        aria-label="Insumo"
                        className={cx(classeInput, "w-auto min-w-0 flex-1 basis-48", !i.ignorar && !i.insumo && "border-amber-300")}
                      />
                      {!i.ignorar && (
                        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-slate-600">
                          1 {i.unidade || "un"} =
                          <span className="w-20">
                            <input value={i.fator} onChange={(e) => mudarItem(i.k, { fator: e.target.value })} inputMode="decimal" aria-label="Quanto vem em 1 unidade da nota" className={cx(classeInput, "text-right tabular-nums")} />
                          </span>
                          {novo ? (
                            <span className="w-16">
                              <input value={i.unidadeNova} onChange={(e) => mudarItem(i.k, { unidadeNova: e.target.value })} aria-label="Unidade do insumo novo" className={classeInput} />
                            </span>
                          ) : (
                            unidadeInsumo
                          )}
                        </span>
                      )}
                    </div>
                    <label className="flex items-center gap-1.5 text-xs text-slate-600">
                      <input type="checkbox" checked={i.ignorar} onChange={(e) => mudarItem(i.k, { ignorar: e.target.checked })} />
                      Não é insumo
                    </label>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">
                    {novo && <span className="mr-2 rounded bg-marca-50 px-1.5 py-0.5 font-medium text-marca-700">insumo novo</span>}
                    {custos[idx].servico > 0 && <>+ {real(custos[idx].servico)} de serviço estimado · </>}
                    {custos[idx].frete > 0 && <>+ {real(custos[idx].frete)} de frete · </>}
                    {unit !== null && Number.isFinite(unit) && (
                      <>
                        custo {custoUn.format(unit)} por {unidadeInsumo}
                        {f.id || estimado ? "" : " (sem o serviço da NFS-e, que entra quando ela for lançada)"}
                      </>
                    )}
                  </p>
                </div>
              );
            })}
          </div>
          {f.origem !== "xml" && (
            <button type="button" onClick={() => mudar({ itens: [...f.itens, itemVazio()] })} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-marca-700 hover:bg-marca-50">
              <Plus className="size-3.5" /> Adicionar item
            </button>
          )}
          {somaItens > 0 && (
            <p className={cx("text-xs", Math.abs(diferenca) > 1 ? "text-amber-700" : "text-slate-500")}>
              Itens {real(somaItens)} + frete {real(frete)} = {real(somaItens + frete)}
              {Math.abs(diferenca) > 1 ? ` · diferença de ${real(diferenca)} para o total da nota` : " · confere com o total"}
            </p>
          )}
        </section>
      )}

      {/* Pagamento */}
      <section className="space-y-3">
        <h3 className="font-semibold text-slate-900">Pagamento</h3>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {(
            [
              ...(f.id ? [["manter", "Manter como está"]] : []),
              ...(!f.temLancamentos ? [["criar", "Criar contas a pagar"]] : []),
              ...(!f.temLancamentos && ctx.cartoes.length ? [["cartao", "Pagar no cartão"]] : []),
              ["ligar", "Ligar a lançamentos que já existem"],
              ["nenhum", "Sem pagamento"],
            ] as [Form["modo"], string][]
          ).map(([valor, rotulo]) => (
            <label key={valor} className="flex items-center gap-1.5">
              <input type="radio" name={`modo-${f.chave ?? f.id ?? "nova"}`} checked={f.modo === valor} onChange={() => mudar({ modo: valor })} />
              {rotulo}
            </label>
          ))}
        </div>
        {f.modo === "criar" && (
          <div className="space-y-3 rounded-lg bg-slate-50 p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Campo rotulo="Conta do plano">
                <Selecao value={f.conta_id} onChange={(e) => mudar({ conta_id: e.target.value })} vazio="Escolha" opcoes={ctx.contas} />
              </Campo>
              <Campo rotulo="Pagar pela conta">
                <Selecao value={f.caixa_id} onChange={(e) => mudar({ caixa_id: e.target.value })} vazio="Escolha" opcoes={ctx.caixas} />
              </Campo>
            </div>
            <div className="space-y-2">
              <span className="block text-sm font-medium text-slate-700">Vencimentos (boletos)</span>
              {f.vencimentos.map((v) => (
                <div key={v.k} className="grid grid-cols-[1fr_1fr_2rem] gap-2">
                  <Entrada type="date" value={v.vencimento} onChange={(e) => mudar({ vencimentos: f.vencimentos.map((x) => (x.k === v.k ? { ...x, vencimento: e.target.value } : x)) })} aria-label="Vencimento" />
                  <EntradaMoeda value={v.valor} onChange={(valor) => mudar({ vencimentos: f.vencimentos.map((x) => (x.k === v.k ? { ...x, valor } : x)) })} aria-label="Valor" />
                  <button
                    type="button"
                    onClick={() => mudar({ vencimentos: f.vencimentos.filter((x) => x.k !== v.k) })}
                    aria-label="Apagar vencimento"
                    className="flex items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-red-600"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
              ))}
              <div className="flex items-center justify-between">
                <button type="button" onClick={() => mudar({ vencimentos: [...f.vencimentos, { k: k(), vencimento: "", valor: "" }] })} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-marca-700 hover:bg-marca-50">
                  <Plus className="size-3.5" /> Adicionar vencimento
                </button>
                <span className={cx("text-xs", somaVenc !== total ? "text-amber-700" : "text-slate-500")}>
                  Soma {real(somaVenc)} {somaVenc !== total ? `· faltam ${real(total - somaVenc)}` : "· confere"}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Cada vencimento vira uma conta a pagar prevista, com competência no recebimento da mercadoria
                {ctx.versao0029 ? " (enquanto aguarda, na emissão; ao marcar o recebimento, a competência acompanha)." : "."}
              </p>
            </div>
          </div>
        )}
        {f.modo === "cartao" && <PagamentoCartao f={f} ctx={ctx} mudar={mudar} total={total} />}
        {f.modo === "ligar" && (
          <div className="space-y-1 rounded-lg bg-slate-50 p-3">
            {cands.length === 0 ? (
              <p className="text-slate-600">Nenhum lançamento parecido (mesmo fornecedor, mesmo valor ou o número da nota) nos últimos meses.</p>
            ) : (
              cands.map((s) => (
                <label key={s.id} className="flex items-start gap-2 rounded px-1 py-1 hover:bg-white">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={f.ligar.includes(s.id)}
                    onChange={(e) => mudar({ ligar: e.target.checked ? [...f.ligar, s.id] : f.ligar.filter((x) => x !== s.id) })}
                  />
                  <span className="flex-1">
                    <span className="font-medium text-slate-800">{s.descricao ?? s.documento ?? "Sem descrição"}</span>
                    <span className="block text-xs text-slate-500">
                      competência {dataBR(s.competencia)}
                      {s.vencimento && ` · vence ${dataBR(s.vencimento)}`} · {s.situacao}
                      {s.ligada && " · já ligado a outra nota"}
                    </span>
                  </span>
                  <span className="tabular-nums text-slate-800">{real(s.valor)}</span>
                </label>
              ))
            )}
          </div>
        )}
        {f.modo === "ligar" && ctx.versao0029 && (
          <p className="text-xs text-slate-500">Com a mercadoria recebida, a competência dos lançamentos marcados passa a ser a data do recebimento.</p>
        )}
        {f.modo === "nenhum" && (
          <p className="text-xs text-slate-500">
            {ctx.estoque ? "A nota entra no estoque e no custo médio, mas não gera nem liga nenhum pagamento." : "A nota fica guardada, sem gerar nem ligar nenhum pagamento."}{" "}
            Dá para ligar depois, no próprio lançamento do boleto (campo Nota fiscal).
          </p>
        )}
      </section>

      {ctx.versao0029 && <ArquivosNovos f={f} mudar={mudar} />}

      <Campo rotulo="Observações">
        <Entrada value={f.observacoes} onChange={(e) => mudar({ observacoes: e.target.value })} />
      </Campo>
    </div>
  );
}

// Recebimento da mercadoria (0029): aguardando, ou a data em que chegou. A data é a competência da compra.
function Recebimento({ f, ctx, mudar }: { f: Form; ctx: Contexto; mudar: (m: Partial<Form>) => void }) {
  const nome = `recebida-${f.chave ?? f.id ?? "nova"}`;
  if (!ctx.versao0029) {
    return (
      <Campo rotulo="Entrada no estoque" dica="É a competência da compra.">
        <Entrada type="date" value={f.entrada} onChange={(e) => mudar({ entrada: e.target.value })} required className="sm:w-48" />
      </Campo>
    );
  }
  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium text-slate-700">Recebimento da mercadoria</legend>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-1.5">
          <input type="radio" name={nome} checked={!f.recebida} onChange={() => mudar({ recebida: false })} />
          Ainda não chegou
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name={nome} checked={f.recebida} onChange={() => mudar({ recebida: true, entrada: f.entrada || ctx.hoje })} />
          Chegou em
        </label>
        {f.recebida && (
          <span className="w-44">
            <Entrada type="date" value={f.entrada} onChange={(e) => mudar({ entrada: e.target.value })} aria-label="Data do recebimento" required />
          </span>
        )}
      </div>
      <p className="text-xs text-slate-500">
        {f.recebida
          ? "Esta data é a competência da compra: os boletos e parcelas ligados à nota entram no Resultado nela."
          : "Quando a mercadoria chegar, use Recebi na lista de notas: a competência dos boletos ligados vai para a data do recebimento."}
      </p>
    </fieldset>
  );
}

// Sem o controle de estoque: os itens são só o registro do que veio (opcionais na nota à mão).
function ItensRegistro({
  f,
  mudar,
  mudarItem,
  total,
  frete,
}: {
  f: Form;
  mudar: (m: Partial<Form>) => void;
  mudarItem: (k: number, m: Partial<ItemForm>) => void;
  total: number;
  frete: number;
}) {
  const soma = f.itens.reduce((s, i) => s + (centavosDe(i.valor) ?? 0), 0);
  const diferenca = total - soma - frete;
  return (
    <section className="space-y-2">
      <h3 className="font-semibold text-slate-900">Itens {f.origem !== "xml" && <span className="text-xs font-normal text-slate-500">(opcional)</span>}</h3>
      {f.itens.length > 0 && (
        <div className="space-y-2">
          {f.itens.map((i) => (
            <div key={i.k} className="grid grid-cols-[1fr_4.5rem_4rem_7rem_2rem] items-center gap-2">
              {f.origem !== "xml" ? (
                <input value={i.descricao} onChange={(e) => mudarItem(i.k, { descricao: e.target.value })} placeholder="Descrição" aria-label="Descrição" className={classeInput} />
              ) : (
                <p className="text-slate-800">{i.descricao}</p>
              )}
              <input value={i.quantidade} onChange={(e) => mudarItem(i.k, { quantidade: e.target.value })} inputMode="decimal" placeholder="Quant." aria-label="Quantidade" className={cx(classeInput, "text-right tabular-nums")} />
              <input value={i.unidade} onChange={(e) => mudarItem(i.k, { unidade: e.target.value })} placeholder="Unid." aria-label="Unidade" className={classeInput} />
              <EntradaMoeda value={i.valor} onChange={(valor) => mudarItem(i.k, { valor })} aria-label="Valor do item" />
              {f.origem !== "xml" ? (
                <button type="button" onClick={() => mudar({ itens: f.itens.filter((x) => x.k !== i.k) })} aria-label="Apagar item" className="flex items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-red-600">
                  <Trash2 className="size-4" />
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
      )}
      {f.origem !== "xml" && (
        <button type="button" onClick={() => mudar({ itens: [...f.itens, { ...itemVazio(), ignorar: true }] })} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-marca-700 hover:bg-marca-50">
          <Plus className="size-3.5" /> Adicionar item
        </button>
      )}
      {soma > 0 && Math.abs(diferenca) > 1 && <p className="text-xs text-amber-700">Os itens somam {real(soma + frete)} com o frete; a nota, {real(total)}.</p>}
    </section>
  );
}

// Arquivos que vão junto com a nota: o que foi importado e o que for anexado aqui (PDF da DANFE, XML, foto).
function ArquivosNovos({ f, mudar }: { f: Form; mudar: (m: Partial<Form>) => void }) {
  return (
    <section className="space-y-2">
      <h3 className="font-semibold text-slate-900">Arquivos</h3>
      {f.arquivos.length > 0 && (
        <ul className="space-y-1">
          {f.arquivos.map((a, i) => (
            <li key={`${a.name}-${i}`} className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-3 py-1.5 text-xs text-slate-700">
              <span className="truncate">{a.name}</span>
              <button type="button" onClick={() => mudar({ arquivos: f.arquivos.filter((_, j) => j !== i) })} aria-label={`Tirar ${a.name}`} className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-red-600">
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className={cx(classeBotao("secundario", true), "cursor-pointer")}>
        <Paperclip />
        Anexar PDF, XML ou foto
        <input
          type="file"
          multiple
          accept={ACEITA_NOTA}
          className="sr-only"
          onChange={(e) => {
            const novos = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (novos.length) mudar({ arquivos: [...f.arquivos, ...novos] });
          }}
        />
      </label>
      <p className="text-xs text-slate-500">
        {f.id ? "Os arquivos que a nota já tem aparecem na lista de notas." : "Ficam guardados na nota, para abrir depois sem procurar no Drive."} Até 10 MB cada.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Pagamento no cartão: a nota vira uma compra no cartão (como na aba Cartões), uma parcela por fatura.

const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const mesCurto = (m: string) => `${MESES_CURTOS[Number(m.slice(5, 7)) - 1]}/${m.slice(0, 4)}`;

function PagamentoCartao({ f, ctx, mudar, total }: { f: Form; ctx: Contexto; mudar: (m: Partial<Form>) => void; total: number }) {
  const cartao = ctx.cartoes.find((c) => c.valor === f.cartao_id);
  const dataCompra = f.data_compra || f.emissao || f.entrada || ctx.hoje;
  const automatica = cartao && /^\d{4}-\d{2}-\d{2}$/.test(dataCompra) ? referenciaDaCompra(cartao, dataCompra) : null;
  const meses = automatica ? Array.from({ length: 7 }, (_, i) => somarMeses(automatica, i - 2)).filter((m) => m !== automatica) : [];
  const n = Math.max(1, Math.min(48, Number(f.parcelas) || 1));
  const inicio = f.primeira_fatura || automatica;
  const parcela = Math.floor(total / n);
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo rotulo="Conta do plano">
          <Selecao value={f.conta_id} onChange={(e) => mudar({ conta_id: e.target.value })} vazio="Escolha" opcoes={ctx.contas} />
        </Campo>
        <Campo rotulo="Cartão">
          <Selecao value={f.cartao_id} onChange={(e) => mudar({ cartao_id: e.target.value, primeira_fatura: "" })} vazio="Escolha" opcoes={ctx.cartoes} />
        </Campo>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Campo rotulo="Data da compra" dica="Decide a fatura">
          <Entrada type="date" value={dataCompra} onChange={(e) => mudar({ data_compra: e.target.value, primeira_fatura: "" })} />
        </Campo>
        <Campo rotulo="Parcelas">
          <Entrada type="number" min={1} max={48} value={f.parcelas} onChange={(e) => mudar({ parcelas: e.target.value })} />
        </Campo>
        <Campo rotulo={n > 1 ? "Fatura da 1ª parcela" : "Fatura"}>
          <Selecao
            value={f.primeira_fatura}
            onChange={(e) => mudar({ primeira_fatura: e.target.value })}
            vazio={automatica ? `Automática: ${mesCurto(automatica)}` : "Escolha o cartão"}
            opcoes={meses.map((m) => ({ valor: m, rotulo: `Vence em ${mesCurto(m)}` }))}
          />
        </Campo>
      </div>
      {inicio && total >= n && (
        <p className="text-xs text-slate-500">
          {n === 1
            ? `Entra na fatura que vence em ${mesCurto(inicio)}`
            : `${n} parcelas de ${real(parcela)}${total % n ? ` (a primeira, ${real(parcela + (total % n))})` : ""}, nas faturas de ${mesCurto(inicio)} a ${mesCurto(somarMeses(inicio, n - 1))}`}
          . Fica prevista até a fatura ser paga, e entra no Resultado {f.recebida && f.entrada ? `no recebimento da mercadoria (${dataBR(f.entrada)})` : "na emissão, até a mercadoria chegar; ao marcar o recebimento, vai para a data dele"}.
        </p>
      )}
    </div>
  );
}
