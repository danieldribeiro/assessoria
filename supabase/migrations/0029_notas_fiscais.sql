-- Notas fiscais (pedido de 10/12/2026): a central das notas de compra da empresa, no lugar da pasta do Drive.
--   * A nota pode ser cadastrada antes de a mercadoria chegar ("aguardando recebimento": entrada vazia). Ao marcar o
--     recebimento, a data vira a competência de todos os lançamentos ligados à nota (boletos, parcelas do cartão).
--     Mudar a data depois leva a competência junto. Lançamento ligado a mais de uma nota fica com o recebimento mais cedo.
--   * Ligar uma nota recebida a um lançamento (na nota ou no próprio lançamento) também acerta a competência dele.
--   * Nº do pedido na nota, para achar a nota pelo pedido.
--   * Arquivos da nota (PDF, XML, foto) no armazenamento privado "notas-fiscais": <empresa_id>/<nota_id>/<arquivo>.
--   * Empresas sem o controle de estoque também guardam notas: os itens ficam só como registro (sem insumo), e a nota
--     de produtos pode vir sem itens. Com o estoque ligado, nada muda no custo médio; nota sem recebimento não entra nele.
-- Não muda nenhum dado existente: as notas já gravadas têm entrada e continuam iguais.

-- ---------------------------------------------------------------------------
-- Nota: pedido e recebimento opcional
-- ---------------------------------------------------------------------------

alter table public.fin_estoque_notas
  add column pedido text,
  alter column entrada drop not null;
comment on column public.fin_estoque_notas.entrada is 'Recebimento da mercadoria (entrada no estoque) = competência. Vazio: aguardando recebimento.';
create index fin_estoque_notas_aguardando_idx on public.fin_estoque_notas (empresa_id) where entrada is null;

-- ---------------------------------------------------------------------------
-- Competência dos lançamentos ligados = recebimento da nota
-- ---------------------------------------------------------------------------

-- Acerta a competência dos lançamentos informados pelo recebimento das notas ligadas (o mais cedo, se forem várias).
-- Nota sem recebimento não mexe; lançamento cancelado não muda. Roda com as permissões de quem chama (RLS vale).
create function public.fin_notas_acertar_competencia(p_lancamentos uuid[])
returns integer language plpgsql set search_path = public as $$
declare v_qtd integer;
begin
  update fin_lancamentos l set data_competencia = x.entrada
    from (select nl.lancamento_id, min(n.entrada) as entrada
            from fin_estoque_notas_lancamentos nl join fin_estoque_notas n on n.id = nl.nota_id
           where nl.lancamento_id = any (p_lancamentos) and n.entrada is not null
           group by nl.lancamento_id) x
   where l.id = x.lancamento_id and l.situacao <> 'cancelado' and l.data_competencia is distinct from x.entrada;
  get diagnostics v_qtd = row_count;
  return v_qtd;
end;
$$;

create function public.fin_notas_lancamentos_competencia()
returns trigger language plpgsql set search_path = public as $$
begin
  perform public.fin_notas_acertar_competencia(array[new.lancamento_id]);
  return null;
end;
$$;
create trigger fin_notas_lancamentos_competencia after insert on public.fin_estoque_notas_lancamentos
  for each row execute function public.fin_notas_lancamentos_competencia();

create function public.fin_notas_entrada_competencia()
returns trigger language plpgsql set search_path = public as $$
begin
  perform public.fin_notas_acertar_competencia(array(select lancamento_id from fin_estoque_notas_lancamentos where nota_id = new.id));
  return null;
end;
$$;
create trigger fin_notas_entrada_competencia after update of entrada on public.fin_estoque_notas
  for each row when (old.entrada is distinct from new.entrada) execute function public.fin_notas_entrada_competencia();

-- Marca (ou corrige) o recebimento. As NFS-e ligadas a esta NF-e que ainda aguardam recebem a mesma data.
-- Com o estoque ligado, refaz o custo médio dos insumos da nota.
create function public.fin_notas_receber(p_nota uuid, p_data date)
returns void language plpgsql set search_path = public as $$
declare
  v_empresa uuid;
  v_itens uuid[];
