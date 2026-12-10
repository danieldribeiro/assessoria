import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { caminhoArquivoNota, problemaNoArquivoNota } from "@/lib/financeiro/arquivos-nota";
import { lerNotaFiscal, raizCnpj } from "@/lib/financeiro/notas";
import { cabecalhoDoPdf, cabecalhoDoXml, itensComDePara, type CabecalhoNota, type DadosPdf } from "@/lib/financeiro/notas-entrada";
import { criarClienteAdmin } from "@/lib/supabase/admin";

// Entrada automática de notas fiscais (pedido de 10/12/2026): a rotina que lê o e-mail da empresa manda aqui cada nota
// (o XML e/ou o PDF da DANFE). A nota entra em Notas fiscais aguardando o recebimento, sem pagamento, com os arquivos.
// Nota que já existe (mesma chave) não duplica: só ganha os arquivos que faltam.
// Acesso: cabeçalho Authorization: Bearer <AXIS_NOTAS_SEGREDO> (variável na Vercel, 32+ caracteres). Grava com a chave de
// serviço (SUPABASE_SERVICE_ROLE_KEY), porque quem chama é a rotina, não uma pessoa logada.
// Corpo (multipart/form-data): empresa (id), xml (arquivo, opcional), pdf (arquivo, opcional),
// dados (JSON, só para nota que veio só em PDF: chave, numero, serie, emissao, emitente_nome, emitente_documento, valor_total).
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ARQUIVO = 4 * 1024 * 1024; // a Vercel aceita até 4,5 MB por pedido
const resposta = (corpo: Record<string, unknown>, status = 200) => NextResponse.json(corpo, { status });

