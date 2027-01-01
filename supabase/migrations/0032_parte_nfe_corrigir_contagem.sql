-- Preço dividido entre NF-e e NFS-e, e correção de contagem fechada.
--   * Fornecedor ganha "parte do preço na NF-e" (ex.: franquia que fatura 45% como produto e o resto como serviço). Enquanto a
--     NFS-e não é ligada à nota, o serviço é estimado: valor dos itens ÷ 45% − valor dos itens. Ligada, vale o valor real.
--     O frete continua dividido na proporção do valor dos itens (notas com a mesma remessa dividem o frete).
--   * Item esquecido ou com custo errado numa contagem fechada é incluído ou corrigido sozinho: o custo das outras linhas não muda.
--   * Reabrir uma contagem antiga (em kg ou L) converte as linhas para a unidade de hoje do insumo (0031), com o mesmo valor em reais.
-- Não muda nenhum dado existente.

alter table public.fin_contrapartes
  add column parte_nfe numeric(5, 2), -- % do preço que vem na NF-e; vazio = o preço inteiro
  add constraint fin_contrapartes_parte_nfe_valida check (parte_nfe > 0 and parte_nfe <= 100);

-- Igual à 0026, mais a estimativa do serviço.
create or replace function public.fin_estoque_notas_ratear(p_empresa uuid, p_notas uuid[])
returns void language plpgsql set search_path = public as $$
declare
  v_notas uuid[];
  v_nota uuid;
  v_grupo uuid[];
  v_partes numeric[];
  v_ids uuid[];
  v_total numeric;
  v_feitas uuid[] := '{}';
begin
  -- As notas de produto pedidas + as da mesma remessa.
  select coalesce(array_agg(distinct n.id), '{}') into v_notas
    from fin_estoque_notas n
   where n.empresa_id = p_empresa and n.tipo = 'produto'
     and (n.id = any (p_notas)
          or n.remessa in (select r.remessa from fin_estoque_notas r where r.id = any (p_notas) and r.remessa is not null and r.empresa_id = p_empresa));

  foreach v_nota in array v_notas loop
    -- Serviço: as NFS-e ligadas a esta nota, rateadas entre os itens dela.
    select sum(valor_total) into v_total from fin_estoque_notas where nota_produto_id = v_nota;
    -- Sem NFS-e ligada: estima o serviço pela parte do preço que o fornecedor cobra na NF-e. Com ela, vale o valor real.
    if v_total is null then
      select round(coalesce(sum(i.valor), 0) * (100 - c.parte_nfe) / c.parte_nfe, 2) into v_total
        from fin_estoque_notas n join fin_contrapartes c on c.id = n.contraparte_id
             join fin_estoque_notas_itens i on i.nota_id = n.id
       where n.id = v_nota and c.parte_nfe is not null group by c.parte_nfe;
    end if;
    v_total := coalesce(v_total, 0);
    select array_agg(id order by ordem, id), array_agg(valor order by ordem, id) into v_ids, v_partes
      from fin_estoque_notas_itens where nota_id = v_nota;
    if v_ids is not null then
      v_partes := public.fin_estoque_ratear(v_total, v_partes);
      update fin_estoque_notas_itens i set servico = x.parte
        from unnest(v_ids, v_partes) x(id, parte) where i.id = x.id and i.servico is distinct from x.parte;
    end if;

    -- Frete: o da remessa inteira (ou só o desta nota), rateado entre todos os itens da remessa.
    if v_nota = any (v_feitas) then continue; end if;
    select coalesce(array_agg(n.id), array[v_nota]) into v_grupo
      from fin_estoque_notas n, fin_estoque_notas a
     where a.id = v_nota and n.empresa_id = a.empresa_id and n.tipo = 'produto'
       and (n.id = a.id or (a.remessa is not null and n.remessa = a.remessa));
    v_feitas := v_feitas || v_grupo;
    select coalesce(sum(valor_frete), 0) into v_total from fin_estoque_notas where id = any (v_grupo);
    select array_agg(i.id order by n.entrada, n.chave, n.criado_em, n.id, i.ordem, i.id), array_agg(i.valor order by n.entrada, n.chave, n.criado_em, n.id, i.ordem, i.id)
      into v_ids, v_partes
      from fin_estoque_notas_itens i join fin_estoque_notas n on n.id = i.nota_id
     where i.nota_id = any (v_grupo);
    if v_ids is not null then
      v_partes := public.fin_estoque_ratear(v_total, v_partes);
      update fin_estoque_notas_itens i set frete = x.parte
        from unnest(v_ids, v_partes) x(id, parte) where i.id = x.id and i.frete is distinct from x.parte;
    end if;
  end loop;
end;
$$;

-- Mudou a parte do fornecedor: refaz o rateio das notas dele e o custo médio dos insumos com compra depois da última contagem.
create function public.fin_contrapartes_parte_nfe()
returns trigger language plpgsql set search_path = public as $$
declare v_notas uuid[]; v_itens uuid[]; v_desde date;
begin
  select coalesce(array_agg(id), '{}') into v_notas from fin_estoque_notas where contraparte_id = new.id and tipo = 'produto';
  perform public.fin_estoque_notas_ratear(new.empresa_id, v_notas);
  select max(data) into v_desde from fin_estoque_contagens where empresa_id = new.empresa_id and situacao = 'fechada';
  select coalesce(array_agg(distinct i.item_id), '{}') into v_itens
    from fin_estoque_notas_itens i join fin_estoque_notas n on n.id = i.nota_id
   where n.id = any (v_notas) and i.item_id is not null and n.entrada > coalesce(v_desde, '-infinity'::date);
  perform public.fin_estoque_atualizar_custos(new.empresa_id, v_itens);
  return null;