begin
  select empresa_id into v_empresa from fin_estoque_notas where id = p_nota;
  if v_empresa is null then
    raise exception 'Nota não encontrada.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_nao_encontrada';
  end if;
  if not public.pode_usar_financeiro(v_empresa, 'lancar') then
    raise exception 'Sem permissão para mudar notas desta empresa.' using errcode = 'insufficient_privilege';
  end if;
  if p_data is null then
    raise exception 'Informe a data do recebimento.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_recebimento';
  end if;
  update fin_estoque_notas set entrada = p_data where id = p_nota and entrada is distinct from p_data;
  update fin_estoque_notas set entrada = p_data where nota_produto_id = p_nota and entrada is null;
  if public.fin_estoque_ligado(v_empresa) then
    perform public.fin_estoque_notas_ratear(v_empresa, array[p_nota]);
    select coalesce(array_agg(distinct item_id) filter (where item_id is not null), '{}') into v_itens from fin_estoque_notas_itens where nota_id = p_nota;
    perform public.fin_estoque_atualizar_custos(v_empresa, v_itens);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Arquivos da nota
-- ---------------------------------------------------------------------------

create table public.fin_notas_arquivos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  nota_id uuid not null,
  caminho text not null unique,            -- no armazenamento "notas-fiscais": <empresa_id>/<nota_id>/<arquivo>
  nome_arquivo text not null,
  tamanho bigint,
  enviado_por uuid default auth.uid() references public.perfis (id) on delete set null,
  enviado_em timestamptz not null default now(),
  constraint fin_notas_arquivos_nota foreign key (empresa_id, nota_id) references public.fin_estoque_notas (empresa_id, id) on delete cascade,
  constraint fin_notas_arquivos_caminho check (split_part(caminho, '/', 1) = empresa_id::text and split_part(caminho, '/', 2) = nota_id::text),
  constraint fin_notas_arquivos_nome_nao_branco check (btrim(nome_arquivo) <> '')
);
create index fin_notas_arquivos_nota_idx on public.fin_notas_arquivos (nota_id);
create trigger registrar_historico after insert or update or delete on public.fin_notas_arquivos
  for each row execute function public.registrar_historico();

alter table public.fin_notas_arquivos enable row level security;
create policy ler on public.fin_notas_arquivos for select to authenticated using (public.pode_usar_financeiro(empresa_id, 'ler'));
create policy criar on public.fin_notas_arquivos for insert to authenticated with check (public.pode_usar_financeiro(empresa_id, 'lancar'));
create policy apagar on public.fin_notas_arquivos for delete to authenticated using (public.pode_usar_financeiro(empresa_id, 'lancar'));

-- Armazenamento privado, até 10 MB por arquivo. Só onde existe o storage do Supabase. A empresa é a primeira pasta.
do $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit)
  values ('notas-fiscais', 'notas-fiscais', false, 10485760)
  on conflict (id) do nothing;
  execute $p$create policy "notas-fiscais: ler" on storage.objects for select to authenticated
    using (bucket_id = 'notas-fiscais' and public.pode_usar_financeiro(public.envios_empresa_do_caminho(name), 'ler'))$p$;
  execute $p$create policy "notas-fiscais: enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'notas-fiscais' and public.pode_usar_financeiro(public.envios_empresa_do_caminho(name), 'lancar')
                and lower(name) ~ '\.(pdf|xml|jpg|jpeg|png)$')$p$;
  execute $p$create policy "notas-fiscais: apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'notas-fiscais' and public.pode_usar_financeiro(public.envios_empresa_do_caminho(name), 'lancar'))$p$;
end $$;

-- ---------------------------------------------------------------------------
-- Acesso: notas sem a chave do estoque. Só ligar item a insumo continua exigindo o estoque ligado.
-- ---------------------------------------------------------------------------

drop policy criar on public.fin_estoque_notas;
create policy criar on public.fin_estoque_notas for insert to authenticated with check (public.pode_usar_financeiro(empresa_id, 'lancar'));

drop policy criar on public.fin_estoque_notas_itens;
create policy criar on public.fin_estoque_notas_itens for insert to authenticated
  with check (public.pode_usar_financeiro(empresa_id, 'lancar') and (item_id is null or public.fin_estoque_ligado(empresa_id)));
drop policy alterar on public.fin_estoque_notas_itens;
create policy alterar on public.fin_estoque_notas_itens for update to authenticated
  using (public.pode_usar_financeiro(empresa_id, 'lancar'))
  with check (public.pode_usar_financeiro(empresa_id, 'lancar') and (item_id is null or public.fin_estoque_ligado(empresa_id)));

drop policy criar on public.fin_estoque_notas_lancamentos;
create policy criar on public.fin_estoque_notas_lancamentos for insert to authenticated with check (public.pode_usar_financeiro(empresa_id, 'lancar'));

