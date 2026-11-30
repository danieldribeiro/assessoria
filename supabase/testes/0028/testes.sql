-- Testes da 0028 (perda de produto pronto, gravada por insumo da ficha). Mesmo esquema dos testes da 0023/0026. Empresa A (e1) tem o estoque ligado só durante os testes.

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

-- Base (como superusuário): insumo Leite (L, R$ 5) na A e Café (kg) na B.
create or replace function pg_temp.base() returns text language sql as $f$ select $a$
  insert into public.fin_estoque_itens (id, empresa_id, nome, unidade, custo_unitario) values
    ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000e1', 'Leite', 'L', 5),
    ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000000e2', 'Café', 'kg', 100);
  insert into public.fin_estoque_produtos (id, empresa_id, nome) values
    ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000e1', 'Latte'),
    ('00000000-0000-0000-0000-00000000f002', '00000000-0000-0000-0000-0000000000e2', 'Expresso')
$a$ $f$;
create or replace function pg_temp.perda_produto(p_produto text default 'f001', p_pq text default '2', p_qtd text default '0.4', p_grupo text default 'gen_random_uuid()') returns text language sql as $f$
  select format($q$insert into public.fin_estoque_perdas (empresa_id, data, item_id, quantidade, motivo, produto_id, produto_quantidade, grupo)
    values ('00000000-0000-0000-0000-0000000000e1', '2026-11-29', '00000000-0000-0000-0000-00000000d001', %s, 'preparo', %L, %s, %s)$q$,
    p_qtd, '00000000-0000-0000-0000-00000000' || p_produto, p_pq, p_grupo);
$f$;
create or replace function pg_temp.perda(p_item text default 'd001', p_qtd text default '2', p_motivo text default 'vencido', p_empresa text default 'e1') returns text language sql as $f$
  select format($q$insert into public.fin_estoque_perdas (empresa_id, data, item_id, quantidade, motivo) values (%L, '2026-11-17', %L, %s, %L)$q$,
    pg_temp.emp(p_empresa), '00000000-0000-0000-0000-00000000' || p_item, p_qtd, p_motivo);
$f$;

insert into _casos (caso, esperado, pessoa, sql, antes) values
('perda de insumo continua igual (sem produto)', 'aceito', 'equipe', pg_temp.perda(), pg_temp.base()),
('equipe anota perda de 2 Latte: linha do leite com o produto e o custo do leite', '0.400000|2.000|5.0000', 'equipe',
  $q$with x as ($q$ || pg_temp.perda_produto() || $q$ returning quantidade, produto_quantidade, custo_unitario) select concat_ws('|', quantidade, produto_quantidade, custo_unitario) from x$q$, pg_temp.base()),
('produto sem grupo é recusado', 'recusado:fin_estoque_perdas_produto_junto', 'equipe', pg_temp.perda_produto('f001', '2', '0.4', 'null'), pg_temp.base()),
('quantidade do produto zero é recusada', 'recusado:fin_estoque_perdas_produto_junto', 'equipe', pg_temp.perda_produto('f001', '0'), pg_temp.base()),
('produto de outra empresa é recusado', 'recusado:fin_estoque_perdas_produto', 'equipe', pg_temp.perda_produto('f002'), pg_temp.base()),
('equipe apaga a perda do produto pelo grupo', 'aceito', 'equipe', $q$delete from public.fin_estoque_perdas where grupo = '00000000-0000-0000-0000-00000000aaaa'$q$,
  pg_temp.base() || '; ' || pg_temp.perda_produto('f001', '2', '0.4', $g$'00000000-0000-0000-0000-00000000aaaa'$g$)),
('cliente com central da A não anota perda de produto', 'sem_permissao', 'cliente_a', pg_temp.perda_produto(),
  pg_temp.base() || $a$; update public.empresas set financeiro_na_central = true where id = '00000000-0000-0000-0000-0000000000e1'$a$);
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
