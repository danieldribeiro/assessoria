"use client";

import { useRef, useState, useTransition, type KeyboardEvent } from "react";
import { avisar } from "@/components/avisos";
import { Botao, classeInput, cx } from "@/components/ui";
import { custoDaCompra, fatorMedida, medidaDeCompra, medidaPadronizada, menorUnidade, opcoesMedida, type ItemEstoque } from "@/lib/financeiro/estoque";
import { lerNumeroBR, paraCampoBR } from "@/lib/numeros";
import { mudarUnidadeInsumo } from "@/server/estoque";

const real = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 6 });
const qtd = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });

// 36,9 aparece como 36,90; custo médio de nota pode ter até 4 casas.
const precoParaCampo = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : v.toLocaleString("pt-BR", { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 4 });

type Insumo = Pick<ItemEstoque, "id" | "nome" | "unidade" | "custo_unitario" | "conteudo" | "conteudo_medida" | "compra_preco" | "compra_quantidade" | "compra_medida">;

// Preço de compra de um insumo (0031): R$ 36,90 por 1 kg → R$ 0,0369 por g. Campos do formulário da aba Insumos.
export function CompraInsumo({ item }: { item: Insumo }) {
  const opcoes = opcoesMedida(item).map((o) => o.medida);
  const inicial = item.compra_medida && opcoes.includes(item.compra_medida) ? item.compra_medida : medidaDeCompra(item.unidade);
  const [preco, setPreco] = useState(precoParaCampo(item.compra_preco));
  const [quantidade, setQuantidade] = useState(paraCampoBR(item.compra_quantidade ?? 1));
  const [medida, setMedida] = useState(opcoes.includes(inicial) ? inicial : opcoes[0]);

  const p = lerNumeroBR(preco);
  const q = lerNumeroBR(quantidade);
  const custo = p.estado === "valido" && q.estado !== "invalido" ? custoDaCompra(item, p.valor, q.estado === "valido" ? q.valor : 1, medida) : null;
  // Contado em un, mas com peso ou volume informado (1 un = 1 L): mostra também o custo por ml.
  const menor = menorUnidade(item.conteudo_medida ?? "");
  const porMenor = custo !== null && item.conteudo && !medidaPadronizada(item.unidade) ? custo / (item.conteudo * (fatorMedida(item.conteudo_medida, menor) ?? 0)) : null;

  return (
    <div>
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-slate-400">R$</span>
        <span className="w-24 shrink-0">
          <input
            name={`preco_${item.id}`}
            value={preco}
            onChange={(e) => setPreco(e.target.value)}
            inputMode="decimal"
            placeholder="0,00"
            aria-label={`Preço de compra de ${item.nome}`}
            className={cx(classeInput, "px-2 py-1 text-right tabular-nums")}
          />
        </span>
        <span className="text-xs text-slate-500">por</span>
        <span className="w-16 shrink-0">
          <input
            name={`quantidade_${item.id}`}
            value={quantidade}
            onChange={(e) => setQuantidade(e.target.value)}
            inputMode="decimal"
            placeholder="1"
            aria-label={`Quantidade comprada de ${item.nome}`}
            className={cx(classeInput, "px-2 py-1 text-right tabular-nums")}
          />
        </span>
        {opcoes.length > 1 ? (
          <span className="w-20 shrink-0">
            <select
              name={`compra_medida_${item.id}`}
              value={medida}
              onChange={(e) => setMedida(e.target.value)}
              aria-label={`Medida da compra de ${item.nome}`}
              className={cx(classeInput, "px-2 py-1")}
            >
              {opcoes.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </span>
        ) : (
          <>
            <input type="hidden" name={`compra_medida_${item.id}`} value={medida} />
            <span className="whitespace-nowrap text-xs text-slate-500">{medida}</span>
          </>
        )}
      </div>
      <p className="mt-1 whitespace-nowrap text-xs tabular-nums text-slate-500">
        {custo === null ? (
          "sem custo"
        ) : (
          <>
            = <strong className="font-medium text-slate-700">{real.format(custo)}</strong> por {item.unidade}
            {porMenor !== null && Number.isFinite(porMenor) && (
              <>
                {" "}
                · {real.format(porMenor)} por {menor}
              </>
            )}
          </>
        )}
      </p>
    </div>
  );
}

// Passar um insumo contado em porção, unidade ou pacote para g, ml ou un, com a prévia de como ficam as fichas.
export function MudarUnidade({ item, fichas }: { item: Insumo; fichas: { produto: string; quantidade: number }[] }) {
  const dialogo = useRef<HTMLDialogElement>(null);
  const [aberto, setAberto] = useState(false);
  const [unidade, setUnidade] = useState("g");
  const [fator, setFator] = useState("");
  const [erro, setErro] = useState<string>();
  const [ocupado, iniciar] = useTransition();
  const opcoes = ["g", "ml", "un"].filter((u) => u !== item.unidade.trim().toLowerCase());
  const lido = lerNumeroBR(fator);
  const vale = lido.estado === "valido" && lido.valor > 0 ? lido.valor : null;

  function abrir() {
    // Com o conteúdo já informado (1 un = 1 L), a resposta vem pronta.
    const menor = menorUnidade(item.conteudo_medida ?? "");
    const pronta = item.conteudo && opcoes.includes(menor) ? item.conteudo * (fatorMedida(item.conteudo_medida, menor) ?? 1) : null;
    setUnidade(pronta ? menor : opcoes[0]);
    setFator(paraCampoBR(pronta));
    setErro(undefined);
    setAberto(true);
    dialogo.current?.showModal();
  }

  function gravar() {
    if (vale === null) return setErro(`Informe quanto vale 1 ${item.unidade}, maior que zero.`);
    iniciar(async () => {
      const r = await mudarUnidadeInsumo(item.id, unidade, vale);
      if (r?.erro) return setErro(r.erro);
      dialogo.current?.close();
      avisar(`${item.nome} agora é medido em ${unidade}`);
    });
  }

  // O diálogo fica dentro do formulário de custos: Enter aqui não pode salvar a tabela inteira.
  function tecla(e: KeyboardEvent) {
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    if (!ocupado) gravar();
  }

  return (
    <>
      <button type="button" onClick={abrir} className="text-xs font-medium text-marca-700 hover:underline">
        mudar para g, ml ou un
      </button>
      <dialog
        ref={dialogo}
        onClose={() => setAberto(false)}
        onKeyDown={tecla}
        className="m-auto w-full max-w-lg whitespace-normal rounded-xl bg-superficie p-0 text-left text-slate-700 shadow-xl"
      >
        {aberto && (
          <div className="space-y-4 px-5 py-5 text-sm">
            <h2 className="text-base font-semibold text-slate-900">Mudar a unidade de {item.nome}</h2>
            <p>
              Hoje ele é medido em <strong>{item.unidade}</strong>. Diga quanto vale 1 {item.unidade}, e o Axis converte o custo, as
              fichas, as perdas, as notas e as contagens em rascunho. Nenhum valor em reais muda.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span>1 {item.unidade} vale</span>
              <span className="w-28 shrink-0">
                <input
                  value={fator}
                  onChange={(e) => setFator(e.target.value)}
                  inputMode="decimal"
                  placeholder="0"
                  aria-label={`Quanto vale 1 ${item.unidade}`}
                  className={cx(classeInput, "text-right tabular-nums")}
                />
              </span>
              <span className="w-20 shrink-0">
                <select value={unidade} onChange={(e) => setUnidade(e.target.value)} aria-label="Nova unidade" className={classeInput}>
                  {opcoes.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </span>
            </div>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Confira pelo preço: se o custo de hoje é o preço do quilo, 1 {item.unidade} vale 1000 g. Se as fichas já estão em gramas, vale 1.
              Depois de mudar para g ou ml não dá para voltar.
            </p>
            {vale !== null && (
              <div className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs">
                {item.custo_unitario !== null && (
                  <p>
                    Custo: {real.format(item.custo_unitario)} por {item.unidade} → <strong>{real.format(item.custo_unitario / vale)}</strong> por {unidade}
                  </p>
                )}
                {fichas.slice(0, 8).map((f) => (
                  <p key={f.produto}>
                    {f.produto}: {qtd.format(f.quantidade)} {item.unidade} →{" "}
                    <strong>
                      {qtd.format(f.quantidade * vale)} {unidade}
                    </strong>
                  </p>
                ))}
                {fichas.length > 8 && <p>e mais {fichas.length - 8} fichas.</p>}
                {fichas.length === 0 && <p>Nenhuma ficha usa este insumo.</p>}
              </div>
            )}
            {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{erro}</p>}
            <div className="flex justify-end gap-3">
              <Botao type="button" variante="secundario" onClick={() => dialogo.current?.close()}>
                Cancelar
              </Botao>
              <Botao type="button" onClick={gravar} disabled={ocupado || vale === null}>
                {ocupado ? "Convertendo…" : "Mudar unidade"}
              </Botao>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