end;
$$;
create trigger fin_contrapartes_parte_nfe after update of parte_nfe on public.fin_contrapartes
  for each row when (old.parte_nfe is distinct from new.parte_nfe) execute function public.fin_contrapartes_parte_nfe();

-- Contagem fechada antes da 0031 pode estar em kg ou L e o insumo hoje em g ou ml.
create function public.fin_estoque_contagens_reaberta()
returns trigger language plpgsql set search_path = public as $$
begin
  update fin_estoque_contagem_itens l
     set quantidade = l.quantidade * x.fator, custo_unitario = l.custo_unitario / x.fator, unidade_origem = x.unidade
    from (select c.id, i.unidade, public.fin_estoque_fator(i.id, i.unidade, i.conteudo, i.conteudo_medida, c.unidade_origem) as fator
            from fin_estoque_contagem_itens c join fin_estoque_itens i on i.id = c.item_id
           where c.contagem_id = new.id and c.unidade_origem is not null) x
   where l.id = x.id and x.fator is not null and x.fator <> 1;
  return null;
end;
$$;
create trigger fin_estoque_contagens_reaberta after update of situacao on public.fin_estoque_contagens
  for each row when (old.situacao = 'fechada' and new.situacao = 'rascunho') execute function public.fin_estoque_contagens_reaberta();

-- Inclui um insumo numa contagem fechada, ou troca a quantidade e o custo dele, sem mexer no custo dos outros.
-- Quantidade na unidade do insumo; sem custo informado, vale o de hoje. Roda com as permissões de quem chama (RLS vale).
create function public.fin_estoque_corrigir_contagem(p_contagem uuid, p_item uuid, p_quantidade numeric, p_custo numeric default null)
returns void language plpgsql set search_path = public as $$
declare
  c fin_estoque_contagens;
  i fin_estoque_itens;
  v_custo numeric;
begin
  select * into c from fin_estoque_contagens where id = p_contagem for update;
  if c.id is null then
    raise exception 'Contagem não encontrada.' using errcode = 'check_violation', constraint = 'fin_estoque_contagem_nao_encontrada';
  end if;
  if not public.pode_usar_financeiro(c.empresa_id, 'lancar') then
    raise exception 'Sem permissão para mudar contagens desta empresa.' using errcode = 'insufficient_privilege';
  end if;
  if c.situacao <> 'fechada' then
    raise exception 'A contagem está aberta.' using errcode = 'check_violation', constraint = 'fin_estoque_contagem_aberta';
  end if;
  select * into i from fin_estoque_itens where id = p_item and empresa_id = c.empresa_id;
  if i.id is null then
    raise exception 'Insumo não encontrado.' using errcode = 'check_violation', constraint = 'fin_estoque_contagem_insumo';
  end if;
  if p_quantidade is null or p_quantidade < 0 then
    raise exception 'Informe a quantidade contada.' using errcode = 'check_violation', constraint = 'fin_estoque_contagem_itens_quantidade_valida';
  end if;
  v_custo := coalesce(p_custo, i.custo_unitario);

  update fin_estoque_contagens set situacao = 'rascunho', fechada_em = null, fechada_por = null where id = c.id;
  -- Insumo repetido na planilha (duas linhas): fica uma só, com a quantidade informada.
  delete from fin_estoque_contagem_itens where contagem_id = c.id and item_id = i.id
     and id <> (select id from fin_estoque_contagem_itens where contagem_id = c.id and item_id = i.id order by ordem, id limit 1);
  update fin_estoque_contagem_itens set quantidade = p_quantidade, custo_unitario = v_custo, unidade_origem = i.unidade, fora_do_cmv = i.fora_do_cmv
   where contagem_id = c.id and item_id = i.id;
  if not found then
    insert into fin_estoque_contagem_itens (empresa_id, contagem_id, item_id, nome_origem, categoria_origem, unidade_origem, quantidade, custo_unitario, fora_do_cmv, ordem)
    values (c.empresa_id, c.id, i.id, i.nome, i.categoria, i.unidade, p_quantidade, v_custo, i.fora_do_cmv,
            (select coalesce(max(ordem), 0) + 1 from fin_estoque_contagem_itens where contagem_id = c.id));
  end if;
  update fin_estoque_contagens set situacao = 'fechada', fechada_em = c.fechada_em, fechada_por = c.fechada_por where id = c.id;

  -- É a última contagem e há compra depois dela: o custo médio do insumo parte do valor corrigido.
  if c.data = (select max(data) from fin_estoque_contagens where empresa_id = c.empresa_id and situacao = 'fechada')
     and exists (select 1 from fin_estoque_notas_itens x join fin_estoque_notas n on n.id = x.nota_id where x.item_id = i.id and n.entrada > c.data) then
    perform public.fin_estoque_atualizar_custos(c.empresa_id, array[i.id]);
  end if;
end;
$$;

revoke execute on function public.fin_estoque_corrigir_contagem(uuid, uuid, numeric, numeric) from public, anon;
grant execute on function public.fin_estoque_corrigir_contagem(uuid, uuid, numeric, numeric) to authenticated;
revoke execute on function public.fin_contrapartes_parte_nfe(), public.fin_estoque_contagens_reaberta() from public, anon, authenticated;
