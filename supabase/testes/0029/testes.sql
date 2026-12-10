-- Testes da 0029 (notas fiscais: recebimento, competência dos lançamentos, arquivos, empresa sem estoque).
-- Ajudantes iguais aos dos testes da 0026.

create temp table if not exists _casos (n serial, caso text, esperado text, pessoa text, sql text, antes text);

-- Pessoas: equipe (a1), cliente com central da Clínica Teste A (c1), cliente sem acesso (c2) e sem login (anon).
create or replace function pg_temp.executar(p_pessoa text, p_sql text, p_antes text) returns text language plpgsql as $$
declare v text; v_id uuid;
begin
  begin
    if p_antes is not null then execute p_antes; end if;
    if p_pessoa is not null then
      v_id := case p_pessoa when 'equipe' then '00000000-0000-0000-0000-0000000000a1'
                            when 'cliente_a' then '00000000-0000-0000-0000-0000000000c1'
                            when 'cliente_b' then '00000000-0000-0000-0000-0000000000c2' end;
      perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', case when v_id is null then 'anon' else 'authenticated' end,
        'email', case p_pessoa when 'equipe' then 'equipe@teste.local' when 'cliente_a' then 'cliente.a@teste.local'
                               when 'cliente_b' then 'cliente.b@teste.local' else '' end)::text, true);
      perform set_config('request.jwt.claim.sub', coalesce(v_id::text, ''), true);
      perform set_config('role', case when v_id is null then 'anon' else 'authenticated' end, true);
    end if;
    if p_sql ~* '^\s*(select|with)\M' then
      execute p_sql into v;
      v := coalesce(v, 'nulo');
    else
      execute p_sql;
      v := 'aceito';
    end if;
    set constraints all immediate; -- confere a soma exata do rateio agora, sem esperar o fim da transação
    raise exception using errcode = 'P0001', message = '__desfazer__';
  exception
    when check_violation or unique_violation or foreign_key_violation then
      get stacked diagnostics v = constraint_name;
      v := 'recusado:' || v;
    when not_null_violation then
      get stacked diagnostics v = column_name;
      v := 'recusado:nulo:' || v;
    when insufficient_privilege then
      v := 'sem_permissao';
    when raise_exception then
      if sqlerrm <> '__desfazer__' then raise; end if;
  end;
  return v;
end;
$$;

create or replace function pg_temp.id(p text) returns text language sql as $$ select '00000000-0000-0000-0000-00000000' || p $$;
create or replace function pg_temp.emp(p text) returns text language sql as $$ select '00000000-0000-0000-0000-0000000000' || p $$;

-- Roda a ação e depois confere a consulta, num bloco só. Devolve 'aceito' se a consulta der o esperado.
create or replace function pg_temp.confere(p_acao text, p_consulta text, p_esperado text) returns text language sql as $corpo$
  select format($f$do $d$ declare v text; begin %s; v := (%s)::text;
    if v is distinct from %L then raise exception 'x' using errcode = 'check_violation', constraint = 'obtido=' || coalesce(v, 'nulo'); end if; end $d$$f$,
    p_acao, p_consulta, p_esperado);
$corpo$;

