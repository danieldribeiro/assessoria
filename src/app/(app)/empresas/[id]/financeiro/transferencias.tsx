import { ArrowLeftRight } from "lucide-react";
import { BotaoAcao } from "@/components/controles";
import { PainelLateral } from "@/components/painel-lateral";
import { CabecalhoCartao, Cartao, Vazio, classeBotao, cx } from "@/components/ui";
import { formatarData, formatarValor } from "@/lib/datas";
import { carregarTransferencias } from "@/lib/financeiro/consultas";
import type { ContaCaixa } from "@/lib/financeiro/dominio";
import type { Periodo } from "@/lib/financeiro/periodo";
import { cancelarTransferencia, transferir } from "@/server/financeiro";
import { CamposTransferencia } from "./campos";
import { FiltroPeriodo } from "./filtro";

const moeda = (v: number) => formatarValor(v, "R$")!;

// Transferências entre contas de caixa do período, numa aba própria (antes ficavam no fim da lista de lançamentos).
export async function AbaTransferencias({
  empresa,
  caixas,
  periodo,
  somenteLeitura = false,
}: {
  empresa: { id: string };
  caixas: ContaCaixa[];
  periodo: Periodo;
  /** Central da clínica: só para ver, sem registrar nem cancelar. */
  somenteLeitura?: boolean;
}) {
  const transferencias = await carregarTransferencias(empresa.id, periodo.inicio, periodo.fim);
  const nomeCaixa = new Map(caixas.map((c) => [c.id, c.nome]));
  const opcoesCaixa = caixas.filter((c) => c.ativa).map((c) => ({ valor: c.id, rotulo: c.nome }));
  const total = transferencias.filter((x) => x.situacao !== "cancelado").reduce((a, x) => a + Math.round(x.valor * 100), 0) / 100;

  return (
    <div className="space-y-6">
      <FiltroPeriodo
        aba="transferencias"
        periodo={periodo}
        acoes={
          !somenteLeitura &&
          opcoesCaixa.length > 1 && (
            <PainelLateral
              titulo="Nova transferência entre contas"
              gatilho={
                <>
                  <ArrowLeftRight />
                  Nova transferência
                </>
              }
              classeGatilho={classeBotao("primario")}
              acao={transferir.bind(null, empresa.id)}
              rotuloSalvar="Registrar transferência"
              aviso="Transferência registrada"
            >
              <CamposTransferencia caixas={opcoesCaixa} />
            </PainelLateral>
          )
        }
      />

      <Cartao>
        <CabecalhoCartao titulo="Transferências entre contas" contagem={transferencias.length}>
          {transferencias.length > 0 && <span className="text-sm tabular-nums text-slate-500">{moeda(total)} movimentados</span>}
        </CabecalhoCartao>
        {transferencias.length === 0 ? (
          <Vazio icone={<ArrowLeftRight />}>Nenhuma transferência neste período.</Vazio>
        ) : (
          <ul className="divide-y divide-slate-100">
            {transferencias.map((x) => (
              <li key={x.id} className={cx("flex items-center justify-between gap-3 px-5 py-2.5 text-sm", x.situacao === "cancelado" && "text-slate-400")}>
                <span className="min-w-0">
                  <span className={x.situacao === "cancelado" ? "line-through" : "text-slate-900"}>
                    {nomeCaixa.get(x.conta_origem_id)} → {nomeCaixa.get(x.conta_destino_id)}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {formatarData(x.data)}
                    {x.descricao && ` · ${x.descricao}`}
                    {x.situacao === "cancelado" && " · cancelada"}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="tabular-nums">{moeda(x.valor)}</span>
                  {!somenteLeitura && x.situacao === "realizado" && (
                    <BotaoAcao
                      acao={cancelarTransferencia.bind(null, x.id)}
                      pergunta="Cancelar esta transferência? Os saldos das duas contas voltam ao que eram. Isso não pode ser desfeito."
                      aviso="Transferência cancelada"
                      className="rounded-md px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                    >
                      Cancelar
                    </BotaoAcao>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Cartao>
    </div>
  );
}
