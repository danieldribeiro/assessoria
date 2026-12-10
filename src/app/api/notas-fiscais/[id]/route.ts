import { NextResponse } from "next/server";
import { criarCliente } from "@/lib/supabase/server";

// Abrir o arquivo de uma nota fiscal (0029): o banco confere se a pessoa pode ver o financeiro da empresa (RLS) e o
// link vale um minuto. PDF e imagem abrem no navegador; XML é baixado.
export async function GET(_pedido: Request, { params }: RouteContext<"/api/notas-fiscais/[id]">) {
  const { id } = await params;
  const supabase = await criarCliente();
  const { data } = await supabase.from("fin_notas_arquivos").select("caminho, nome_arquivo").eq("id", id).maybeSingle();
  if (!data) return new NextResponse("Arquivo não encontrado.", { status: 404 });
  const { caminho, nome_arquivo } = data as { caminho: string; nome_arquivo: string };
  const baixar = /\.xml$/i.test(nome_arquivo);
  const { data: link, error } = await supabase.storage.from("notas-fiscais").createSignedUrl(caminho, 60, baixar ? { download: nome_arquivo } : undefined);
  if (error || !link) return new NextResponse("Não foi possível abrir o arquivo agora.", { status: 502 });
  return NextResponse.redirect(link.signedUrl);
}
