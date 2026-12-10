import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SUPABASE_KEY, SUPABASE_URL, variaveisFaltando } from "@/lib/supabase/config";

// Sem as variáveis do Supabase nada funciona; melhor dizer o que falta do que um erro 500 genérico.
function paginaConfiguracao(faltando: string[]) {
  const itens = faltando.map((v) => `<li><code>${v}</code></li>`).join("");
  return new NextResponse(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Configuração pendente</title>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 16px;color:#0f172a">
<h1 style="font-size:20px">Configuração pendente</h1>
<p>O sistema não encontrou estas variáveis de ambiente:</p><ul>${itens}</ul>
<p>Na Vercel, abra <b>Settings → Environment Variables</b>, cadastre-as com os valores de
<b>Supabase → Project Settings → API</b> e depois faça um novo deploy
(<b>Deployments → ⋯ → Redeploy</b>). As variáveis só valem a partir do próximo deploy.</p>
</body></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

// Renova a sessão do Supabase e manda quem não está logado para /login.
// /auth/confirmar recebe o link de acesso da central e precisa abrir sem sessão.
export async function proxy(request: NextRequest) {
  const faltando = variaveisFaltando();
  if (faltando.length) return paginaConfiguracao(faltando);

  // Conector do Claude: cada pedido traz o próprio token, sem cookies nem tela de login.
  const caminho = request.nextUrl.pathname;
  if (caminho.startsWith("/api/mcp") || caminho.startsWith("/.well-known/")) return NextResponse.next();
  // Aviso de "fora do ar": o serviço de monitoramento chama sem login.
  if (caminho === "/api/saude") return NextResponse.next();
  // Entrada automática de notas fiscais: a rotina do e-mail chama com a chave própria (AXIS_NOTAS_SEGREDO), sem login.
  if (caminho === "/api/notas-fiscais/receber") return NextResponse.next();

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    SUPABASE_URL!,
    SUPABASE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
          Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
        },
      },
    },
  );

  // getClaims renova a sessão quando precisa e confere o token; com chaves assimétricas, sem ida ao servidor de login.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims?.sub ? data.claims : null;

  const naLogin = caminho.startsWith("/login");
  if (!user && !naLogin && !caminho.startsWith("/auth/")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (user && naLogin) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  return response;
}

// /_vercel/... é o Vercel Analytics: não precisa de login nem de sessão.
export const config = {
  matcher: ["/((?!_next/static|_next/image|_vercel|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
