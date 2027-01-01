-- Testes da 0031 (preço de compra e menor unidade do insumo). Mesmo esquema dos testes da 0027.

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


-- Base: Presunto em porção, Café em g comprado a R$ 149,90/kg, Leite em un com 1 L; uma ficha com presunto e café.
create or replace function pg_temp.base() returns text language sql as $f$ select $a$
  insert into public.fin_estoque_itens (id, empresa_id, nome, unidade, custo_unitario, conteudo, conteudo_medida, compra_preco, compra_quantidade, compra_medida) values
    ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000e1', 'Presunto', 'porção', null, null, null, 29.9, 1, 'porção'),
    ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000000e1', 'Café', 'g', null, null, null, 149.9, 1, 'kg'),
    ('00000000-0000-0000-0000-00000000d003', '00000000-0000-0000-0000-0000000000e1', 'Leite', 'un', null, 1, 'L', 62.28, 12, 'L');
  insert into public.fin_estoque_produtos (id, empresa_id, nome) values ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000e1', 'Toast');
  insert into public.fin_estoque_ficha_itens (empresa_id, produto_id, item_id, quantidade) values
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000d001', 0.04), ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000d002', 18)
$a$ $f$;
create or replace function pg_temp.importar(p_itens text) returns text language sql as $f$
  select format('select public.fin_estoque_importar_contagem(%L, %L, null, %L)', '00000000-0000-0000-0000-0000000000e1', '2026-12-31', p_itens) $f$;
-- Roda os comandos e devolve a consulta, tudo como a pessoa do caso.
create or replace function pg_temp.fazer(p_sql text, p_consulta text) returns text language plpgsql as $$
declare v text; begin execute p_sql; execute p_consulta into v; return v; end $$;
do $$ begin execute format('grant usage on schema %s to public', pg_my_temp_schema()::regnamespace); end $$;
create or replace function pg_temp.item(p_nome text) returns text language sql as $f$
  select format($q$select concat_ws(' ', unidade, trim_scale(custo_unitario), trim_scale(compra_preco), trim_scale(compra_quantidade), compra_medida) from public.fin_estoque_itens where nome = %L$q$, p_nome) $f$;
create or replace function pg_temp.linhas() returns text language sql as $f$
  select $q$select string_agg(nome_origem || ' ' || trim_scale(quantidade) || ' ' || unidade_origem, ', ' order by ordem) from public.fin_estoque_contagem_itens$q$ $f$;

insert into _casos (caso, esperado, pessoa, sql, antes) values
('R$ 149,90 por 1 kg vira R$ 0,1499 por g', 'g 0.1499 149.9 1 kg', 'equipe', pg_temp.item('Café'), pg_temp.base()),
('compra em L de insumo contado em un usa o conteúdo', 'un 5.19 62.28 12 L', 'equipe', pg_temp.item('Leite'), pg_temp.base()),
('mudar o preço de compra recalcula o custo', 'g 0.0369 36.9 1 kg', 'equipe', pg_temp.item('Café'),
  pg_temp.base() || $a$; update public.fin_estoque_itens set compra_preco = 36.9 where nome = 'Café'$a$),
('custo gravado pelas notas atualiza o preço de compra', 'g 0.099 99 1 kg', 'equipe', pg_temp.item('Café'),
  pg_temp.base() || $a$; update public.fin_estoque_itens set custo_unitario = 0.099 where nome = 'Café'$a$),
('apagar o custo apaga a compra', 'g', 'equipe', pg_temp.item('Café'),
  pg_temp.base() || $a$; update public.fin_estoque_itens set custo_unitario = null where nome = 'Café'$a$),
('compra em medida que não converte é recusada', 'recusado:fin_estoque_itens_compra_medida', 'equipe',
  $q$update public.fin_estoque_itens set compra_medida = 'kg' where nome = 'Presunto'$q$, pg_temp.base()),
('compra pela metade é recusada', 'recusado:fin_estoque_itens_compra_junto', 'equipe',
  $q$update public.fin_estoque_itens set compra_quantidade = null where nome = 'Café'$q$, pg_temp.base()),
('quantidade de compra zero é recusada', 'recusado:fin_estoque_itens_compra_valida', 'equipe',
  $q$insert into public.fin_estoque_itens (empresa_id, nome, unidade, compra_preco, compra_quantidade, compra_medida) values ('00000000-0000-0000-0000-0000000000e1', 'Chá', 'g', 1, -1, 'g')$q$, pg_temp.base()),
('porção → g com 1 porção = 1000 g', 'g 0.0299 29.9 1 kg', null,
  'select pg_temp.fazer($q$select public.fin_estoque_mudar_unidade(''00000000-0000-0000-0000-00000000d001'', ''g'', 1000)$q$, pg_temp.item(''Presunto''))', null),