-- Base (como superusuário): insumos Café (kg, R$ 100) e Copo (un, R$ 0,50), uma conta de caixa e uma conta de despesa.
create or replace function pg_temp.base() returns text language sql as $f$ select $a$
  insert into public.fin_estoque_itens (id, empresa_id, nome, unidade, custo_unitario) values
    ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000e1', 'Café', 'kg', 100),
    ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000000e1', 'Copo', 'un', 0.5);
  insert into public.fin_contas_caixa (id, empresa_id, nome, tipo, saldo_inicial, data_saldo_inicial) values
    ('00000000-0000-0000-0000-00000000c101', '00000000-0000-0000-0000-0000000000e1', 'Banco A', 'banco', 0, '2026-09-01');
  insert into public.fin_contas (id, empresa_id, conta_pai_id, codigo, nome, tipo, natureza, classificacao, comportamento_caixa, dre_secao) values
    ('00000000-0000-0000-0000-00000000f103', '00000000-0000-0000-0000-0000000000e1', null, '6', 'Despesas', 'grupo', null, null, null, 8),
    ('00000000-0000-0000-0000-00000000f104', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f103', '6.01', 'Compras', 'analitica', 'despesa', 'despesa_operacional', 'operacional', 8)
$a$ $f$;

-- NF-e fictícia: 5 pct de café (R$ 300) e 2 caixas de 50 copos (R$ 100), frete R$ 15, total R$ 415.
create or replace function pg_temp.nf(p_extra text default '{}', p_chave text default 'A1', p_doc text default '00000000000191') returns text language sql as $f$
  select (jsonb_build_object('tipo', 'produto', 'chave', p_chave, 'numero', '1', 'emissao', '2026-10-09', 'entrada', '2026-10-10',
    'emitente_documento', p_doc, 'emitente_nome', 'Fornecedor Fictício', 'valor_total', 415, 'valor_frete', 15, 'origem', 'xml',
    'itens', jsonb_build_array(
      jsonb_build_object('codigo', 'CAF', 'descricao', 'CAFE 1KG', 'unidade', 'PCT', 'quantidade', 5, 'valor', 300, 'item_id', '00000000-0000-0000-0000-00000000d001', 'fator', 1),
      jsonb_build_object('codigo', 'COPO', 'descricao', 'COPO C/50', 'unidade', 'CX', 'quantidade', 2, 'valor', 100, 'item_id', '00000000-0000-0000-0000-00000000d002', 'fator', 50)))
    || p_extra::jsonb)::text;
$f$;
create or replace function pg_temp.salvar(p_nota text, p_id text default 'null', p_empresa text default 'e1') returns text language sql as $f$
  select format('public.fin_estoque_salvar_nota(%L, %s, %L::jsonb)', pg_temp.emp(p_empresa), p_id, p_nota);
$f$;
create or replace function pg_temp.id_nf(p_chave text default 'A1') returns text language sql as $f$
  select format('(select id from public.fin_estoque_notas where chave = %L)', p_chave);
$f$;
-- NFS-e de R$ 200 ligada à NF-e A1.
create or replace function pg_temp.nfs() returns text language sql as $f$
  select format($q$perform public.fin_estoque_salvar_nota(%L, null, jsonb_build_object('tipo', 'servico', 'chave', 'S1', 'numero', '9',
    'entrada', '2026-10-10', 'emitente_documento', '00000000000272', 'emitente_nome', 'Fornecedor Fictício', 'valor_total', 200,
    'nota_produto_id', %s, 'itens', '[]'::jsonb))$q$, pg_temp.emp('e1'), pg_temp.id_nf());
$f$;
create or replace function pg_temp.custos() returns text language sql as $f$
  select $q$(select string_agg(nome || '=' || custo_unitario::numeric(14,4), ' ' order by nome) from public.fin_estoque_itens where empresa_id = '00000000-0000-0000-0000-0000000000e1')$q$;
$f$;
create or replace function pg_temp.linhas() returns text language sql as $f$
  select $q$(select string_agg(i.descricao || '=' || i.servico || '+' || i.frete || '=' || i.custo, ' ' order by n.chave, i.ordem)
    from public.fin_estoque_notas_itens i join public.fin_estoque_notas n on n.id = i.nota_id)$q$;
$f$;
-- Contagem fechada (como superusuário) com 5 kg de café a R$ 100.
create or replace function pg_temp.contagem(p_data text) returns text language sql as $f$ select format($a$;
  insert into public.fin_estoque_contagens (id, empresa_id, data) values ('00000000-0000-0000-0000-00000000e501', '00000000-0000-0000-0000-0000000000e1', %L);
  insert into public.fin_estoque_contagem_itens (empresa_id, contagem_id, item_id, nome_origem, quantidade, custo_unitario) values
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000e501', '00000000-0000-0000-0000-00000000d001', 'Café', 5, 100);
  update public.fin_estoque_contagens set situacao = 'fechada', fechada_em = now() where id = '00000000-0000-0000-0000-00000000e501'$a$, p_data) $f$;
-- Nos preparativos que gravam nota (a função confere a permissão), age como a equipe.
create or replace function pg_temp.como_equipe() returns text language sql as $f$
  select $q$; select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","email":"equipe@teste.local"}', true),
    set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true)$q$;
