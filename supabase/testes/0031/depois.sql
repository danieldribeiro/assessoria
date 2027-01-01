-- Apaga a base de antes.sql, para os testes começarem do zero.
set session_replication_role = replica;
delete from public.fin_estoque_contagem_itens; delete from public.fin_estoque_contagens; delete from public.fin_estoque_perdas;
delete from public.fin_estoque_ficha_itens; delete from public.fin_estoque_produtos; delete from public.fin_estoque_conversoes;
delete from public.fin_estoque_itens;
set session_replication_role = origin;