-- ---------------------------------------------------------------------------
-- Gravar nota: pedido, recebimento opcional, sem exigir o estoque (ver o começo). O resto é igual à 0026.
-- ---------------------------------------------------------------------------

create or replace function public.fin_estoque_salvar_nota(p_empresa uuid, p_id uuid, p_nota jsonb)
returns uuid language plpgsql set search_path = public as $$
declare
  v_id uuid := p_id;
  v_tipo text := p_nota ->> 'tipo';
  v_doc text := nullif(regexp_replace(coalesce(p_nota ->> 'emitente_documento', ''), '\D', '', 'g'), '');
  v_fornecedor text;
  v_nome text := btrim(coalesce(p_nota ->> 'emitente_nome', ''));
  v_contraparte uuid := nullif(p_nota ->> 'contraparte_id', '')::uuid;
  v_fin jsonb := coalesce(p_nota -> 'financeiro', '{"modo":"nenhum"}');
  v_modo text;
  v_antigos uuid[] := '{}';
  v_notas_ratear uuid[] := '{}';
  v_itens uuid[];
  v_item uuid;
  v_chave text;
  v_ordem integer := 0;
  v_soma numeric;
  v_qtd integer;
  v_numero text;
  v_valor numeric;
  v_estoque boolean := public.fin_estoque_ligado(p_empresa);
  e record;
  d record;