$f$;
create or replace function pg_temp.fin(p_fin text) returns text language sql as $f$ select format('{"financeiro": %s}', p_fin) $f$;
create or replace function pg_temp.lancs() returns text language sql as $f$
  select $q$(select string_agg(l.valor_total || '@' || l.data_competencia || '>' || l.data_vencimento || ':' || l.situacao || ':' || l.documento || ':' || c.nome, ' ' order by l.data_vencimento)
    from public.fin_lancamentos l join public.fin_estoque_notas_lancamentos x on x.lancamento_id = l.id join public.fin_contrapartes c on c.id = l.contraparte_id)$q$;
$f$;
create or replace function pg_temp.criar2() returns text language sql as $f$
  select pg_temp.fin('{"modo":"criar","conta_caixa_id":"00000000-0000-0000-0000-00000000c101","conta_id":"00000000-0000-0000-0000-00000000f104","duplicatas":[{"vencimento":"2026-11-10","valor":207.5},{"vencimento":"2026-12-10","valor":207.5}]}');
$f$;


-- Ajudantes da 0029.
create or replace function pg_temp.junta(a text, b text) returns text language sql as $f$ select (a::jsonb || b::jsonb)::text $f$;
create or replace function pg_temp.receber(p_data text, p_chave text default 'A1') returns text language sql as $f$
  select format('perform public.fin_notas_receber(%s, %s)', pg_temp.id_nf(p_chave), coalesce(quote_literal(p_data) || '::date', 'null'));
$f$;
create or replace function pg_temp.comp(p_id text default 'a102') returns text language sql as $f$
  select format('(select data_competencia::text from public.fin_lancamentos where id = %L)', pg_temp.id(p_id));
$f$;
-- Pagamento avulso (como superusuário): R$ 415 com competência 01/10, previsto.
create or replace function pg_temp.pagamento(p_id text default 'a102') returns text language sql as $f$ select format($a$;
  insert into public.fin_lancamentos (id, empresa_id, direcao, valor_total, conta_caixa_id, data_competencia, data_vencimento, situacao, descricao)
    values (%1$L, '00000000-0000-0000-0000-0000000000e1', 'saida', 415, '00000000-0000-0000-0000-00000000c101', '2026-10-01', '2026-11-10', 'previsto', 'Boleto');
  insert into public.fin_lancamento_rateios (empresa_id, lancamento_id, conta_id, valor) values ('00000000-0000-0000-0000-0000000000e1', %1$L, '00000000-0000-0000-0000-00000000f104', 415)$a$,
  pg_temp.id(p_id)) $f$;
create or replace function pg_temp.ligar(p_id text default 'a102', p_chave text default 'A1') returns text language sql as $f$
  select format('insert into public.fin_estoque_notas_lancamentos (empresa_id, nota_id, lancamento_id) select empresa_id, id, %L from public.fin_estoque_notas where chave = %L',
    pg_temp.id(p_id), p_chave);
$f$;
create or replace function pg_temp.arquivo(p_pasta text default 'id') returns text language sql as $f$
  select format($q$insert into public.fin_notas_arquivos (empresa_id, nota_id, caminho, nome_arquivo)
    select empresa_id, id, empresa_id || '/' || %s || '/nf.pdf', 'nf.pdf' from public.fin_estoque_notas where chave = 'A1'$q$,
    case when p_pasta = 'id' then 'id' else quote_literal(p_pasta) end);
$f$;
create or replace function pg_temp.nota_e2(p_itens text) returns text language sql as $f$
  select pg_temp.salvar(format('{"tipo":"produto","numero":"7","entrada":"2026-10-10","emitente_nome":"Dental Fictícia","valor_total":50,"itens":%s}', p_itens), 'null', 'e2');
$f$;
create or replace function pg_temp.central_a() returns text language sql as $f$
  select $a$; update public.empresas set financeiro_na_central = true where id = '00000000-0000-0000-0000-0000000000e1'$a$;
$f$;

insert into _casos (caso, esperado, pessoa, sql, antes) values
('nota aguardando recebimento grava; os boletos ficam com a competência na emissão', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.junta(pg_temp.nf('{"entrada":null}'), pg_temp.criar2())),
    pg_temp.lancs() || $a$ || '|' || (select coalesce(entrada::text, 'aguardando') from public.fin_estoque_notas)$a$,
    '207.50@2026-10-09>2026-11-10:previsto:NF 1:Fornecedor Fictício 207.50@2026-10-09>2026-12-10:previsto:NF 1:Fornecedor Fictício|aguardando'),
  pg_temp.base()),