function autorizado(req: Request) {
  const segredo = process.env.AXIS_NOTAS_SEGREDO ?? "";
  if (segredo.length < 32) return null;
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  const a = Buffer.from(token);
  const b = Buffer.from(segredo);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const ok = autorizado(req);
  if (ok === null) return resposta({ erro: "Entrada de notas desligada: falta AXIS_NOTAS_SEGREDO na Vercel." }, 503);
  if (!ok) return resposta({ erro: "Não autorizado." }, 401);
  const admin = criarClienteAdmin();
  if (!admin) return resposta({ erro: "Falta SUPABASE_SERVICE_ROLE_KEY na Vercel." }, 503);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return resposta({ erro: "Envie multipart/form-data com empresa, xml e/ou pdf." }, 400);
  }
  const empresaId = String(form.get("empresa") ?? "");
  const xml = form.get("xml");
  const pdf = form.get("pdf");
  const arquivos = [xml, pdf].filter((a): a is File => a instanceof File && a.size > 0);
  if (!UUID.test(empresaId)) return resposta({ erro: "Informe o id da empresa." }, 400);
  if (!arquivos.length) return resposta({ erro: "Envie o XML ou o PDF da nota." }, 400);
  for (const a of arquivos) {
    if (a.size > MAX_ARQUIVO) return resposta({ erro: `${a.name}: arquivo grande demais (máximo 4 MB).` }, 413);
    const problema = problemaNoArquivoNota(a.name, a.size);
    if (problema) return resposta({ erro: `${a.name}: ${problema}` }, 400);
  }

  const { data: empresa } = await admin.from("empresas").select("id, estoque_ativo").eq("id", empresaId).maybeSingle();
  if (!empresa) return resposta({ erro: "Empresa não encontrada." }, 404);

  // Cabeçalho: do XML quando vier (é o dado oficial); senão, dos dados que a rotina leu do PDF.
  let cab: CabecalhoNota;
  let lida: ReturnType<typeof lerNotaFiscal> | null = null;
  if (xml instanceof File && xml.size > 0) {
    lida = lerNotaFiscal(await xml.text());
    if ("erro" in lida) return resposta({ erro: lida.erro }, 422);
    cab = cabecalhoDoXml(lida);
  } else {
    let dados: DadosPdf = {};
    try {
      dados = JSON.parse(String(form.get("dados") ?? "{}"));
    } catch {
      return resposta({ erro: "dados: JSON inválido." }, 400);
    }
    const c = cabecalhoDoPdf(dados);
    if ("erro" in c) return resposta({ erro: c.erro }, 422);
    cab = c;
  }
  if (!cab.chave) return resposta({ erro: "Nota sem chave de acesso: não dá para evitar duplicata." }, 422);

  // Já existe? Só completa os arquivos.
  const { data: existente } = await admin
    .from("fin_estoque_notas")
    .select("id")
    .eq("empresa_id", empresaId)
    .eq("tipo", cab.tipo)
    .eq("chave", cab.chave)
    .maybeSingle();
  let notaId = existente?.id as string | undefined;
  const situacao = notaId ? "ja_existia" : "criada";

  if (!notaId) {
    const contraparte = await fornecedor(admin, empresaId, cab);
    if (typeof contraparte === "object") return resposta(contraparte, 500);
    let notaProduto: string | null = null;
    if (cab.tipo === "servico" && cab.nota_referida) {
      const { data: refs } = await admin
        .from("fin_estoque_notas")
        .select("id, numero, emitente_documento")
        .eq("empresa_id", empresaId)
        .eq("tipo", "produto")
        .order("criado_em", { ascending: false })
        .limit(300);
      notaProduto =
        (refs ?? []).find((r) => r.numero && String(Number(r.numero)) === cab.nota_referida && (!cab.emitente_documento || raizCnpj(r.emitente_documento) === raizCnpj(cab.emitente_documento)))?.id ??
        null;
    }
    const { data: nova, error } = await admin
      .from("fin_estoque_notas")
      .insert({
        empresa_id: empresaId,
        tipo: cab.tipo,
        chave: cab.chave,
        numero: cab.numero,
        serie: cab.serie,
        emissao: cab.emissao,
        entrada: null,
        contraparte_id: contraparte,
        emitente_documento: cab.emitente_documento,
        emitente_nome: cab.emitente_nome,
        valor_total: cab.valor_total / 100,
        valor_frete: cab.valor_frete / 100,
        nota_produto_id: notaProduto,
        origem: lida ? "xml" : "manual",
        arquivo_nome: arquivos[0].name.slice(0, 200),
        informacoes: cab.informacoes,
        pedido: cab.pedido,
        observacoes: "Recebida por e-mail",
      })
      .select("id")
      .single();
    if (error || !nova) {
      console.error(error);
      return resposta({ erro: `Não consegui gravar a nota: ${error?.message ?? "sem resposta"}` }, 500);
    }
    notaId = nova.id as string;

    // Itens da NF-e: com o estoque ligado, já ligados aos insumos que o de-para deste fornecedor conhece.
    if (lida && !("erro" in lida) && lida.tipo === "produto" && lida.itens.length) {
      const { data: depara } = empresa.estoque_ativo
        ? await admin.from("fin_estoque_depara").select("fornecedor, chave, item_id, fator, ignorar").eq("empresa_id", empresaId)
        : { data: [] };
      const itens = itensComDePara(lida.itens, cab.emitente_documento, depara ?? []).map((i) => ({
        ...i,
        quantidade: i.quantidade > 0 ? i.quantidade : 1,
        empresa_id: empresaId,
        nota_id: notaId,
      }));
      const { error: e } = await admin.from("fin_estoque_notas_itens").insert(itens);
      if (e) {
        await admin.from("fin_estoque_notas").delete().eq("id", notaId);
        console.error(e);
        return resposta({ erro: `Não consegui gravar os itens da nota: ${e.message}` }, 500);
      }
    }
  }

  // Arquivos: os que a nota ainda não tem (pelo nome).
  const { data: jaTem } = await admin.from("fin_notas_arquivos").select("nome_arquivo").eq("nota_id", notaId);
  const nomes = new Set((jaTem ?? []).map((a) => String(a.nome_arquivo).toLowerCase()));
  const guardados: string[] = [];
  for (const a of arquivos) {
    if (nomes.has(a.name.toLowerCase())) continue;
    const caminho = caminhoArquivoNota(empresaId, notaId, a.name, crypto.randomUUID());
    const tipo = /\.xml$/i.test(a.name) ? "application/xml" : /\.pdf$/i.test(a.name) ? "application/pdf" : a.type || "application/octet-stream";
    const { error: e1 } = await admin.storage.from("notas-fiscais").upload(caminho, a, { contentType: tipo, upsert: false });
    if (e1) return resposta({ erro: `Nota ${situacao === "criada" ? "criada" : "já existia"}, mas o arquivo ${a.name} não subiu: ${e1.message}`, nota_id: notaId }, 500);
    const { error: e2 } = await admin
      .from("fin_notas_arquivos")
      .insert({ empresa_id: empresaId, nota_id: notaId, caminho, nome_arquivo: a.name.slice(0, 200), tamanho: a.size, enviado_por: null });
    if (e2) {
      await admin.storage.from("notas-fiscais").remove([caminho]);
      return resposta({ erro: `O arquivo ${a.name} não foi registrado: ${e2.message}`, nota_id: notaId }, 500);
    }
    guardados.push(a.name);
  }

  return resposta({
    ok: true,
    situacao,
    nota_id: notaId,
    tipo: cab.tipo,
    numero: cab.numero,
    emitente: cab.emitente_nome,
    valor: cab.valor_total / 100,
    arquivos_guardados: guardados,
  });
}

// Fornecedor da nota: o cadastrado com o mesmo CNPJ (ou a mesma raiz), ou o mesmo nome; senão, cadastra.
async function fornecedor(admin: NonNullable<ReturnType<typeof criarClienteAdmin>>, empresaId: string, cab: CabecalhoNota): Promise<string | { erro: string }> {
  const { data: todos } = await admin.from("fin_contrapartes").select("id, nome, documento, ativa").eq("empresa_id", empresaId);
  const lista = (todos ?? []) as { id: string; nome: string; documento: string | null; ativa: boolean }[];
  const doc = cab.emitente_documento;
  const nome = cab.emitente_nome.trim().toLowerCase();
  const achado =
    (doc && lista.find((c) => c.documento === doc)) ||
    (doc?.length === 14 && lista.find((c) => c.documento?.length === 14 && raizCnpj(c.documento) === raizCnpj(doc))) ||
    lista.find((c) => c.nome.trim().toLowerCase() === nome);
  if (achado) return achado.id;
  const { data, error } = await admin
    .from("fin_contrapartes")
    .insert({ empresa_id: empresaId, nome: cab.emitente_nome, tipo: "fornecedor", documento: doc && [11, 14].includes(doc.length) ? doc : null })
    .select("id")
    .single();
  if (error || !data) return { erro: `Não consegui cadastrar o fornecedor: ${error?.message ?? "sem resposta"}` };
  return data.id as string;
}
