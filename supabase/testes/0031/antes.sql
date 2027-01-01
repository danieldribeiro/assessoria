-- Estoque da empresa A antes da 0031 (apagado em depois.sql): café em Kg, leite em L, presunto em porção e copo em un.
set session_replication_role = replica; -- só para montar a base: contagem já fechada
insert into public.fin_estoque_itens (id, empresa_id, nome, unidade, custo_unitario) values
  ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-0000000000e1', 'Café', 'Kg', 149.9),
  ('00000000-0000-0000-0000-00000000e002', '00000000-0000-0000-0000-0000000000e1', 'Leite', 'L', 5.19),
  ('00000000-0000-0000-0000-00000000e003', '00000000-0000-0000-0000-0000000000e1', 'Presunto', 'porção', 29.9),
  ('00000000-0000-0000-0000-00000000e004', '00000000-0000-0000-0000-0000000000e1', 'Copo', 'un', 0.35),
  ('00000000-0000-0000-0000-00000000e005', '00000000-0000-0000-0000-0000000000e1', 'Chá', 'kg', null);
insert into public.fin_estoque_produtos (id, empresa_id, nome) values ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000e1', 'Latte');
insert into public.fin_estoque_ficha_itens (empresa_id, produto_id, item_id, quantidade) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000e001', 0.018),
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000e002', 0.2),
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000e003', 0.04);
insert into public.fin_estoque_perdas (empresa_id, data, item_id, quantidade, motivo, custo_unitario) values
  ('00000000-0000-0000-0000-0000000000e1', '2026-11-10', '00000000-0000-0000-0000-00000000e002', 1.5, 'vencido', 5);
insert into public.fin_estoque_contagens (id, empresa_id, data, situacao, fechada_em) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000e1', '2026-10-31', 'fechada', now()),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-0000000000e1', '2026-11-30', 'rascunho', null);
insert into public.fin_estoque_contagem_itens (empresa_id, contagem_id, item_id, nome_origem, unidade_origem, quantidade, custo_unitario) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'Café', 'Kg', 45, 99),
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000e001', 'Café', 'Kg', 27.5, null);
set session_replication_role = origin;