('marcar o recebimento leva a competência dos boletos para a data', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.junta(pg_temp.nf('{"entrada":null}'), pg_temp.criar2())) || '; ' || pg_temp.receber('2026-10-20'),
    pg_temp.lancs(), '207.50@2026-10-20>2026-11-10:previsto:NF 1:Fornecedor Fictício 207.50@2026-10-20>2026-12-10:previsto:NF 1:Fornecedor Fictício'),
  pg_temp.base()),
('corrigir o recebimento move a competência de novo', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.junta(pg_temp.nf('{"entrada":null}'), pg_temp.criar2())) || '; ' || pg_temp.receber('2026-10-20')
    || '; ' || pg_temp.receber('2026-11-02'),
    pg_temp.lancs(), '207.50@2026-11-02>2026-11-10:previsto:NF 1:Fornecedor Fictício 207.50@2026-11-02>2026-12-10:previsto:NF 1:Fornecedor Fictício'),
  pg_temp.base()),
('editar a data na nota (manter o pagamento) também move a competência', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf(pg_temp.criar2())) || '; perform '
    || pg_temp.salvar(pg_temp.junta(pg_temp.nf('{"entrada":"2026-10-15"}'), '{"financeiro":{"modo":"manter"}}'), pg_temp.id_nf()),
    pg_temp.lancs(), '207.50@2026-10-15>2026-11-10:previsto:NF 1:Fornecedor Fictício 207.50@2026-10-15>2026-12-10:previsto:NF 1:Fornecedor Fictício'),
  pg_temp.base()),
('a NFS-e que aguarda recebe a data da NF-e dela', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')) || format($q$; perform public.fin_estoque_salvar_nota(%L, null, jsonb_build_object('tipo', 'servico', 'chave', 'S1',
    'emitente_nome', 'Fornecedor Fictício', 'valor_total', 200, 'nota_produto_id', %s, 'itens', '[]'::jsonb))$q$, pg_temp.emp('e1'), pg_temp.id_nf())
    || '; ' || pg_temp.receber('2026-10-20'),
    $q$(select string_agg(tipo || '=' || entrada, ' ' order by tipo) from public.fin_estoque_notas)$q$, 'produto=2026-10-20 servico=2026-10-20'),
  pg_temp.base()),
('ligar uma nota recebida a um pagamento que já existe acerta a competência dele', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf()) || '; ' || pg_temp.ligar(), pg_temp.comp(), '2026-10-10'),
  pg_temp.base() || pg_temp.pagamento()),
('ligar pelo modo "ligar" da nota também acerta', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf(pg_temp.fin('{"modo":"ligar","lancamentos":["00000000-0000-0000-0000-00000000a102"]}'))), pg_temp.comp(), '2026-10-10'),
  pg_temp.base() || pg_temp.pagamento()),
('ligar uma nota que aguarda não mexe na competência', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')) || '; ' || pg_temp.ligar(), pg_temp.comp(), '2026-10-01'),
  pg_temp.base() || pg_temp.pagamento()),
('pagamento ligado a duas notas fica com o recebimento mais cedo', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf()) || '; perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":"2026-10-05"}', 'A2'))
    || '; ' || pg_temp.ligar() || '; ' || pg_temp.ligar('a102', 'A2'), pg_temp.comp(), '2026-10-05'),
  pg_temp.base() || pg_temp.pagamento()),
('lançamento cancelado não muda', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf()) || '; ' || pg_temp.ligar(), pg_temp.comp(), '2026-10-01'),
  pg_temp.base() || pg_temp.pagamento() || $a$; update public.fin_lancamentos set situacao = 'cancelado', cancelado_em = now() where id = '00000000-0000-0000-0000-00000000a102'$a$),
('nota que aguarda não entra no custo médio; ao receber, entra', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')),
    pg_temp.custos(), 'Café=100.0000 Copo=0.5000'), pg_temp.base()),
('ao receber, a nota entra no custo médio', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')) || '; ' || pg_temp.receber('2026-10-20'),
    pg_temp.custos(), 'Café=62.2500 Copo=1.0375'), pg_temp.base()),
('receber sem data é recusado', 'recusado:fin_estoque_notas_recebimento', 'equipe',
  'do $d$ begin perform ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')) || '; ' || pg_temp.receber(null) || '; end $d$', pg_temp.base()),
