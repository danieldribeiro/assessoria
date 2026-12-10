// Nota que chega sozinha (rotina do e-mail → /api/notas-fiscais/receber). Regras puras, testáveis: transformam o XML
// lido (lerNotaFiscal) ou os dados do PDF (lidos pela rotina) no cabeçalho da nota. A nota entra aguardando o
// recebimento e sem pagamento; quem lança o boleto liga depois.
import { chaveItemNota, raizCnpj, soDigitos, type NotaLida } from "@/lib/financeiro/notas";

export type DadosPdf = {
  chave?: string | null;
  numero?: string | null;
  serie?: string | null;
  emissao?: string | null; // AAAA-MM-DD
  emitente_nome?: string | null;
  emitente_documento?: string | null;
  valor_total?: number | string | null; // em reais
  pedido?: string | null;
};

export type CabecalhoNota = {
  tipo: "produto" | "servico";
  chave: string | null;
  numero: string | null;
  serie: string | null;
  emissao: string | null;
  emitente_documento: string | null;
  emitente_nome: string;
  valor_total: number; // centavos
  valor_frete: number; // centavos
  pedido: string | null;
  informacoes: string | null;
  nota_referida: string | null;
};

const DATA = /^\d{4}-\d{2}-\d{2}$/;
export const pedidoDoTexto = (t: string | null) => /PEDIDO\W{0,3}(?:N[º°O.]*\s*)?(\d{3,})/i.exec(t ?? "")?.[1] ?? null;
const curto = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export function cabecalhoDoXml(n: NotaLida): CabecalhoNota {
  return {
    tipo: n.tipo,
    chave: n.chave,
    numero: curto(n.numero, 30),
    serie: curto(n.serie, 10),
    emissao: n.emissao,
    emitente_documento: n.emitente.documento,
    emitente_nome: n.emitente.nome.slice(0, 200),
    valor_total: n.valorTotal,
    valor_frete: n.tipo === "produto" ? n.frete : 0,
    pedido: pedidoDoTexto(n.informacoes),
    informacoes: curto(n.informacoes, 2000),
    nota_referida: n.notaReferida,
  };
}

// Valor em reais ("1736.19", "1.736,19", 1736.19) → centavos.
export function centavosDeReais(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const t = v.trim().replace(/^R\$\s*/, "");
  const normal = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  const n = Number(normal);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function cabecalhoDoPdf(d: DadosPdf): CabecalhoNota | { erro: string } {
  const chave = soDigitos(d.chave);
  const valor = centavosDeReais(d.valor_total);
  const documento = soDigitos(d.emitente_documento) || (chave.length === 44 ? chave.slice(6, 20) : "");
  if (chave.length !== 44) return { erro: "PDF sem a chave de acesso (44 dígitos)." };
  if (!valor || valor <= 0) return { erro: "PDF sem o valor total da nota." };
  const nome = curto(d.emitente_nome, 200) ?? (documento ? `CNPJ ${documento}` : null);
  if (!nome) return { erro: "PDF sem o emitente." };
  return {
    tipo: "produto",
    chave,
    numero: curto(d.numero, 30) ?? String(Number(chave.slice(25, 34))),
    serie: curto(d.serie, 10) ?? String(Number(chave.slice(22, 25))),
    emissao: d.emissao && DATA.test(d.emissao) ? d.emissao : null,
    emitente_documento: documento || null,
    emitente_nome: nome,
    valor_total: valor,
    valor_frete: 0,
    pedido: curto(d.pedido, 60),
    informacoes: null,
    nota_referida: null,
  };
}

// Item da NF-e com o insumo que o de-para deste fornecedor já conhece (só com o estoque ligado).
export function itensComDePara(
  itens: NotaLida["itens"],
  documento: string | null,
  depara: { fornecedor: string; chave: string; item_id: string | null; fator: number; ignorar: boolean }[],
) {
  const raiz = raizCnpj(documento);
  return itens.map((i, k) => {
    const dp = raiz ? depara.find((d) => d.fornecedor === raiz && d.chave === chaveItemNota(i) && !d.ignorar && d.item_id) : undefined;
    return {
      ordem: k + 1,
      codigo: curto(i.codigo, 60),
      descricao: i.descricao.slice(0, 300),
      unidade: curto(i.unidade, 20),
      quantidade: Math.round(i.quantidade * 10000) / 10000,
      valor: i.valor / 100,
      item_id: dp?.item_id ?? null,
      fator: dp ? Number(dp.fator) : 1,
    };
  });
}
