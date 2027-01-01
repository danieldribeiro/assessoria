import { FileText, PackageCheck, ReceiptText, X } from "lucide-react";
import { AnexarArquivoNota } from "@/components/arquivo-nota";
import { BotaoAcao } from "@/components/controles";
import { VerArquivoNota } from "@/components/ver-arquivo-nota";
import { PainelLateral } from "@/components/painel-lateral";
import { CabecalhoCartao, Campo, Cartao, Entrada, Etiqueta, Vazio, classeBotao, classeTabela as t } from "@/components/ui";
import { hoje } from "@/lib/datas";
import { carregarDePara, carregarItensEstoque, carregarNotas, carregarSaidasParaLigar, type NotaCompra } from "@/lib/financeiro/consultas";
import type { Cartao as CartaoCredito, ContaCaixa, ContaPlano, Contraparte } from "@/lib/financeiro/dominio";
import { paraBusca } from "@/lib/financeiro/estoque";
import { apagarArquivoNota, apagarNota, receberNota } from "@/server/estoque";
import { ContextoNotas, EditorNotas, type NotaGravada } from "./editor-nota";
import { FiltroLista } from "./filtro-lista";

const real = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const custoUn = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 6 });
const qtd = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });
const dataBR = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");

function mesesAtras(iso: string, meses: number) {
  const [a, m] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 - meses, 1));
  return d.toISOString().slice(0, 10);
}

// O editor não recebe os arquivos (eles ficam na lista); o resto da nota vai como está.
const paraEditor = (nota: NotaCompra): NotaGravada => {
  const n: Omit<NotaCompra, "arquivos"> & { arquivos?: unknown } = { ...nota };
  delete n.arquivos;
  return {
    ...n,
    informacoes: null,
    itens: n.itens.map((i) => ({ codigo: i.codigo, descricao: i.descricao, unidade: i.unidade, quantidade: i.quantidade, valor: i.valor, item_id: i.item_id, fator: i.fator })),
  };
};