('o nº do pedido fica gravado', '143713', 'equipe',
  'select ' || pg_temp.salvar(pg_temp.nf('{"pedido":" 143713 "}')) || $a$::text; select pedido from public.fin_estoque_notas$a$, pg_temp.base()),
('NF-e sem itens agora é aceita (compra que não é de estoque)', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.salvar(pg_temp.nf('{"itens":[],"valor_frete":0}')), '(select count(*) from public.fin_estoque_notas)', '1'), pg_temp.base()),
('empresa sem estoque grava nota sem itens e com itens só de registro, sem de-para', 'aceito', 'equipe',
  pg_temp.confere('perform ' || pg_temp.nota_e2('[]') || '; perform ' || pg_temp.nota_e2('[{"codigo":"LUV","descricao":"Luva","quantidade":1,"valor":50}]'),
    $q$(select count(*) from public.fin_estoque_notas where empresa_id = '00000000-0000-0000-0000-0000000000e2') || '|' || (select count(*) from public.fin_estoque_depara)
      || '|' || (select count(*) from public.fin_estoque_notas_itens)$q$, '2|0|1'), null),
('empresa sem estoque: item ligado a insumo é recusado', 'recusado:fin_estoque_desligado', 'equipe',
  'select ' || pg_temp.nota_e2('[{"descricao":"Luva","quantidade":1,"valor":50,"criar_insumo":{"nome":"Luva","unidade":"cx"}}]') || '::text', null),
('arquivo da nota: a equipe guarda', 'aceito', 'equipe', pg_temp.arquivo(),
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf())),
('arquivo fora da pasta da nota é recusado', 'recusado:fin_notas_arquivos_caminho', 'equipe', pg_temp.arquivo(pg_temp.id('beef')),
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf())),
('cliente com central da A não guarda arquivo', 'sem_permissao', 'cliente_a', pg_temp.arquivo(),
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf()) || pg_temp.central_a()),
('cliente com central da A vê o arquivo, como o resto do financeiro', '1', 'cliente_a', 'select count(*)::text from public.fin_notas_arquivos',
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf()) || '; ' || pg_temp.arquivo() || pg_temp.central_a()),
('cliente sem acesso não vê o arquivo', '0', 'cliente_b', 'select count(*)::text from public.fin_notas_arquivos',
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf()) || '; ' || pg_temp.arquivo() || pg_temp.central_a()),
('apagar a nota apaga o registro do arquivo', 'aceito', 'equipe',
  pg_temp.confere('perform public.fin_estoque_apagar_nota(' || pg_temp.id_nf() || ')', '(select count(*) from public.fin_notas_arquivos)', '0'),
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf()) || '; ' || pg_temp.arquivo()),
('cliente com central da A não marca recebimento', 'sem_permissao', 'cliente_a', 'do $d$ begin ' || pg_temp.receber('2026-10-20') || '; end $d$',
  pg_temp.base() || pg_temp.como_equipe() || '; select ' || pg_temp.salvar(pg_temp.nf('{"entrada":null}')) || pg_temp.central_a()),
('sem login (anon) não marca recebimento', 'sem_permissao', 'anon', $q$select public.fin_notas_receber(gen_random_uuid(), '2026-10-20')::text$q$, null);
create or replace function pg_temp.rodar() returns jsonb language plpgsql as $$
declare v_res jsonb := '[]'; c record; v text;
begin
  begin
    update public.empresas set estoque_ativo = true where id = '00000000-0000-0000-0000-0000000000e1';
    for c in select * from _casos order by n loop
      v := pg_temp.executar(c.pessoa, c.sql, c.antes);
      v_res := v_res || jsonb_build_object('n', c.n, 'caso', c.caso, 'esperado', c.esperado, 'obtido', v, 'ok', v = c.esperado);
    end loop;
    raise exception using errcode = 'P0001', message = '__desfazer__'; -- desfaz a chave ligada
  exception when raise_exception then
    if sqlerrm <> '__desfazer__' then raise; end if;
  end;
  return v_res;
end;
$$;

select jsonb_build_object('passaram', count(*) filter (where (e ->> 'ok')::boolean), 'total', count(*),
  'falhas', coalesce(jsonb_agg(e) filter (where not (e ->> 'ok')::boolean), '[]'), 'casos', jsonb_agg(e))
from jsonb_array_elements(pg_temp.rodar()) e;
