-- Valores em reais que a conversão não pode mudar.
select 'ficha', p.nome, round(sum(f.quantidade * i.custo_unitario), 4) from public.fin_estoque_ficha_itens f
  join public.fin_estoque_itens i on i.id = f.item_id join public.fin_estoque_produtos p on p.id = f.produto_id group by p.nome;
select 'perdas', round(sum(quantidade * custo_unitario), 4) from public.fin_estoque_perdas;
select 'rascunho', round(sum(l.quantidade * i.custo_unitario), 4) from public.fin_estoque_contagem_itens l
  join public.fin_estoque_contagens c on c.id = l.contagem_id join public.fin_estoque_itens i on i.id = l.item_id where c.situacao = 'rascunho';
select 'fechada', l.unidade_origem, l.quantidade, round(l.custo_unitario, 4) from public.fin_estoque_contagem_itens l
  join public.fin_estoque_contagens c on c.id = l.contagem_id where c.situacao = 'fechada';