begin
  if not public.pode_usar_financeiro(p_empresa, 'lancar') then
    raise exception 'Sem permissão para lançar notas nesta empresa.' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(p_nota -> 'itens') is distinct from 'array' then
    raise exception 'Nota inválida.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_invalida';
  end if;
  -- 0029: a nota de produtos pode vir sem itens (compra que não é de estoque, ou empresa sem estoque); os itens, se vierem,
  -- só se ligam a insumos quando o estoque está ligado.
  if not v_estoque and exists (select 1 from jsonb_array_elements(p_nota -> 'itens') x
                                where nullif(x ->> 'item_id', '') is not null or jsonb_typeof(x -> 'criar_insumo') = 'object') then
    raise exception 'O controle de estoque está desligado nesta empresa: os itens da nota não se ligam a insumos.'
      using errcode = 'check_violation', constraint = 'fin_estoque_desligado';
  end if;
  if v_tipo = 'servico' and jsonb_array_length(p_nota -> 'itens') > 0 then
    raise exception 'A nota de serviço não tem itens: o valor dela é rateado entre os itens da NF-e ligada.'
      using errcode = 'check_violation', constraint = 'fin_estoque_notas_servico_sem_itens';
  end if;
  v_fornecedor := case when length(v_doc) = 14 then left(v_doc, 8) else coalesce(v_doc, '') end;

  -- Fornecedor: o informado, ou o cadastrado com o mesmo CNPJ (ou a mesma raiz), ou o mesmo nome; senão, cadastra.
  if v_contraparte is null and v_nome <> '' then
    select id into v_contraparte from fin_contrapartes
     where empresa_id = p_empresa and v_doc is not null
       and (documento = v_doc or (length(v_doc) = 14 and left(documento, 8) = left(v_doc, 8)))
     order by (documento = v_doc) desc, ativa desc, nome limit 1;
    if v_contraparte is null then
      select id into v_contraparte from fin_contrapartes where empresa_id = p_empresa and lower(btrim(nome)) = lower(v_nome);
    end if;
    if v_contraparte is null then
      insert into fin_contrapartes (empresa_id, nome, tipo, documento)
      values (p_empresa, v_nome, 'fornecedor', case when length(v_doc) in (11, 14) then v_doc end)
      returning id into v_contraparte;
    end if;
  end if;

  if v_id is null then
    insert into fin_estoque_notas (empresa_id, tipo, chave, numero, serie, emissao, entrada, contraparte_id, emitente_documento, emitente_nome,
                                   valor_total, valor_frete, nota_produto_id, remessa, origem, arquivo_nome, informacoes, observacoes, pedido)
    values (p_empresa, v_tipo, nullif(btrim(p_nota ->> 'chave'), ''), nullif(btrim(p_nota ->> 'numero'), ''), nullif(btrim(p_nota ->> 'serie'), ''),
            (p_nota ->> 'emissao')::date, nullif(p_nota ->> 'entrada', '')::date, v_contraparte, v_doc, v_nome,
            (p_nota ->> 'valor_total')::numeric, coalesce((p_nota ->> 'valor_frete')::numeric, 0), nullif(p_nota ->> 'nota_produto_id', '')::uuid,
            nullif(btrim(p_nota ->> 'remessa'), ''), coalesce(p_nota ->> 'origem', 'manual'), nullif(btrim(p_nota ->> 'arquivo_nome'), ''),
            nullif(btrim(p_nota ->> 'informacoes'), ''), nullif(btrim(p_nota ->> 'observacoes'), ''), nullif(btrim(p_nota ->> 'pedido'), ''))
    returning id into v_id;
  else
    -- O que a versão anterior afetava também é refeito: as notas de produto ligadas e os insumos dos itens antigos.
    select coalesce(array_agg(distinct item_id) filter (where item_id is not null), '{}') into v_antigos from fin_estoque_notas_itens where nota_id = v_id;
    select array_remove(array[n.id, n.nota_produto_id] || coalesce(array_agg(r.id), '{}'), null) into v_notas_ratear
      from fin_estoque_notas n left join fin_estoque_notas r on r.empresa_id = n.empresa_id and r.remessa = n.remessa and n.remessa is not null
     where n.id = v_id and n.empresa_id = p_empresa group by n.id, n.nota_produto_id;
    if v_notas_ratear is null then
      raise exception 'Nota não encontrada.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_nao_encontrada';
    end if;
    update fin_estoque_notas set chave = nullif(btrim(p_nota ->> 'chave'), ''), numero = nullif(btrim(p_nota ->> 'numero'), ''),
           serie = nullif(btrim(p_nota ->> 'serie'), ''), emissao = (p_nota ->> 'emissao')::date, entrada = nullif(p_nota ->> 'entrada', '')::date,
           contraparte_id = v_contraparte, emitente_documento = v_doc, emitente_nome = v_nome,
           valor_total = (p_nota ->> 'valor_total')::numeric, valor_frete = coalesce((p_nota ->> 'valor_frete')::numeric, 0),
           nota_produto_id = nullif(p_nota ->> 'nota_produto_id', '')::uuid, remessa = nullif(btrim(p_nota ->> 'remessa'), ''),
           observacoes = nullif(btrim(p_nota ->> 'observacoes'), ''), pedido = nullif(btrim(p_nota ->> 'pedido'), ''), tipo = v_tipo
     where id = v_id;
    delete from fin_estoque_notas_itens where nota_id = v_id;
  end if;

  -- Itens: cada um ligado ao insumo (ou criando um), e o de-para atualizado para a próxima nota.
  for e in select x.valor from jsonb_array_elements(p_nota -> 'itens') with ordinality x(valor, ordem) order by x.ordem loop
    v_item := nullif(e.valor ->> 'item_id', '')::uuid;
    if v_item is null and jsonb_typeof(e.valor -> 'criar_insumo') = 'object' then
      select id into v_item from fin_estoque_itens
       where empresa_id = p_empresa and lower(btrim(nome)) = lower(btrim(e.valor -> 'criar_insumo' ->> 'nome'));
      if v_item is null then
        insert into fin_estoque_itens (empresa_id, nome, unidade, categoria)
        values (p_empresa, btrim(e.valor -> 'criar_insumo' ->> 'nome'), coalesce(nullif(btrim(e.valor -> 'criar_insumo' ->> 'unidade'), ''), 'un'),
                nullif(btrim(e.valor -> 'criar_insumo' ->> 'categoria'), ''))
        returning id into v_item;
      end if;
    end if;
    v_ordem := v_ordem + 1;
    insert into fin_estoque_notas_itens (empresa_id, nota_id, ordem, codigo, descricao, unidade, quantidade, valor, item_id, fator)
    values (p_empresa, v_id, v_ordem, nullif(btrim(e.valor ->> 'codigo'), ''), btrim(coalesce(e.valor ->> 'descricao', '')),
            nullif(btrim(e.valor ->> 'unidade'), ''), (e.valor ->> 'quantidade')::numeric, (e.valor ->> 'valor')::numeric,
            v_item, coalesce((e.valor ->> 'fator')::numeric, 1));
    v_chave := coalesce(nullif(btrim(e.valor ->> 'codigo'), ''), lower(btrim(e.valor ->> 'descricao')));
    if v_estoque and v_fornecedor <> '' and v_chave <> '' then
      insert into fin_estoque_depara (empresa_id, fornecedor, chave, item_id, fator, ignorar)
      values (p_empresa, v_fornecedor, v_chave, v_item, case when v_item is null then 1 else coalesce((e.valor ->> 'fator')::numeric, 1) end, v_item is null)
      on conflict (empresa_id, fornecedor, chave) do update
        set item_id = excluded.item_id, fator = excluded.fator, ignorar = excluded.ignorar, atualizado_em = now();
    end if;
  end loop;

  -- Financeiro.
  v_modo := coalesce(v_fin ->> 'modo', 'nenhum');
  if v_modo not in ('criar', 'ligar', 'nenhum', 'manter') then
    raise exception 'Escolha o que fazer com o pagamento da nota.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_financeiro_invalido';
  end if;
  if v_modo <> 'manter' then
    delete from fin_estoque_notas_lancamentos where nota_id = v_id;
  end if;
  if v_modo = 'criar' then
    if jsonb_typeof(v_fin -> 'duplicatas') is distinct from 'array' or jsonb_array_length(v_fin -> 'duplicatas') = 0 then
      raise exception 'Informe os vencimentos da nota.' using errcode = 'check_violation', constraint = 'fin_estoque_notas_sem_vencimentos';
    end if;
    select sum((x ->> 'valor')::numeric), count(*) into v_soma, v_qtd from jsonb_array_elements(v_fin -> 'duplicatas') x;
    if v_soma <> (p_nota ->> 'valor_total')::numeric then
      raise exception 'A soma dos vencimentos (%) não bate com o total da nota (%).', v_soma, (p_nota ->> 'valor_total')::numeric
        using errcode = 'check_violation', constraint = 'fin_estoque_notas_vencimentos_soma';
    end if;
    v_numero := coalesce(case when v_tipo = 'servico' then 'NFS ' else 'NF ' end || nullif(btrim(p_nota ->> 'numero'), ''), case when v_tipo = 'servico' then 'NFS' else 'NF' end);
    for d in select x.valor, x.ordem from jsonb_array_elements(v_fin -> 'duplicatas') with ordinality x(valor, ordem) order by x.ordem loop
      v_valor := (d.valor ->> 'valor')::numeric;
      insert into fin_estoque_notas_lancamentos (empresa_id, nota_id, lancamento_id)
      values (p_empresa, v_id, public.fin_lancar(
        p_empresa, 'saida', v_valor, nullif(v_fin ->> 'conta_caixa_id', '')::uuid, 'previsto',
        -- Competência: o recebimento; sem ele, a emissão (ou hoje). Ao marcar o recebimento, a competência vai junto.
        coalesce(nullif(p_nota ->> 'entrada', '')::date, (p_nota ->> 'emissao')::date, current_date),
        (d.valor ->> 'vencimento')::date, null,
        v_numero || ' · ' || v_nome || case when v_qtd > 1 then ' (' || d.ordem || '/' || v_qtd || ')' else '' end,
        v_numero, false, jsonb_build_array(jsonb_build_object('conta_id', v_fin ->> 'conta_id', 'valor', v_valor)), v_contraparte, null));
    end loop;
  elsif v_modo = 'ligar' then
    insert into fin_estoque_notas_lancamentos (empresa_id, nota_id, lancamento_id)
    select distinct p_empresa, v_id, x::uuid from jsonb_array_elements_text(coalesce(v_fin -> 'lancamentos', '[]')) x;
  end if;

  -- Rateio de serviço e frete, e custo médio dos insumos tocados (os de agora e os da versão anterior).
  select v_notas_ratear || array_remove(array[n.id, n.nota_produto_id], null) into v_notas_ratear from fin_estoque_notas n where n.id = v_id;
  perform public.fin_estoque_notas_ratear(p_empresa, v_notas_ratear);
  select coalesce(array_agg(distinct i.item_id), '{}') into v_itens
    from fin_estoque_notas_itens i join fin_estoque_notas n on n.id = i.nota_id
   where i.item_id is not null and (n.id = any (v_notas_ratear) or n.remessa in (select remessa from fin_estoque_notas where id = any (v_notas_ratear)));
  perform public.fin_estoque_atualizar_custos(p_empresa, v_itens || v_antigos);
  return v_id;
end;
$$;

-- As funções rodam com as permissões de quem chama (RLS vale); as de gatilho não são chamadas direto.
revoke execute on function public.fin_notas_acertar_competencia(uuid[]), public.fin_notas_receber(uuid, date) from public, anon;
grant execute on function public.fin_notas_acertar_competencia(uuid[]), public.fin_notas_receber(uuid, date) to authenticated;
revoke execute on function public.fin_notas_lancamentos_competencia(), public.fin_notas_entrada_competencia() from public, anon, authenticated;
