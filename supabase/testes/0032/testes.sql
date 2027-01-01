-- Testes da 0032 (parte do preço na NF-e e correção de contagem). Mesmo esquema dos testes da 0027.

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


-- Base: Café em g (contado em kg antes da 0031) e Copo em un; contagem de 30/09 fechada; fornecedor que cobra 45% na NF-e.
-- NF 1: café R$ 450 (1.000 g) e copo R$ 900 (100 un); NF 2, da mesma remessa: copo R$ 450 (50 un) e o frete de R$ 100.
create or replace function pg_temp.base(p_parte text default '45') returns text language sql as $f$ select format($a$
  insert into public.fin_estoque_itens (id, empresa_id, nome, unidade, compra_preco, compra_quantidade, compra_medida) values
    ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000e1', 'Café', 'g', 99, 1, 'kg'),
    ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000000e1', 'Copo', 'un', 20, 1, 'un'),
    ('00000000-0000-0000-0000-00000000d003', '00000000-0000-0000-0000-0000000000e1', 'Croissant', 'un', 5.5, 1, 'un');
  insert into public.fin_contrapartes (id, empresa_id, nome, tipo, parte_nfe) values ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-0000000000e1', 'Franquia', 'fornecedor', %1$s);
  insert into public.fin_estoque_contagens (id, empresa_id, data) values ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000e1', '2026-09-30');
  insert into public.fin_estoque_contagem_itens (empresa_id, contagem_id, item_id, nome_origem, unidade_origem, quantidade, custo_unitario, ordem) values
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000d001', 'Café', 'Kg', 2, 149.9, 1),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000d002', 'Copo', 'un', 10, 18, 2);
  update public.fin_estoque_contagens set situacao = 'fechada', fechada_em = '2026-10-01';
  insert into public.fin_estoque_notas (id, empresa_id, tipo, numero, entrada, contraparte_id, emitente_nome, valor_total, valor_frete, remessa) values
    ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-0000000000e1', 'produto', '1', '2026-10-10', '00000000-0000-0000-0000-00000000b001', 'Franquia', 1350, 0, 'R1'),
    ('00000000-0000-0000-0000-00000000a002', '00000000-0000-0000-0000-0000000000e1', 'produto', '2', '2026-10-10', '00000000-0000-0000-0000-00000000b001', 'Franquia', 550, 100, 'R1');
  insert into public.fin_estoque_notas_itens (empresa_id, nota_id, ordem, descricao, quantidade, valor, item_id, fator) values
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000a001', 1, 'CAFE', 1, 450, '00000000-0000-0000-0000-00000000d001', 1000),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000a001', 2, 'COPO', 1, 900, '00000000-0000-0000-0000-00000000d002', 100),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000a002', 1, 'COPO', 1, 450, '00000000-0000-0000-0000-00000000d002', 50)
$a$, p_parte) $f$;
-- Roda os comandos e devolve a consulta, tudo como a pessoa do caso.
create or replace function pg_temp.fazer(p_sql text, p_consulta text) returns text language plpgsql as $$
declare v text; begin execute p_sql; execute p_consulta into v; return v; end $$;
do $$ begin execute format('grant usage on schema %s to public', pg_my_temp_schema()::regnamespace); end $$;
create or replace function pg_temp.faz(p_sql text, p_consulta text) returns text language sql as $f$ select format('select pg_temp.fazer(%L, %L)', p_sql, p_consulta) $f$;
create or replace function pg_temp.ratear() returns text language sql as $f$
  select $q$select public.fin_estoque_notas_ratear('00000000-0000-0000-0000-0000000000e1', array['00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000a002']::uuid[])$q$ $f$;
create or replace function pg_temp.itens() returns text language sql as $f$
  select $q$select string_agg(i.descricao || ' ' || trim_scale(i.servico) || '+' || trim_scale(i.frete) || '=' || trim_scale(i.custo), ', ' order by n.numero, i.ordem) from public.fin_estoque_notas_itens i join public.fin_estoque_notas n on n.id = i.nota_id$q$ $f$;
create or replace function pg_temp.linhas() returns text language sql as $f$
  select $q$select string_agg(l.nome_origem || ' ' || trim_scale(l.quantidade) || ' ' || l.unidade_origem || ' ' || trim_scale(l.custo_unitario), ', ' order by l.ordem) || ' | ' || c.situacao || coalesce(' ' || c.fechada_em::date, '')
     from public.fin_estoque_contagem_itens l join public.fin_estoque_contagens c on c.id = l.contagem_id group by c.id$q$ $f$;
create or replace function pg_temp.corrigir(p_resto text, p_item text default 'd003') returns text language sql as $f$
  select format('select public.fin_estoque_corrigir_contagem(%L, %L, %s)', '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000' || p_item, p_resto) $f$;
