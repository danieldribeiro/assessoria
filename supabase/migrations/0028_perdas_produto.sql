-- Perda de produto pronto (ex.: um Frappe caramel derrubado). A tela anota a perda escolhendo o produto e a quantidade;
-- o sistema grava uma linha de perda por insumo da ficha técnica (quantidade da ficha × quantidade perdida), todas com o
-- mesmo "grupo". Assim o valor continua vindo do custo de cada insumo, e a lista mostra uma linha só por produto.
-- A quantidade passa a guardar 6 casas decimais (como a ficha técnica), para não zerar insumo de porção pequena.
-- Só acrescenta colunas que podem ficar vazias e alarga a quantidade. Não muda nenhum valor existente.

alter table public.fin_estoque_perdas alter column quantidade type numeric(17, 6);

alter table public.fin_estoque_perdas
  add column produto_id uuid,
  add column produto_quantidade numeric(14, 3),
  add column grupo uuid,
  add constraint fin_estoque_perdas_produto foreign key (empresa_id, produto_id)
    references public.fin_estoque_produtos (empresa_id, id),
  add constraint fin_estoque_perdas_produto_junto check (
    (produto_id is null and produto_quantidade is null and grupo is null)
    or (produto_id is not null and produto_quantidade > 0 and grupo is not null)
  );

create index fin_estoque_perdas_grupo_idx on public.fin_estoque_perdas (grupo) where grupo is not null;
