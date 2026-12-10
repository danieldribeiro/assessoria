"use client";

import { Download, FileText, X } from "lucide-react";
import { useRef, useState } from "react";
import { classeBotao } from "@/components/ui";

type Arquivo = { id: string; nome_arquivo: string };
const naTela = (nome: string) => /\.(pdf|jpe?g|png)$/i.test(nome);

// Abre o arquivo da nota numa janela por cima da tela, sem sair do Axis. PDF e foto aparecem ali; XML só baixa.
export function VerArquivoNota({ arquivo, titulo, rotulo }: { arquivo: Arquivo; titulo: string; rotulo?: string }) {
  const dialogo = useRef<HTMLDialogElement>(null);
  const [aberto, setAberto] = useState(false);
  const url = `/api/notas-fiscais/${arquivo.id}`;
  const imagem = /\.(jpe?g|png)$/i.test(arquivo.nome_arquivo);

  if (!naTela(arquivo.nome_arquivo)) {
    return (
      <a href={`${url}?baixar=1`} className="flex items-center gap-1 font-medium text-marca-700 hover:underline" title="Baixar o XML">
        <Download className="size-3.5" />
        <span className="max-w-56 truncate">{rotulo ?? arquivo.nome_arquivo}</span>
      </a>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setAberto(true);
          dialogo.current?.showModal();
        }}
        className="flex items-center gap-1 font-medium text-marca-700 hover:underline"
      >
        <FileText className="size-3.5" />
        <span className="max-w-56 truncate">{rotulo ?? arquivo.nome_arquivo}</span>
      </button>
      <dialog
        ref={dialogo}
        onClose={() => setAberto(false)}
        onClick={(e) => e.target === dialogo.current && dialogo.current?.close()}
        className="m-auto h-[92dvh] w-[min(64rem,96vw)] max-h-none max-w-none rounded-xl bg-superficie p-0 text-left shadow-2xl backdrop:bg-slate-900/50"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
            <p className="min-w-0 truncate text-sm font-semibold text-slate-900">
              {titulo} <span className="font-normal text-slate-500">· {arquivo.nome_arquivo}</span>
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <a href={`${url}?baixar=1`} className={classeBotao("fantasma", true)}>
                <Download />
                Baixar
              </a>
              <button type="button" onClick={() => dialogo.current?.close()} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Fechar">
                <X className="size-4" />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 bg-slate-100">
            {aberto &&
              (imagem ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt={arquivo.nome_arquivo} className="mx-auto h-full w-auto max-w-full object-contain" />
              ) : (
                <iframe src={url} title={arquivo.nome_arquivo} className="h-full w-full" />
              ))}
          </div>
        </div>
      </dialog>
    </>
  );
}
