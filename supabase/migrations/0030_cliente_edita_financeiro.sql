-- Cliente que lança e edita o financeiro da própria empresa.
-- A equipe marca, acesso por acesso da central, que aquela pessoa também lança e edita o financeiro
-- (lançamentos, cartões, extratos, notas fiscais, estoque, fornecedores, plano de contas e contas de caixa)
-- só daquela empresa. Precisa também da chave "financeiro na central" da empresa (0012) ligada.
-- Diagnósticos, arquivos e as outras empresas continuam só com a equipe: eh_equipe() não muda.
-- Não muda nenhum dado: a marcação nasce desligada em todos os acessos.

alter table public.acessos_central
  add column if not exists edita_financeiro boolean not null default false;

-- A pessoa logada lança e edita o financeiro desta empresa? Roda como dono porque o cliente não lê
-- acessos_central nem empresas. Ninguém de fora da equipe altera acessos_central (regra "equipe" da 0005).
create or replace function public.cliente_edita_financeiro(p_empresa uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.acessos_central a
    join public.empresas e on e.id = a.empresa_id
    where a.empresa_id = p_empresa
      and a.email = public.email_atual()
      and a.email <> ''
      and a.edita_financeiro
      and e.financeiro_na_central
  );
$$;

-- Permissão única do financeiro (F1): a equipe faz tudo em todas as empresas; o cliente com a chave
-- ligada lê; o cliente marcado para editar também lança e administra, só na própria empresa.
create or replace function public.pode_usar_financeiro(p_empresa uuid, p_acao text)
returns boolean language sql stable set search_path = public as $$
  select p_empresa is not null
     and p_acao in ('ler', 'lancar', 'administrar')
     and (public.eh_equipe()
          or (p_acao = 'ler' and public.cliente_ve_financeiro(p_empresa))
          or (p_acao in ('lancar', 'administrar') and public.cliente_edita_financeiro(p_empresa)));
$$;

-- Empresa para a tela do financeiro na central: agora diz também se a pessoa edita e se o estoque está ligado.
create or replace function public.central_financeiro_empresa(p_empresa uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', e.id, 'nome', e.nome, 'segmento', e.segmento,
                            'estoque_ativo', e.estoque_ativo,
                            'edita', public.pode_usar_financeiro(p_empresa, 'lancar'))
  from public.empresas e
  where e.id = p_empresa and public.pode_usar_financeiro(p_empresa, 'ler');
$$;

revoke execute on function public.cliente_edita_financeiro(uuid) from public, anon;
grant execute on function public.cliente_edita_financeiro(uuid) to authenticated;