create or replace function pg_temp.custos() returns text language sql as $f$
  select $q$select string_agg(nome || ' ' || round(custo_unitario, 4), ', ' order by nome) from public.fin_estoque_itens$q$ $f$;

insert into _casos (caso, esperado, pessoa, sql, antes) values
('sem NFS-e, o serviço é estimado: valor ÷ 45%, e o frete da remessa segue o valor', 'CAFE 550+25=1025, COPO 1100+50=2050, COPO 550+25=1025', null, pg_temp.faz(pg_temp.ratear(), pg_temp.itens()), null),
('fornecedor sem a parte informada não estima', 'CAFE 0+25=475, COPO 0+50=950, COPO 0+25=475', null, pg_temp.faz(pg_temp.ratear(), pg_temp.itens()), pg_temp.base('null')),
('NFS-e ligada vale no lugar da estimativa', 'CAFE 500+25=975, COPO 1000+50=1950, COPO 550+25=1025', null, pg_temp.faz(
  $q$insert into public.fin_estoque_notas (empresa_id, tipo, numero, entrada, emitente_nome, valor_total, nota_produto_id) values ('00000000-0000-0000-0000-0000000000e1', 'servico', '9', '2026-10-10', 'Franquia', 1500, '00000000-0000-0000-0000-00000000a001'); $q$ || pg_temp.ratear(), pg_temp.itens()), null),
('informar a parte no fornecedor refaz as notas dele e o custo médio', 'Café 0.4416, Copo 20.3438, Croissant 5.5000', null, pg_temp.faz(
  $q$update public.fin_contrapartes set parte_nfe = 45$q$, pg_temp.custos()), pg_temp.base('null')),
('parte zero é recusada', 'recusado:fin_contrapartes_parte_nfe_valida', null, 'update public.fin_contrapartes set parte_nfe = 0', null),
('parte acima de 100 é recusada', 'recusado:fin_contrapartes_parte_nfe_valida', null, 'update public.fin_contrapartes set parte_nfe = 101', null),
('item esquecido entra com o custo de hoje; os outros valem o mesmo e a data do fechamento fica', 'Café 2000 g 0.1499, Copo 10 un 18, Croissant 40 un 5.5 | fechada 2026-10-01', null,
  pg_temp.faz(pg_temp.corrigir('40'), pg_temp.linhas()), null),
('item que já está troca quantidade e custo', 'Café 2000 g 0.1499, Copo 12 un 19.5 | fechada 2026-10-01', null, pg_temp.faz(pg_temp.corrigir('12, 19.5', 'd002'), pg_temp.linhas()), null),
('corrigir a última contagem refaz o custo médio só do insumo com compra depois', 'Café 0.0990, Copo 19.4940, Croissant 5.5000', null,
  pg_temp.faz(pg_temp.ratear() || '; ' || pg_temp.corrigir('0', 'd002') || '; ' || pg_temp.corrigir('18, 11.1111', 'd002'), pg_temp.custos()), null),
('insumo sem custo é recusado', 'recusado:fin_estoque_contagem_sem_custo', null, pg_temp.faz('update public.fin_estoque_itens set custo_unitario = null where nome = ''Croissant''; ' || pg_temp.corrigir('40'), pg_temp.linhas()), null),
('contagem em rascunho não usa a correção', 'recusado:fin_estoque_contagem_aberta', null, pg_temp.faz('update public.fin_estoque_contagens set situacao = ''rascunho'', fechada_em = null; ' || pg_temp.corrigir('40'), pg_temp.linhas()), null),
('reabrir contagem em kg passa para g com o mesmo valor', 'Café 2000 g 0.1499, Copo 10 un 18 | rascunho', null, pg_temp.faz('update public.fin_estoque_contagens set situacao = ''rascunho'', fechada_em = null', pg_temp.linhas()), null),
('cliente com central da A não corrige', 'recusado:fin_estoque_contagem_nao_encontrada', 'cliente_a', $q$do $d$ begin perform public.fin_estoque_corrigir_contagem('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000d003', 40); end $d$$q$, pg_temp.base()),
('cliente sem acesso não corrige', 'recusado:fin_estoque_contagem_nao_encontrada', 'cliente_b', $q$do $d$ begin perform public.fin_estoque_corrigir_contagem('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000d003', 40); end $d$$q$, pg_temp.base()),
('sem login não corrige', 'sem_permissao', 'anon', $q$do $d$ begin perform public.fin_estoque_corrigir_contagem('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000d003', 40); end $d$$q$, pg_temp.base());
update _casos set pessoa = coalesce(pessoa, 'equipe'), antes = coalesce(antes, pg_temp.base());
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
