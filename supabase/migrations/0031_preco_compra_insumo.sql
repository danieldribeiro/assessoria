-- Custo do insumo pelo preço de compra: a pessoa informa quanto pagou e por quanto (ex.: R$ 36,90 por 1 kg) e o sistema
-- calcula o custo da menor unidade (R$ 0,0369 por g). Insumo medido em peso ou volume passa a ser guardado em g ou ml:
-- é nessa unidade que ficam a ficha técnica, a contagem e as perdas.
--
-- Antes, a planilha de contagem podia vir em g com o insumo cadastrado em kg, e a quantidade entrava sem conversão
-- (500 g viravam 500 kg). Agora a importação converte; o que não dá para converter continua como veio e a tela avisa.
--
-- O que muda nos dados existentes:
--   * todo insumo com custo ganha preço de compra = custo atual, por 1 unidade (o custo não muda);
--   * insumo em kg passa a g e em L passa a ml: custo ÷ 1000 e, nas fichas, perdas, contagens em rascunho e itens de nota,
--     quantidade × 1000. Nenhum valor em reais muda.
-- Contagens fechadas e meses de CMV fechados não são tocados.

-- ---------------------------------------------------------------------------
-- Colunas. R$ por g ou ml precisa de mais casas que R$ por kg (leite a 5,19/L = 0,00519/ml).
-- ---------------------------------------------------------------------------

alter table public.fin_estoque_itens alter column custo_unitario type numeric(18, 8);
alter table public.fin_estoque_contagem_itens alter column custo_unitario type numeric(18, 8);
alter table public.fin_estoque_perdas alter column custo_unitario type numeric(18, 8);

alter table public.fin_estoque_itens
  add column compra_preco numeric(14, 4),        -- quanto se paga...
  add column compra_quantidade numeric(14, 4),   -- ...por esta quantidade...
  add column compra_medida text,                 -- ...nesta medida (ex.: 36,90 por 1 kg)
  add constraint fin_estoque_itens_compra_junto check (num_nulls(compra_preco, compra_quantidade, compra_medida) in (0, 3)),
  add constraint fin_estoque_itens_compra_valida check (compra_preco is null or (compra_preco >= 0 and compra_quantidade > 0));

-- Quanto valia, na unidade de hoje, 1 da unidade em que o insumo já foi medido (ex.: presunto: 1 porção = 1000 g).
-- Serve para as planilhas e as contagens fechadas que ainda usam a unidade antiga. Só a troca de unidade grava aqui.
create table public.fin_estoque_conversoes (
  empresa_id uuid not null,
  item_id uuid not null,
  unidade text not null,
  fator numeric not null,
  criado_em timestamptz not null default now(),
  primary key (item_id, unidade),
  constraint fin_estoque_conversoes_item foreign key (empresa_id, item_id) references public.fin_estoque_itens (empresa_id, id) on delete cascade,
  constraint fin_estoque_conversoes_fator_valido check (fator > 0)
);
alter table public.fin_estoque_conversoes enable row level security;
create policy ler on public.fin_estoque_conversoes for select to authenticated using (public.pode_usar_financeiro(empresa_id, 'ler'));

-- ---------------------------------------------------------------------------
-- Conversão de medidas
-- ---------------------------------------------------------------------------

-- "Kg", "quilo" → "kg"; "lt", "litro" → "L"; "unidade" → "un"; o resto em minúsculas. Igual a mesmaMedida (estoque.ts).
create function public.fin_estoque_medida(p_unidade text)
returns text language sql immutable set search_path = public as $$
  select case
    when u in ('g', 'gr', 'grama', 'gramas') then 'g'
    when u in ('kg', 'kgs', 'kilo', 'quilo') then 'kg'
    when u in ('ml', 'mililitro', 'mililitros') then 'ml'
    when u in ('l', 'lt', 'litro', 'litros') then 'L'
    when u in ('un', 'und', 'unid', 'unidade', 'unidades') then 'un'
    when u in ('pct', 'pacote', 'pacotes') then 'pct'
    else u end
  from (select rtrim(lower(btrim(coalesce(p_unidade, ''))), '.') as u) x;
