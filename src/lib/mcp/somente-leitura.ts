// Trava de segurança do conector: o cliente do Supabase usado pelo Claude só deixa sair leituras e, como única gravação,
// o lançamento previsto da ferramenta criar_lancamento_previsto (a função fin_lancar e a ligação do lançamento com a
// nota fiscal). Alterar, apagar ou gravar qualquer outra coisa é recusado antes de chegar ao banco.

const FUNCOES_DE_LEITURA = new Set(["fin_saldos", "fin_fluxo_caixa"]);
const FUNCOES_DE_GRAVACAO = new Set(["fin_lancar"]);
const TABELAS_DE_INCLUSAO = new Set(["fin_estoque_notas_lancamentos"]);

export function requisicaoDeLeitura(url: string, metodo: string) {
  const m = metodo.toUpperCase();
  if (m === "GET" || m === "HEAD") return true;
  if (m !== "POST") return false;
  const caminho = new URL(url).pathname;
  const rpc = caminho.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/);
  return !!rpc && FUNCOES_DE_LEITURA.has(rpc[1]);
}

// As gravações liberadas: só inclusões (POST), nunca alteração (PATCH/PUT) nem exclusão (DELETE).
export function gravacaoPermitida(url: string, metodo: string) {
  if (metodo.toUpperCase() !== "POST") return false;
  const caminho = new URL(url).pathname;
  const rpc = caminho.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/);
  if (rpc) return FUNCOES_DE_GRAVACAO.has(rpc[1]);
  const tabela = caminho.match(/^\/rest\/v1\/([a-z0-9_]+)$/);
  return !!tabela && TABELAS_DE_INCLUSAO.has(tabela[1]);
}

export function fetchSomenteLeitura(base: typeof fetch = fetch): typeof fetch {
  return async (entrada, init) => {
    const pedido = entrada instanceof Request ? entrada : null;
    const url = pedido ? pedido.url : String(entrada);
    const metodo = init?.method ?? pedido?.method ?? "GET";
    if (!requisicaoDeLeitura(url, metodo) && !gravacaoPermitida(url, metodo)) {
      throw new Error("O conector do Claude só lê e cria lançamentos previstos: esta operação foi bloqueada.");
    }
    return base(entrada, init);
  };
}