('a ficha vai junto: 0,04 porção vira 40 g e o custo não muda', '40 3.8942', null,
  'select pg_temp.fazer($q$select public.fin_estoque_mudar_unidade(''00000000-0000-0000-0000-00000000d001'', ''g'', 1000)$q$, $q$select trim_scale(max(f.quantidade)) || '' '' || trim_scale(sum(f.quantidade * i.custo_unitario)) from public.fin_estoque_ficha_itens f join public.fin_estoque_itens i on i.id = f.item_id$q$)', null),
('planilha em g e em kg entra em g; em porção usa a conversão guardada', 'Presunto 500 g, Café 27500 g', null,
  'select pg_temp.fazer($q$select public.fin_estoque_mudar_unidade(''00000000-0000-0000-0000-00000000d001'', ''g'', 1000)$q$ || ''; '' || pg_temp.importar(''[{"nome":"Presunto","unidade":"porção","quantidade":0.5},{"nome":"Café","unidade":"Kg","quantidade":27.5}]''), pg_temp.linhas())', null),
('planilha em unidade que não converte fica como veio', 'Presunto 500 g, Leite 3 un', null,
  'select pg_temp.fazer(pg_temp.importar(''[{"nome":"Presunto","unidade":"g","quantidade":500},{"nome":"Leite","unidade":"L","quantidade":3}]''), pg_temp.linhas())', null),
('rascunho contado em g não é multiplicado na troca de porção para g', 'Presunto 500 g', null,
  'select pg_temp.fazer(pg_temp.importar(''[{"nome":"Presunto","unidade":"g","quantidade":500}]'') || $q$; select public.fin_estoque_mudar_unidade(''00000000-0000-0000-0000-00000000d001'', ''g'', 1000)$q$, pg_temp.linhas())', null),
('planilha sem unidade vale na unidade do insumo', 'Café 300 g', null,
  'select pg_temp.fazer(pg_temp.importar(''[{"nome":"Café","quantidade":300}]''), pg_temp.linhas())', null),
('insumo novo em kg nasce em g', 'Chá 1500 g', null,
  'select pg_temp.fazer(pg_temp.importar(''[{"nome":"Chá","unidade":"KG","quantidade":1.5}]''), pg_temp.linhas())', null),
('ficha importada em kg entra em g', '20', null,
  'select pg_temp.fazer($q$select public.fin_estoque_importar_fichas(''00000000-0000-0000-0000-0000000000e1'', ''[{"produto":"Toast","itens":[{"insumo":"Café","unidade":"kg","quantidade":0.02}]}]'')$q$, $q$select trim_scale(quantidade)::text from public.fin_estoque_ficha_itens$q$)', null),
('contagem fechada na unidade antiga entra certa no custo médio', '0.0299', null,
  'select pg_temp.fazer(pg_temp.importar(''[{"nome":"Presunto","unidade":"porção","quantidade":2},{"nome":"Café","unidade":"g","quantidade":1}]'') || $q$; select public.fin_estoque_fechar_contagem((select id from public.fin_estoque_contagens)); select public.fin_estoque_mudar_unidade(''00000000-0000-0000-0000-00000000d001'', ''g'', 1000)$q$, $q$select trim_scale(public.fin_estoque_custo_medio(''00000000-0000-0000-0000-0000000000e1'', ''00000000-0000-0000-0000-00000000d001''))::text$q$)', null),
('insumo já em g não troca de unidade', 'recusado:fin_estoque_unidade_igual', 'equipe', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d002', 'un', 10); end $d$$q$, pg_temp.base()),
('fator zero é recusado', 'recusado:fin_estoque_unidade_fator', 'equipe', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'g', 0); end $d$$q$, pg_temp.base()),
('unidade fora da lista é recusada', 'recusado:fin_estoque_unidade_invalida', 'equipe', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'kg', 1); end $d$$q$, pg_temp.base()),
('equipe troca a unidade', 'aceito', 'equipe', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'g', 1000); end $d$$q$, pg_temp.base()),
('cliente com central da A não troca a unidade', 'sem_permissao', 'cliente_a', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'g', 1000); end $d$$q$, pg_temp.base()),
('cliente sem acesso não troca a unidade', 'sem_permissao', 'cliente_b', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'g', 1000); end $d$$q$, pg_temp.base()),
('sem login não troca a unidade', 'sem_permissao', 'anon', $q$do $d$ begin perform public.fin_estoque_mudar_unidade('00000000-0000-0000-0000-00000000d001', 'g', 1000); end $d$$q$, pg_temp.base()),
('a função interna não é chamada pela tela', 'sem_permissao', 'equipe', $q$do $d$ begin perform public.fin_estoque_converter_unidade('00000000-0000-0000-0000-00000000d001', 'g', 1000); end $d$$q$, pg_temp.base()),
('ninguém grava conversão direto', 'sem_permissao', 'equipe', $q$insert into public.fin_estoque_conversoes values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000d001', 'porção', 5)$q$, pg_temp.base());
update _casos set pessoa = 'equipe', antes = pg_temp.base() where pessoa is null;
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
