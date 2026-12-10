// Arquivos das notas fiscais (0029): o que se aceita e onde fica no armazenamento "notas-fiscais".
import { caminhoDoArquivo, extensaoDe } from "@/lib/envios";

export const EXTENSOES_NOTA = ["pdf", "xml", "jpg", "jpeg", "png"] as const;
export const ACEITA_NOTA = EXTENSOES_NOTA.map((e) => `.${e}`).join(",");
export const TAMANHO_MAXIMO_NOTA = 10 * 1024 * 1024;

export function problemaNoArquivoNota(nome: string, tamanho: number) {
  if (!(EXTENSOES_NOTA as readonly string[]).includes(extensaoDe(nome))) return "Formato não aceito. Envie PDF, XML, JPG ou PNG.";
  if (tamanho > TAMANHO_MAXIMO_NOTA) return "O arquivo passou de 10 MB.";
  if (tamanho === 0) return "O arquivo está vazio.";
  return null;
}

// <empresa>/<nota>/<id>-<nome>.<ext>: a primeira pasta é a empresa (regra do armazenamento), a segunda a nota.
export const caminhoArquivoNota = (empresaId: string, notaId: string, nome: string, id: string) => caminhoDoArquivo(`${empresaId}/${notaId}`, nome, id);