$$;

-- Quantas p_para cabem em 1 p_de, só entre medidas de peso ou de volume. Nulo quando não dá.
create function public.fin_estoque_fator_medida(p_de text, p_para text)
returns numeric language sql immutable set search_path = public as $$
  select d.base / p.base
    from (values ('g', 'massa', 1::numeric), ('kg', 'massa', 1000), ('ml', 'volume', 1), ('L', 'volume', 1000)) d(m, tipo, base)
    join (values ('g', 'massa', 1::numeric), ('kg', 'massa', 1000), ('ml', 'volume', 1), ('L', 'volume', 1000)) p(m, tipo, base) on p.tipo = d.tipo
   where d.m = public.fin_estoque_medida(p_de) and p.m = public.fin_estoque_medida(p_para);
$$;

-- Quantas unidades do insumo valem 1 p_medida: a própria unidade, peso/volume, a unidade antiga ou o conteúdo (0021).
-- Nulo quando não dá para saber. Recebe os campos soltos para servir também dentro do gatilho, antes de gravar.
create function public.fin_estoque_fator(p_item uuid, p_unidade text, p_conteudo numeric, p_conteudo_medida text, p_medida text)
returns numeric language sql stable set search_path = public as $$
  select coalesce(
    case when public.fin_estoque_medida(p_medida) = public.fin_estoque_medida(p_unidade) then 1 end,
    public.fin_estoque_fator_medida(p_medida, p_unidade),
    (select c.fator from fin_estoque_conversoes c where c.item_id = p_item and c.unidade = public.fin_estoque_medida(p_medida)),
    public.fin_estoque_fator_medida(p_medida, p_conteudo_medida) / p_conteudo,
    case when public.fin_estoque_medida(p_medida) = p_conteudo_medida then 1 / p_conteudo end);
$$;

-- ---------------------------------------------------------------------------
-- O custo por unidade sai do preço de compra
-- ---------------------------------------------------------------------------

-- Mudou o preço, a quantidade ou a medida: recalcula o custo. Mudou só o custo (custo médio das notas): atualiza o preço,
-- para a tela nunca mostrar um preço que não bate com o custo.
create function public.fin_estoque_itens_custo()
returns trigger language plpgsql set search_path = public as $$
declare v_fator numeric;
begin
  if new.compra_preco is null then return new; end if;
  -- A troca de unidade já traz custo e compra convertidos.
  if tg_op = 'UPDATE' and new.unidade is distinct from old.unidade then return new; end if;
  v_fator := public.fin_estoque_fator(new.id, new.unidade, new.conteudo, new.conteudo_medida, new.compra_medida);
  if v_fator is null then
    raise exception 'O insumo % é medido em % e a compra está em %. Informe o conteúdo de 1 % ou troque a medida.', new.nome, new.unidade, new.compra_medida, new.unidade
      using errcode = 'check_violation', constraint = 'fin_estoque_itens_compra_medida';
  end if;
  if tg_op = 'INSERT'
     or (new.compra_preco, new.compra_quantidade, new.compra_medida, new.conteudo, new.conteudo_medida)
        is distinct from (old.compra_preco, old.compra_quantidade, old.compra_medida, old.conteudo, old.conteudo_medida) then
    new.custo_unitario := round(new.compra_preco / (new.compra_quantidade * v_fator), 8);
  elsif new.custo_unitario is distinct from old.custo_unitario then
    if new.custo_unitario is null then
      new.compra_preco := null; new.compra_quantidade := null; new.compra_medida := null;
    else
      new.compra_preco := round(new.custo_unitario * new.compra_quantidade * v_fator, 4);
    end if;
  end if;
  return new;
