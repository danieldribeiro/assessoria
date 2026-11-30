"use client";

import { useRef, useState, useTransition } from "react";
import { avisar } from "@/components/avisos";
import { Botao, Campo, Entrada, Selecao, cx } from "@/components/ui";
import { MOTIVOS_PERDA } from "@/lib/financeiro/perdas";
import { lancarPerda } from "@/server/estoque";

type Tipo = "insumo" | "produto";

// Anotar uma perda: de um insumo ou de um produto pronto (0028; baixa os insumos da ficha técnica).
// Depois de gravar, limpa a quantidade e a observação e mantém a data, o tipo e o motivo, para anotar a próxima.
export function FormPerda({
  empresaId,
  hoje,
  insumos,
  produtos,
}: {
  empresaId: string;
  hoje: string;
  insumos: { id: string; nome: string; unidade: string }[];
  produtos: { id: string; nome: string }[] | null; // null: atualização 0028 ainda não aplicada
}) {
  const form = useRef<HTMLFormElement>(null);
  const [tipo, setTipo] = useState<Tipo>("insumo");
  const [item, setItem] = useState("");
  const [produto, setProduto] = useState("");
  const [erro, setErro] = useState<string>();
  const [ocupado, iniciar] = useTransition();
  const unidade = tipo === "produto" ? (produto ? "un" : undefined) : insumos.find((i) => i.id === item)?.unidade;

  return (
    <form
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        const dados = new FormData(e.currentTarget);
        dados.set("tipo", tipo);
        iniciar(async () => {
          const r = await lancarPerda(empresaId, dados);
          setErro(r?.erro);
          if (r?.erro) return;
          avisar("Perda anotada");
          for (const nome of ["quantidade", "observacao"]) {
            const campo = form.current?.elements.namedItem(nome);
            if (campo instanceof HTMLInputElement) campo.value = "";
          }
          setItem("");
          setProduto("");
        });
      }}
      className="space-y-3 px-5 py-4"
    >
      {produtos && (
        <div role="radiogroup" aria-label="O que foi perdido" className="inline-flex rounded-lg border border-slate-200 p-0.5 text-sm">
          {(
            [
              ["insumo", "Insumo"],
              ["produto", "Produto pronto"],
            ] as const
          ).map(([v, rotulo]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={tipo === v}
              onClick={() => {
                setTipo(v);
                setErro(undefined);
              }}
              className={cx("rounded-md px-3 py-1 font-medium", tipo === v ? "bg-marca-50 text-marca-700" : "text-slate-500 hover:bg-slate-50")}
            >
              {rotulo}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr_8rem_10rem]">
        <Campo rotulo="Data">
          <Entrada type="date" name="data" defaultValue={hoje} max={hoje} required />
        </Campo>
        {tipo === "produto" && produtos ? (
          <Campo rotulo="Produto">
            <Selecao
              name="produto_id"
              value={produto}
              onChange={(e) => setProduto(e.target.value)}
              vazio={produtos.length ? "Escolha" : "Nenhum produto com ficha técnica"}
              opcoes={produtos.map((p) => ({ valor: p.id, rotulo: p.nome }))}
              required
            />
          </Campo>
        ) : (
          <Campo rotulo="Insumo">
            <Selecao name="item_id" value={item} onChange={(e) => setItem(e.target.value)} vazio="Escolha" opcoes={insumos.map((i) => ({ valor: i.id, rotulo: i.nome }))} required />
          </Campo>
        )}
        <Campo rotulo={unidade ? `Quantidade (${unidade})` : "Quantidade"}>
          <Entrada name="quantidade" inputMode="decimal" placeholder={tipo === "produto" ? "1" : "0"} className="text-right tabular-nums" required />
        </Campo>
        <Campo rotulo="Motivo">
          <Selecao name="motivo" defaultValue="vencido" opcoes={MOTIVOS_PERDA.map((m) => ({ valor: m.valor, rotulo: m.rotulo }))} />
        </Campo>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <Campo rotulo="Observação (opcional)">
          <Entrada name="observacao" placeholder={tipo === "produto" ? "Ex.: copo caiu no balcão" : "Ex.: lote venceu 15/11"} maxLength={300} />
        </Campo>
        <Botao type="submit" disabled={ocupado}>
          {ocupado ? "Gravando..." : "Anotar perda"}
        </Botao>
      </div>
      {tipo === "produto" && (
        <p className="text-xs text-slate-500">O sistema baixa como perda cada insumo da ficha técnica do produto, pelo custo de hoje de cada um.</p>
      )}
      {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
    </form>
  );
}
