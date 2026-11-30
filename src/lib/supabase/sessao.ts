import "server-only";
import { cache } from "react";
import { criarCliente } from "@/lib/supabase/server";

// Quem está logado, lido do token da sessão. getClaims confere a assinatura do token: com as chaves assimétricas do
// Supabase isso é feito aqui mesmo, sem ida ao servidor de login (getUser sempre ia, ~0,4 s cada vez); com a chave
// antiga, ele mesmo consulta o servidor, como antes. cache: uma leitura só por carregamento de página.
export const usuarioDaSessao = cache(async (): Promise<{ id: string; email: string } | null> => {
  const supabase = await criarCliente();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : "" };
});