end;
$$;
create trigger fin_estoque_itens_custo before insert or update on public.fin_estoque_itens
  for each row execute function public.fin_estoque_itens_custo();

-- ---------------------------------------------------------------------------
-- Trocar a unidade de um insumo sem mudar nenhum valor em reais
-- ---------------------------------------------------------------------------

-- p_fator: quantas unidades novas valem 1 unidade antiga (kg → g: 1000; 1 porção de presunto de 30 g: 30).
-- Interna: quem chama confere a permissão.
create function public.fin_estoque_converter_unidade(p_item uuid, p_unidade text, p_fator numeric)
returns void language plpgsql set search_path = public as $$
declare
  i fin_estoque_itens;
  v_antiga text;
  v_qtd numeric;
  v_medida text;
begin
  select * into i from fin_estoque_itens where id = p_item for update;
  v_antiga := public.fin_estoque_medida(i.unidade);

  -- A compra acompanha: na unidade antiga, vira a nova (em kg ou L quando dá número inteiro); em outra medida que não
  -- converte para a nova, vira 1 da unidade nova pelo custo atual.
  if i.compra_preco is not null then
    if public.fin_estoque_fator_medida(i.compra_medida, p_unidade) is not null then
      v_qtd := i.compra_quantidade; v_medida := public.fin_estoque_medida(i.compra_medida);
      i.compra_preco := round(i.custo_unitario / p_fator * v_qtd * public.fin_estoque_fator_medida(v_medida, p_unidade), 4);
    else
      v_qtd := i.compra_quantidade * p_fator
               * public.fin_estoque_fator(i.id, i.unidade, i.conteudo, i.conteudo_medida, i.compra_medida);
      v_medida := p_unidade;
      if p_unidade in ('g', 'ml') and v_qtd >= 1000 then
        v_qtd := v_qtd / 1000; v_medida := case p_unidade when 'g' then 'kg' else 'L' end;
      end if;
    end if;
  end if;

  update fin_estoque_itens
     set unidade = p_unidade, custo_unitario = round(custo_unitario / p_fator, 8), conteudo = null, conteudo_medida = null,
         compra_preco = i.compra_preco, compra_quantidade = v_qtd, compra_medida = v_medida
   where id = p_item;

  update fin_estoque_conversoes set fator = fator * p_fator where item_id = p_item;
  if public.fin_estoque_fator_medida(v_antiga, p_unidade) is null then
    insert into fin_estoque_conversoes (empresa_id, item_id, unidade, fator) values (i.empresa_id, p_item, v_antiga, p_fator)
    on conflict (item_id, unidade) do update set fator = excluded.fator;
  end if;

  update fin_estoque_ficha_itens set quantidade = quantidade * p_fator where item_id = p_item;
  update fin_estoque_perdas set quantidade = quantidade * p_fator, custo_unitario = round(custo_unitario / p_fator, 8) where item_id = p_item;
  update fin_estoque_notas_itens set fator = fator * p_fator where item_id = p_item;
  update fin_estoque_depara set fator = fator * p_fator where item_id = p_item;
  -- Contagem em rascunho: a linha converte pela unidade em que foi contada (500 g continuam 500 g).
  update fin_estoque_contagem_itens l
     set quantidade = l.quantidade * coalesce(public.fin_estoque_fator(p_item, p_unidade, null, null, l.unidade_origem), p_fator),
         unidade_origem = p_unidade
    from fin_estoque_contagens c
   where c.id = l.contagem_id and c.situacao = 'rascunho' and l.item_id = p_item;
end;
$$;

