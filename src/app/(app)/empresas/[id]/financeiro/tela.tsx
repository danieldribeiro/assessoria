import { ArrowLeftRight, ArrowRightLeft, Boxes, CalendarClock, ChartPie, ClipboardList, CookingPot, CreditCard, FileInput, FileText, Landmark, LayoutDashboard, ListTree, PackageX, ReceiptText, Scale, Store, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { LinkPendente } from "@/components/link-pendente";
import { cx } from "@/components/ui";
import { hoje } from "@/lib/datas";
import { contarMovimentosPendentes, contarNotasAguardando, type BaseFinanceira } from "@/lib/financeiro/consultas";
import { AbaAPagar, carregarVencidas } from "./apagar";
import { AbaCartoes } from "./cartoes";
import { AbaCmv } from "./cmv";
import { AbaContasCaixa } from "./contas-caixa";
import { AbaContagens, AbaInsumos } from "./estoque";
import { AbaExtratos } from "./extratos";
import { AbaFichas } from "./fichas";
import { AbaFluxo } from "./fluxo";
import { AbaFornecedores } from "./fornecedores";
import { ORDENS, type Ordem } from "@/lib/financeiro/painel";
import { lerPeriodo } from "@/lib/financeiro/periodo";
import { HORIZONTES } from "@/lib/financeiro/projecao";
import { AbaLancamentos } from "./lancamentos";
import { AbaNotas } from "./notas";
import { AbaPerdas } from "./perdas";
import { AbaTransferencias } from "./transferencias";
import { AbaPainel, lerFiltros } from "./painel";
import { AbaPlanoContas } from "./plano-contas";
import { AbaResultado } from "./resultado";

// Telas do financeiro da equipe (menu lateral e abas). Também na central, para quem edita o financeiro (0030).
// Os links das abas são relativos (?aba=...), então funcionam em /empresas/[id]/financeiro e em /central/[empresa]/financeiro.
type Aba = { aba: string; nome: string; icone: LucideIcon; recurso?: "fornecedores" | "extratos" | "cartoes" | "estoque" | "fichas" | "notas" };

// Abas em grupos: no computador viram um menu lateral; no celular, uma faixa que rola para o lado.
const GRUPOS: { nome: string; abas: Aba[] }[] = [
  {
    nome: "Análise",
    abas: [
      { aba: "painel", nome: "Painel", icone: LayoutDashboard },
      { aba: "resultado", nome: "Resultado", icone: Scale },
      { aba: "fluxo", nome: "Fluxo de caixa", icone: ArrowLeftRight },
    ],
  },
  {
    nome: "Dia a dia",
    abas: [
      { aba: "apagar", nome: "A pagar e receber", icone: CalendarClock },
      { aba: "lancamentos", nome: "Lançamentos", icone: ReceiptText },
      { aba: "transferencias", nome: "Transferências", icone: ArrowRightLeft },
      // Notas fiscais de compra: para toda empresa (0029); antes dela, só com o estoque ligado (0026).
      { aba: "notas", nome: "Notas fiscais", icone: FileInput, recurso: "notas" },
      { aba: "cartoes", nome: "Cartões", icone: CreditCard, recurso: "cartoes" },
      { aba: "extratos", nome: "Extratos", icone: FileText, recurso: "extratos" },
    ],
  },
  {
    // Só para empresas com o controle de estoque ligado (0018); fichas e CMV do mês depois da 0019.
    nome: "Estoque",
    abas: [
      { aba: "cmv", nome: "CMV do mês", icone: ChartPie, recurso: "fichas" },
      { aba: "fichas", nome: "Fichas técnicas", icone: CookingPot, recurso: "fichas" },
      { aba: "contagens", nome: "Contagens", icone: ClipboardList, recurso: "estoque" },
      { aba: "perdas", nome: "Perdas", icone: PackageX, recurso: "estoque" },
      { aba: "insumos", nome: "Insumos", icone: Boxes, recurso: "estoque" },
    ],
  },
  {
    nome: "Cadastros",
    abas: [
      { aba: "fornecedores", nome: "Fornecedores", icone: Store, recurso: "fornecedores" },
      { aba: "plano", nome: "Plano de contas", icone: ListTree },
      { aba: "caixas", nome: "Contas de caixa", icone: Landmark },
    ],
  },
];

export async function TelaFinanceiro({ dados, valor, caminho }: { dados: BaseFinanceira; valor: (k: string) => string | undefined; caminho: string }) {
  const periodo = lerPeriodo(valor("de"), valor("ate"), hoje());
  const { de, ate } = periodo;
  const base = valor("base") === "previsto" ? "previsto" : "realizado";

  const { empresa } = dados;
  // Abas das migrations 0009, 0010 e 0011 só aparecem depois de aplicadas; as de estoque, só com a opção ligada.
  const disponivel = { ...dados.recursos, estoque: dados.estoqueAtivo, fichas: dados.estoqueAtivo && dados.recursos.fichas, notas: dados.recursos.estoque };
  const grupos = GRUPOS.map((g) => ({ ...g, abas: g.abas.filter((a) => !a.recurso || disponivel[a.recurso]) })).filter((g) => g.abas.length);
  const abas = grupos.flatMap((g) => g.abas);
  const aba = abas.some((a) => a.aba === valor("aba")) ? valor("aba")! : "painel";
  const filtros = lerFiltros(valor, dados.contas, dados.caixas, dados.contrapartes);
  const ordem = (valor("ordem") ?? "") in ORDENS ? (valor("ordem") as Ordem) : "recentes";
  // Bolinha vermelha com o número de pendências em cada aba que tem o que fazer.
  const [vencidas, notasAguardando, movimentosPendentes] = await Promise.all([
    carregarVencidas(empresa.id, dados.recursos).then((g) => g?.itens.length ?? 0),
    disponivel.notas ? contarNotasAguardando(empresa.id) : 0,
    disponivel.extratos ? contarMovimentosPendentes(empresa.id) : 0,
  ]);
  const pendencias: Record<string, { n: number; rotulo: string }> = {
    apagar: { n: vencidas, rotulo: vencidas === 1 ? "conta vencida" : "contas vencidas" },
    notas: { n: notasAguardando, rotulo: notasAguardando === 1 ? "nota aguardando recebimento" : "notas aguardando recebimento" },
    extratos: { n: movimentosPendentes, rotulo: movimentosPendentes === 1 ? "movimentação a conciliar" : "movimentações a conciliar" },
  };

  return (
    <div className="lg:grid lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:items-start lg:gap-8">
      <nav aria-label="Seções do financeiro" className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0 lg:sticky lg:top-6 lg:mb-0 lg:overflow-visible">
        <div className="inline-flex min-w-max gap-1 rounded-xl bg-slate-100 p-1 lg:flex lg:min-w-0 lg:flex-col lg:gap-5 lg:bg-transparent lg:p-0">
          {grupos.map((g) => (
            <div key={g.nome} className="contents lg:block">
              <p className="mb-1.5 hidden px-3 text-xs font-medium uppercase tracking-wide text-slate-400 lg:block">{g.nome}</p>
              <ul className="contents lg:flex lg:flex-col lg:gap-0.5">
                {g.abas.map((a) => {
                  const ativa = aba === a.aba;
                  const consulta = new URLSearchParams({ aba: a.aba, de, ate });
                  return (
                    <li key={a.aba}>
                      <Link
                        href={`${caminho}?${consulta}`}
                        aria-current={ativa ? "page" : undefined}
                        className={cx(
                          "flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition-colors lg:px-3",
                          ativa
                            ? "bg-superficie text-slate-900 shadow-xs"
                            : "text-slate-500 hover:text-slate-800 lg:hover:bg-slate-100",
                        )}
                      >
                        <a.icone className={cx("size-4 shrink-0", ativa ? "text-marca-600" : "text-slate-400")} />
                        {a.nome}
                        <Contador {...pendencias[a.aba]} />
                        <LinkPendente />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </nav>

      <div className="min-w-0">
        {aba === "painel" && (
          <AbaPainel {...dados} periodo={periodo} base={valor("visao") === "caixa" ? "caixa" : "competencia"} filtros={filtros} />
        )}
        {aba === "resultado" && <AbaResultado {...dados} periodo={periodo} filtros={filtros} />}
        {aba === "fluxo" && <AbaFluxo {...dados} periodo={periodo} base={base} horizonte={HORIZONTES.find((h) => String(h) === valor("horizonte")) ?? 30} />}
        {aba === "apagar" && <AbaAPagar {...dados} />}
        {aba === "lancamentos" && (
          <AbaLancamentos
            {...dados}
            periodo={periodo}
            situacao={valor("situacao")}
            criterio={valor("data") === "competencia" ? "competencia" : "movimento"}
            filtros={filtros}
            ordem={ordem}
          />
        )}
        {aba === "transferencias" && <AbaTransferencias empresa={empresa} caixas={dados.caixas} periodo={periodo} />}
        {aba === "cartoes" && (
          <AbaCartoes {...dados} periodo={periodo} cartao={dados.cartoes.some((c) => c.id === valor("cartao")) ? valor("cartao")! : null} />
        )}
        {aba === "extratos" && (
          <AbaExtratos
            {...dados}
            periodo={periodo}
            caixa={dados.caixas.some((c) => c.id === valor("caixa")) ? valor("caixa")! : null}
            situacao={(["pendente", "conciliado", "ignorado", "todas"] as const).find((s) => s === valor("situacao")) ?? "pendente"}
          />
        )}
        {aba === "fornecedores" && <AbaFornecedores empresa={empresa} contrapartes={dados.contrapartes} periodo={periodo} />}
        {aba === "contagens" && <AbaContagens empresa={empresa} contagemId={valor("contagem") ?? null} />}
        {aba === "insumos" && <AbaInsumos empresa={empresa} />}
        {aba === "perdas" && <AbaPerdas empresa={empresa} mes={valor("mes")} />}
        {aba === "notas" && <AbaNotas empresa={empresa} estoque={dados.estoqueAtivo} contas={dados.contas} caixas={dados.caixas} contrapartes={dados.contrapartes} cartoes={dados.recursos.cartoes ? dados.cartoes : []} />}
        {aba === "fichas" && <AbaFichas empresa={empresa} />}
        {aba === "cmv" && <AbaCmv empresa={empresa} contas={dados.contas} mes={valor("mes")} />}
        {aba === "plano" && <AbaPlanoContas {...dados} />}
        {aba === "caixas" && <AbaContasCaixa {...dados} />}
      </div>
    </div>
  );
}

// Bolinha vermelha com o número, como nos ícones do celular. Some quando não há pendência.
function Contador({ n, rotulo }: { n?: number; rotulo?: string }) {
  if (!n) return null;
  return (
    <span
      className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[0.6875rem] font-semibold leading-none text-white tabular-nums"
      title={`${n} ${rotulo}`}
      aria-label={`${n} ${rotulo}`}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}
