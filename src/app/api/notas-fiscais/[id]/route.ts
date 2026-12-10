import { NextResponse } from "next/server";
import { criarCliente } from "@/lib/supabase/server";

const TIPOS: Record<string, string> = { pdf: "application/pdf", xml: "application/xml", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };

// Arquivo de uma nota fiscal (0029). O banco confere se a pessoa pode ver o financeiro da empresa (RLS).
// O arquivo vem por este endereço (mesmo site), para abrir dentro da janela do Axis; ?baixar=1 baixa.
export async function GET(pedido: Request, { params }: RouteContext<"/api/notas-fiscais/[id]">) {
  const { id } = await params;
  const supabase = await criarCliente();
  const { data } = await supabase.from("fin_notas_arquivos").select("caminho, nome_arquivo").eq("id", id).maybeSingle();
  if (!data) return new NextResponse("Arquivo não encontrado.", { status: 404 });
  const { caminho, nome_arquivo } = data as { caminho: string; nome_arquivo: string };
  const { data: arquivo, error } = await supabase.storage.from("notas-fiscais").download(caminho);
  if (error || !arquivo) return new NextResponse("Não foi possível abrir o arquivo agora.", { status: 502 });
  const ext = nome_arquivo.slice(nome_arquivo.lastIndexOf(".") + 1).toLowerCase();
  // Só PDF e imagem abrem na tela; XML (e qualquer outro) sempre baixa, para nunca rodar como página do Axis.
  const baixar = new URL(pedido.url).searchParams.has("baixar") || !["pdf", "jpg", "jpeg", "png"].includes(ext);
  const nome = encodeURIComponent(nome_arquivo);
  return new NextResponse(arquivo.stream(), {
    headers: {
      "Content-Type": TIPOS[ext] ?? "application/octet-stream",
      "Content-Disposition": `${baixar ? "attachment" : "inline"}; filename*=UTF-8''${nome}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