-- A da tela: insumo contado em porção, unidade, pacote... passa a g, ml ou un.
-- Roda como dono porque fin_estoque_conversoes não aceita gravação direta; a permissão é conferida aqui.
create function public.fin_estoque_mudar_unidade(p_item uuid, p_unidade text, p_fator numeric)
returns void language plpgsql security definer set search_path = public as $$
declare i fin_estoque_itens;
begin
  select * into i from fin_estoque_itens where id = p_item;
  if i.id is null or not public.pode_usar_financeiro(i.empresa_id, 'lancar') then
    raise exception 'Sem permissão para mudar os insumos desta empresa.' using errcode = 'insufficient_privilege';
  end if;
  if not public.fin_estoque_ligado(i.empresa_id) then
    raise exception 'O controle de estoque está desligado nesta empresa.' using errcode = 'check_violation', constraint = 'fin_estoque_desligado';
  end if;
  if p_unidade is null or p_unidade not in ('g', 'ml', 'un') then
    raise exception 'Escolha g, ml ou un.' using errcode = 'check_violation', constraint = 'fin_estoque_unidade_invalida';
  end if;
  if p_fator is null or p_fator <= 0 or p_fator > 1000000 then
    raise exception 'Informe quanto vale 1 % (maior que zero).', i.unidade using errcode = 'check_violation', constraint = 'fin_estoque_unidade_fator';
  end if;
  if public.fin_estoque_medida(i.unidade) in ('g', 'kg', 'ml', 'L') or public.fin_estoque_medida(i.unidade) = p_unidade then
    raise exception 'O insumo % já é medido em %.', i.nome, i.unidade using errcode = 'check_violation', constraint = 'fin_estoque_unidade_igual';
  end if;
  perform public.fin_estoque_converter_unidade(p_item, p_unidade, p_fator);
end;
$$;

-- ---------------------------------------------------------------------------
-- Importações: a quantidade entra convertida para a unidade do insumo
-- ---------------------------------------------------------------------------

-- Igual à 0018, mais a conversão. unidade_origem passa a dizer em que unidade está a quantidade gravada: a do insumo quando
-- converteu, a da planilha quando não deu (a tela avisa). Insumo novo em kg ou L nasce em g ou ml.
create or replace function public.fin_estoque_importar_contagem(p_empresa uuid, p_data date, p_arquivo text, p_itens jsonb)
returns uuid language plpgsql set search_path = public as $$
declare
  v_id uuid;
  i fin_estoque_itens;
  v_fator numeric;
  r record;
begin
  if not public.fin_estoque_ligado(p_empresa) then
    raise exception 'O controle de estoque está desligado nesta empresa.' using errcode = 'check_violation', constraint = 'fin_estoque_desligado';
  end if;
  if jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'A contagem não tem itens.' using errcode = 'check_violation', constraint = 'fin_estoque_contagem_vazia';
  end if;

  insert into fin_estoque_contagens (empresa_id, data, arquivo_nome) values (p_empresa, p_data, nullif(btrim(p_arquivo), ''))
  returning id into v_id;

  for r in
    select e.ordem::int as ordem, btrim(e.valor ->> 'nome') as nome, nullif(btrim(e.valor ->> 'categoria'), '') as categoria,
           nullif(btrim(e.valor ->> 'unidade'), '') as unidade, (e.valor ->> 'quantidade')::numeric as quantidade
    from jsonb_array_elements(p_itens) with ordinality e(valor, ordem)
  loop
    select * into i from fin_estoque_itens where empresa_id = p_empresa and lower(btrim(nome)) = lower(r.nome);
    if i.id is null then
      insert into fin_estoque_itens (empresa_id, nome, categoria, unidade)
      values (p_empresa, r.nome, r.categoria, case public.fin_estoque_medida(r.unidade) when 'kg' then 'g' when 'L' then 'ml' else coalesce(r.unidade, 'un') end)
      returning * into i;
    end if;
    -- Planilha sem unidade: a quantidade vale na unidade do insumo.
    v_fator := case when r.unidade is null then 1 else public.fin_estoque_fator(i.id, i.unidade, i.conteudo, i.conteudo_medida, r.unidade) end;
    insert into fin_estoque_contagem_itens (empresa_id, contagem_id, item_id, nome_origem, categoria_origem, unidade_origem, quantidade, ordem)
    values (p_empresa, v_id, i.id, r.nome, r.categoria, case when v_fator is null then r.unidade else i.unidade end,
            r.quantidade * coalesce(v_fator, 1), r.ordem);
  end loop;
  return v_id;
