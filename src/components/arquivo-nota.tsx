"use client";

import { createBrowserClient } from "@supabase/ssr";
import { Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { avisar } from "@/components/avisos";
import { classeBotao, cx } from "@/components/ui";
import { ACEITA_NOTA, caminhoArquivoNota, problemaNoArquivoNota } from "@/lib/financeiro/arquivos-nota";
import { SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/config";
import { registrarArquivoNota } from "@/server/estoque";

// Sobe o arquivo do navegador direto para o armazenamento privado "notas-fiscais" e registra na nota.
// Devolve o motivo quando não deu.
export async function guardarArquivoNota(empresaId: string, notaId: string, arquivo: File): Promise<string | null> {
  const problema = problemaNoArquivoNota(arquivo.name, arquivo.size);
  if (problema) return problema;
  const supabase = createBrowserClient(SUPABASE_URL!, SUPABASE_KEY!);
  const caminho = caminhoArquivoNota(empresaId, notaId, arquivo.name, crypto.randomUUID());
  const tipo = arquivo.type || (/\.xml$/i.test(arquivo.name) ? "application/xml" : "application/octet-stream");
  const { error } = await supabase.storage.from("notas-fiscais").upload(caminho, arquivo, { contentType: tipo, upsert: false });
  if (error) return "não foi possível guardar o arquivo. Tente de novo.";
  const r = await registrarArquivoNota(empresaId, notaId, { caminho, nome: arquivo.name, tamanho: arquivo.size });
  return r?.erro ?? null;
}

// Botão "Anexar arquivo" de uma nota já gravada (PDF da DANFE, XML, foto do canhoto...).
export function AnexarArquivoNota({ empresaId, notaId }: { empresaId: string; notaId: string }) {
  const entrada = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState<string | null>(null);
  const router = useRouter();

  async function enviar(arquivos: File[]) {
    let guardados = 0;
    for (const a of arquivos) {
      setEnviando(a.name);
      const falha = await guardarArquivoNota(empresaId, notaId, a);
      if (falha) avisar(`${a.name}: ${falha}`, "erro");
      else guardados++;
    }
    setEnviando(null);
    if (entrada.current) entrada.current.value = "";
    if (guardados) {
      avisar(guardados === 1 ? "Arquivo guardado" : `${guardados} arquivos guardados`);
      router.refresh();
    }
  }

  return (
    <label className={cx(classeBotao("secundario", true), "cursor-pointer", enviando && "pointer-events-none opacity-60")}>
      <Paperclip />
      <span className="max-w-40 truncate">{enviando ? `Guardando ${enviando}…` : "Anexar arquivo"}</span>
      <input
        ref={entrada}
        type="file"
        multiple
        accept={ACEITA_NOTA}
        className="sr-only"
        disabled={!!enviando}
        onChange={(e) => {
          const lista = Array.from(e.target.files ?? []);
          if (lista.length) enviar(lista);
        }}
      />
    </label>
  );
}