// Notas fiscais de compra (0026, 0029): a central das notas da empresa, com os arquivos, o recebimento da mercadoria
// (que é a competência dos boletos) e, com o estoque ligado, os itens ligados aos insumos e o custo médio.
export async function AbaNotas({
  empresa,
  estoque,
  contas,
  caixas,
  contrapartes,
  cartoes,
}: {
  empresa: { id: string };
  estoque: boolean;
  cartoes: CartaoCredito[];
  contas: ContaPlano[];
  caixas: ContaCaixa[];
  contrapartes: Contraparte[];
}) {
  const dia = hoje();
  const carregadas = await carregarNotas(empresa.id, mesesAtras(dia, 6));
  if (carregadas === null || (!estoque && !carregadas.versao0029)) {
    return (
      <Cartao>
        <Vazio icone={<ReceiptText />}>
          As notas fiscais aparecem aqui depois que a atualização {carregadas === null ? "0026" : "0029"} do banco for aplicada.
        </Vazio>
      </Cartao>
    );
  }
  const { notas, versao0029 } = carregadas;
  const [insumos, depara, saidas] = await Promise.all([
    estoque ? carregarItensEstoque(empresa.id) : Promise.resolve([]),
    estoque ? carregarDePara(empresa.id) : Promise.resolve([]),
    carregarSaidasParaLigar(empresa.id, mesesAtras(dia, 4)),
  ]);
  const ligadas = new Set(notas.flatMap((n) => n.lancamentos));
  const porInsumo = new Map(insumos.map((i) => [i.id, i]));
  const porNota = new Map(notas.map((n) => [n.id, n]));
  const servicos = new Map<string, NotaCompra[]>();
  for (const n of notas) if (n.nota_produto_id) servicos.set(n.nota_produto_id, [...(servicos.get(n.nota_produto_id) ?? []), n]);

  const aguardando = notas.filter((n) => !n.entrada).length;
  // Contas para a compra: as de despesa ativas; a padrão é a marcada como custo do CMV (ou a primeira da linha 5 da DRE).
  const analiticas = contas.filter((c) => c.tipo === "analitica" && c.ativa && c.natureza === "despesa").sort((a, b) => a.codigo.localeCompare(b.codigo, "pt-BR", { numeric: true }));
  const contaPadrao = (analiticas.find((c) => c.custo_cmv) ?? analiticas.find((c) => c.dre_secao === 5))?.id ?? "";
  const ctx = {
    empresaId: empresa.id,
    estoque,
    versao0029,
    hoje: dia,
    insumos: insumos.map((i) => ({ id: i.id, nome: i.nome, unidade: i.unidade })),
    depara,
    contrapartes: contrapartes.filter((c) => c.ativa).map((c) => ({ id: c.id, nome: c.nome, documento: c.documento, parte_nfe: c.parte_nfe ? Number(c.parte_nfe) : null })),
    contas: analiticas.map((c) => ({ valor: c.id, rotulo: `${c.codigo} ${c.nome}` })),
    contaPadrao,
    caixas: caixas.filter((c) => c.ativa).map((c) => ({ valor: c.id, rotulo: c.nome })),
    cartoes: cartoes.filter((c) => c.ativo).map((c) => ({ valor: c.id, rotulo: c.nome, dia_fechamento: c.dia_fechamento, dia_vencimento: c.dia_vencimento })),
    saidas: saidas.map((s) => ({ ...s, ligada: ligadas.has(s.id) })),
    notasProduto: notas
      .filter((n) => n.tipo === "produto")
      .map((n) => ({ id: n.id, numero: n.numero, emitente_nome: n.emitente_nome, emitente_documento: n.emitente_documento, entrada: n.entrada })),
  };

  // Os dados do editor vão uma vez só para o navegador (e não em cada botão Editar).
  return (
    <ContextoNotas valor={ctx}>
      <Cartao>
        <CabecalhoCartao titulo="Notas fiscais" contagem={notas.length}>
          <EditorNotas modo={{ tipo: "manual" }} />
          <EditorNotas modo={{ tipo: "xml" }} />
        </CabecalhoCartao>
        <p className="border-b border-slate-100 px-5 py-3 text-xs text-slate-500">
          {versao0029 && (
            <>
              Cadastre a nota quando ela chegar e marque <strong>Recebi</strong> quando a mercadoria chegar: a data do recebimento vira a competência
              dos boletos ligados à nota. No lançamento do boleto, o campo <strong>Nota fiscal</strong> liga o pagamento à nota.{" "}
            </>
          )}
          {estoque && (
            <>
              Cada item fica ligado a um insumo. O custo do item é o valor dele mais a parte do frete e da nota de serviço (NFS-e) ligada, na proporção do
              valor; o custo do insumo vira o <strong>custo médio</strong> (a última contagem fechada mais as compras recebidas depois dela).{" "}
            </>
          )}
          As compras do Resultado continuam vindo dos lançamentos.
        </p>
        {notas.length > 0 && (
          <FiltroLista
            alvo="lista-notas"
            rotuloBusca="Número, fornecedor ou pedido"
            categorias={[]}
            situacoes={[
              ...(versao0029 ? [{ valor: "aguardando", rotulo: `Aguardando recebimento${aguardando ? ` (${aguardando})` : ""}` }, { valor: "recebida", rotulo: "Recebidas" }] : []),
              { valor: "sem-pagamento", rotulo: "Sem pagamento ligado" },
              ...(versao0029 ? [{ valor: "sem-arquivo", rotulo: "Sem arquivo" }] : []),
            ]}
          />
        )}
        {notas.length === 0 ? (
          <Vazio icone={<ReceiptText />}>
            Nenhuma nota nos últimos 6 meses. Importe o XML ou o PDF da NF-e (e da NFS-e, quando houver) ou lance a nota à mão.
          </Vazio>
        ) : (
          <ul id="lista-notas" className="divide-y divide-slate-100">
            {notas.map((n) => {
              const semInsumo = n.itens.filter((i) => !i.item_id).length;
              const servico = (servicos.get(n.id) ?? []).reduce((s, x) => s + x.valor_total, 0);
              const estimado = n.itens.reduce((s, i) => s + i.servico, 0);
              const ref = n.nota_produto_id ? porNota.get(n.nota_produto_id) : null;
              const situacoes = [n.entrada ? "recebida" : "aguardando", ...(n.lancamentos.length ? [] : ["sem-pagamento"]), ...(n.arquivos.length ? [] : ["sem-arquivo"])];
              const busca = paraBusca([n.numero, n.emitente_nome, n.pedido, n.chave, n.observacoes].filter(Boolean).join(" "));
              return (
                <li key={n.id} data-filtro="" data-busca={busca} data-situacoes={situacoes.join(" ")}>
                  <details className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-slate-50/70">
                      <span className="w-24 text-slate-500 tabular-nums">
                        {n.entrada ? (
                          <span title="Recebimento da mercadoria">{dataBR(n.entrada)}</span>
                        ) : (
                          <Etiqueta tom="ambar" title={n.emissao ? `Emitida em ${dataBR(n.emissao)}` : undefined}>
                            aguardando
                          </Etiqueta>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="font-medium text-slate-900">
                          {n.tipo === "servico" ? "NFS" : "NF"} {n.numero ?? "s/n"}
                        </span>
                        <span className="ml-2 text-slate-600">{n.emitente_nome}</span>
                        {n.pedido && <span className="ml-2 text-xs text-slate-500">pedido {n.pedido}</span>}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {n.arquivos.length > 0 && (
                          <span className="flex items-center gap-0.5 text-xs text-slate-500" title={n.arquivos.map((a) => a.nome_arquivo).join(", ")}>
                            <FileText className="size-3.5" />
                            {n.arquivos.length}
                          </span>
                        )}
                        {n.tipo === "servico" ? (
                          ref ? (
                            <Etiqueta tom="cinza">serviço da NF {ref.numero ?? "s/n"}</Etiqueta>
                          ) : (
                            <Etiqueta tom="ambar">sem NF-e ligada</Etiqueta>
                          )
                        ) : (
                          <>
                            {n.itens.length > 0 && <Etiqueta tom="cinza">{n.itens.length} {n.itens.length === 1 ? "item" : "itens"}</Etiqueta>}
                            {servico > 0 && <Etiqueta tom="cinza">+ serviço {real(servico)}</Etiqueta>}
                            {servico === 0 && estimado > 0 && (
                              <Etiqueta tom="cinza" title="Calculado pela parte do preço que o fornecedor cobra na NF-e. Ligar a NFS-e troca pelo valor real.">
                                + serviço estimado {real(estimado)}
                              </Etiqueta>
                            )}
                            {estoque && semInsumo > 0 && <Etiqueta tom="cinza">{semInsumo} fora do estoque</Etiqueta>}
                          </>
                        )}
                        {n.lancamentos.length === 0 ? <Etiqueta tom="ambar">sem pagamento</Etiqueta> : <Etiqueta tom="verde">{n.lancamentos.length === 1 ? "1 pagamento" : `${n.lancamentos.length} pagamentos`}</Etiqueta>}
                      </span>
                      <span className="w-28 text-right font-medium tabular-nums text-slate-900">{real(n.valor_total)}</span>
                    </summary>
                    <div className="space-y-3 bg-slate-50/50 px-5 pb-4 pt-1">
                      <p className="text-xs text-slate-500">
                        {n.entrada ? `Recebida em ${dataBR(n.entrada)} · ` : "Aguardando recebimento · "}
                        Emissão {dataBR(n.emissao)}
                        {n.chave && n.tipo === "produto" && <> · chave {n.chave}</>}
                        {n.remessa && <> · remessa {n.remessa}</>}
                        {n.valor_frete > 0 && <> · frete {real(n.valor_frete)}</>}
                        {n.origem === "manual" ? " · lançada à mão" : /\.pdf$/i.test(n.arquivo_nome ?? "") ? " · importada do PDF" : " · importada do XML"}
                        {n.observacoes && <> · {n.observacoes}</>}
                      </p>
                      {n.itens.length > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-superficie">
                          <table className={t.tabela}>
                            <thead className={t.cabeca}>
                              <tr>
                                <th className={t.th}>Item da nota</th>
                                <th className={`${t.th} text-right`}>Quant.</th>
                                {estoque && <th className={t.th}>Insumo</th>}
                                <th className={`${t.th} text-right`}>{estoque ? "Custo total" : "Valor"}</th>
                                {estoque && <th className={`${t.th} text-right`}>Custo por unidade</th>}
                              </tr>
                            </thead>
                            <tbody>
                              {n.itens.map((i) => {
                                const insumo = i.item_id ? porInsumo.get(i.item_id) : null;
                                const q = i.quantidade * i.fator;
                                return (
                                  <tr key={i.id} className={t.linha}>
                                    <td className="px-5 py-2">{i.descricao}</td>
                                    <td className="px-5 py-2 text-right tabular-nums">
                                      {qtd.format(i.quantidade)} {i.unidade}
                                    </td>
                                    {estoque && <td className="px-5 py-2">
                                      {insumo ? (
                                        <>
                                          {insumo.nome}
                                          {i.fator !== 1 && <span className="block text-xs text-slate-500">{qtd.format(q)} {insumo.unidade}</span>}
                                        </>
                                      ) : (
                                        <span className="text-slate-400">não é insumo</span>
                                      )}
                                    </td>}
                                    <td className="px-5 py-2 text-right tabular-nums" title={`item ${real(i.valor)} + serviço ${real(i.servico)} + frete ${real(i.frete)}`}>
                                      {real(i.custo)}
                                    </td>
                                    {estoque && <td className="px-5 py-2 text-right tabular-nums">{insumo && q > 0 ? `${custoUn.format(i.custo / 100 / q)}/${insumo.unidade}` : "—"}</td>}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {versao0029 && n.arquivos.length > 0 && (
                        <ul className="flex flex-wrap gap-2">
                          {n.arquivos.map((a) => (
                            <li key={a.id} className="flex items-center gap-1 rounded-lg border border-slate-200 bg-superficie py-1 pr-1 pl-2.5 text-xs">
                              <VerArquivoNota arquivo={a} titulo={`${n.tipo === "servico" ? "NFS" : "NF"} ${n.numero ?? "s/n"} · ${n.emitente_nome}`} />
                              <BotaoAcao
                                acao={apagarArquivoNota.bind(null, a.id)}
                                pergunta={`Apagar o arquivo ${a.nome_arquivo} desta nota?`}
                                aviso="Arquivo apagado"
                                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                              >
                                <X className="size-3.5" aria-label="Apagar arquivo" />
                              </BotaoAcao>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap justify-end gap-2">
                        <BotaoAcao
                          acao={apagarNota.bind(null, n.id)}
                          pergunta={`Apagar a ${n.tipo === "servico" ? "NFS" : "NF"} ${n.numero ?? ""} de ${n.emitente_nome}? Os lançamentos ligados continuam no financeiro${estoque ? "; o custo médio dos insumos é refeito" : ""}${n.arquivos.length ? "; os arquivos guardados são apagados" : ""}.`}
                          aviso="Nota apagada"
                          className={classeBotao("perigo", true)}
                        >
                          Apagar
                        </BotaoAcao>
                        {versao0029 && <AnexarArquivoNota empresaId={empresa.id} notaId={n.id} />}
                        {versao0029 && <Receber nota={n} hoje={dia} />}
                        <EditorNotas modo={{ tipo: "editar", nota: paraEditor(n) }} />
                      </div>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </Cartao>
    </ContextoNotas>
  );
}

// "Recebi": a data em que a mercadoria chegou. Vira a competência dos lançamentos ligados à nota.
function Receber({ nota: n, hoje: dia }: { nota: NotaCompra; hoje: string }) {
  const nome = `${n.tipo === "servico" ? "NFS" : "NF"} ${n.numero ?? "s/n"}`;
  return (
    <PainelLateral
      titulo={n.entrada ? `Corrigir o recebimento da ${nome}` : `Recebimento da ${nome}`}
      gatilho={
        <>
          <PackageCheck />
          {n.entrada ? "Corrigir recebimento" : "Recebi"}
        </>
      }
      classeGatilho={classeBotao(n.entrada ? "secundario" : "primario", true)}
      acao={receberNota.bind(null, n.id)}
      rotuloSalvar="Salvar recebimento"
      aviso="Recebimento salvo"
    >
      <p className="text-sm text-slate-700">
        {n.emitente_nome}
        {n.emissao && ` · emitida em ${dataBR(n.emissao)}`}
        {n.pedido && ` · pedido ${n.pedido}`}
      </p>
      <Campo rotulo="A mercadoria chegou em">
        <Entrada name="data" type="date" required defaultValue={n.entrada ?? dia} />
      </Campo>
      <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
        {n.lancamentos.length
          ? `A competência ${n.lancamentos.length === 1 ? "do lançamento ligado" : `dos ${n.lancamentos.length} lançamentos ligados`} a esta nota passa a ser esta data.`
          : "Esta nota ainda não tem pagamento ligado. Quando você lançar o boleto e escolher esta nota, a competência já vem desta data."}
        {n.tipo === "produto" && " As notas de serviço (NFS-e) desta nota que ainda aguardam recebem a mesma data."}
      </p>
    </PainelLateral>
  );
}