end;
$$;

-- Igual à 0020, mais a conversão. Sem coluna Unidade na planilha, a quantidade vale na unidade do insumo.
create or replace function public.fin_estoque_importar_fichas(p_empresa uuid, p_fichas jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  f record;
  l record;
  v_produto uuid;
  v_item jsonb;
  v_unidade text;
  v_chave text;
  v_mapa_itens jsonb;
  v_mapa_produtos jsonb;
  v_produtos_novos integer := 0;
  v_insumos_novos integer := 0;
begin
  if not public.fin_estoque_ligado(p_empresa) then
    raise exception 'O controle de estoque está desligado nesta empresa.' using errcode = 'check_violation', constraint = 'fin_estoque_desligado';
  end if;
  if jsonb_typeof(p_fichas) <> 'array' or jsonb_array_length(p_fichas) = 0 then
    raise exception 'A planilha não tem fichas.' using errcode = 'check_violation', constraint = 'fin_estoque_ficha_invalida';
  end if;
  select coalesce(jsonb_object_agg(lower(btrim(nome)), jsonb_build_object('id', id, 'unidade', unidade, 'conteudo', conteudo, 'medida', conteudo_medida)), '{}')
    into v_mapa_itens from fin_estoque_itens where empresa_id = p_empresa;
  select coalesce(jsonb_object_agg(lower(btrim(nome)), id), '{}') into v_mapa_produtos from fin_estoque_produtos where empresa_id = p_empresa;

  for f in select e.valor from jsonb_array_elements(p_fichas) e(valor) loop
    v_chave := lower(btrim(f.valor ->> 'produto'));
    v_produto := (v_mapa_produtos ->> v_chave)::uuid;
    if v_produto is null then
      insert into fin_estoque_produtos (empresa_id, nome, categoria)
      values (p_empresa, btrim(f.valor ->> 'produto'), nullif(btrim(f.valor ->> 'categoria'), ''))
      returning id into v_produto;
      v_mapa_produtos := v_mapa_produtos || jsonb_build_object(v_chave, v_produto);
      v_produtos_novos := v_produtos_novos + 1;
    end if;
    delete from fin_estoque_ficha_itens where produto_id = v_produto;
    for l in
      select btrim(i.valor ->> 'insumo') as insumo, nullif(btrim(i.valor ->> 'unidade'), '') as unidade,
             (i.valor ->> 'quantidade')::numeric as quantidade, i.ordem::int as ordem
        from jsonb_array_elements(f.valor -> 'itens') with ordinality i(valor, ordem)
    loop
      v_item := v_mapa_itens -> lower(l.insumo);
      if v_item is null then
        v_unidade := coalesce(l.unidade, 'un');
        v_unidade := case public.fin_estoque_medida(v_unidade) when 'kg' then 'g' when 'L' then 'ml' else v_unidade end;
        insert into fin_estoque_itens (empresa_id, nome, unidade) values (p_empresa, l.insumo, v_unidade)
        returning jsonb_build_object('id', id, 'unidade', unidade) into v_item;
        v_mapa_itens := v_mapa_itens || jsonb_build_object(lower(l.insumo), v_item);
        v_insumos_novos := v_insumos_novos + 1;
      end if;
      insert into fin_estoque_ficha_itens (empresa_id, produto_id, item_id, quantidade, ordem)
      values (p_empresa, v_produto, (v_item ->> 'id')::uuid,
              l.quantidade * case when l.unidade is null then 1 else coalesce(public.fin_estoque_fator((v_item ->> 'id')::uuid, v_item ->> 'unidade',
                (v_item ->> 'conteudo')::numeric, v_item ->> 'medida', l.unidade), 1) end, l.ordem)
      on conflict (produto_id, item_id) do update set quantidade = fin_estoque_ficha_itens.quantidade + excluded.quantidade;
    end loop;
  end loop;
  return jsonb_build_object('fichas', jsonb_array_length(p_fichas), 'produtos_novos', v_produtos_novos, 'insumos_novos', v_insumos_novos);
end;
$$;

-- ---------------------------------------------------------------------------
-- Custo médio das notas (0026): a última contagem fechada pode estar na unidade antiga
-- ---------------------------------------------------------------------------

create or replace function public.fin_estoque_custo_medio(p_empresa uuid, p_item uuid)
returns numeric language sql stable set search_path = public as $$
  with contagem as (
    select c.id, c.data from fin_estoque_contagens c
     where c.empresa_id = p_empresa and c.situacao = 'fechada' order by c.data desc limit 1
  ), linhas as (
    select l.quantidade, l.custo_unitario, coalesce(public.fin_estoque_fator(i.id, i.unidade, i.conteudo, i.conteudo_medida, l.unidade_origem), 1) as fator
      from fin_estoque_contagem_itens l join contagem c on c.id = l.contagem_id join fin_estoque_itens i on i.id = l.item_id
     where l.item_id = p_item
  ), inicial as (
    select coalesce(sum(quantidade * fator), 0) as qtd,
           coalesce(sum(quantidade * coalesce(custo_unitario, 0)), 0) as valor,
           max(custo_unitario / fator) filter (where custo_unitario is not null) as custo
      from linhas
  ), compras as (
    select coalesce(sum(i.quantidade * i.fator), 0) as qtd, coalesce(sum(i.custo), 0) as valor, count(*) as linhas
      from fin_estoque_notas_itens i join fin_estoque_notas n on n.id = i.nota_id
     where i.empresa_id = p_empresa and i.item_id = p_item
       and n.entrada > coalesce((select data from contagem), '-infinity'::date)
  )
  select case
           when compras.linhas > 0 and inicial.qtd + compras.qtd > 0
             then round((inicial.valor + compras.valor) / (inicial.qtd + compras.qtd), 8)
           when compras.linhas = 0 then round(inicial.custo, 8)
         end
    from inicial, compras;
$$;

-- ---------------------------------------------------------------------------
-- Dados existentes
-- ---------------------------------------------------------------------------

-- O custo por unidade de hoje vira o preço de 1 unidade; depois kg → g e L → ml, sem mudar valor em reais.
update public.fin_estoque_itens
   set compra_preco = custo_unitario, compra_quantidade = 1,
       compra_medida = case when public.fin_estoque_medida(unidade) in ('g', 'kg', 'ml', 'L') then public.fin_estoque_medida(unidade) else unidade end
 where custo_unitario is not null;

select public.fin_estoque_converter_unidade(id, case public.fin_estoque_medida(unidade) when 'kg' then 'g' else 'ml' end, 1000)
  from public.fin_estoque_itens where public.fin_estoque_medida(unidade) in ('kg', 'L');

-- ---------------------------------------------------------------------------
-- Permissões (create or replace mantém as das funções que já existiam)
-- ---------------------------------------------------------------------------

revoke execute on function public.fin_estoque_medida(text), public.fin_estoque_fator_medida(text, text),
  public.fin_estoque_fator(uuid, text, numeric, text, text), public.fin_estoque_mudar_unidade(uuid, text, numeric) from public, anon;
grant execute on function public.fin_estoque_medida(text), public.fin_estoque_fator_medida(text, text),
  public.fin_estoque_fator(uuid, text, numeric, text, text), public.fin_estoque_mudar_unidade(uuid, text, numeric) to authenticated;
revoke execute on function public.fin_estoque_converter_unidade(uuid, text, numeric), public.fin_estoque_itens_custo() from public, anon, authenticated;
