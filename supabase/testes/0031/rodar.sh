#!/bin/bash
# Valida a 0031 (preço de compra e menor unidade do insumo) num Postgres local descartável: esquema 0001–0006,
# dados fictícios, migrations 0007 a 0030, a 0031, os testes anteriores de novo e os testes da 0031.
# Uso: PGHOST=/caminho/do/socket PGPORT=5432 PGUSER=postgres supabase/testes/0031/rodar.sh
set -e
S=$(cd "$(dirname "$0")" && pwd); R=$S/../../migrations; T6=$S/../0006; W=$(mktemp -d)
P="psql -v ON_ERROR_STOP=1 -q -X"
$P -c "drop database if exists teste_0031" -c "create database teste_0031" 2>/dev/null
D="$P -d teste_0031"
for f in $T6/00_stubs.sql $R/000{1,2,3,4,5,6}_*.sql $T6/seed.sql $S/../0007/seed-local.sql; do
  $D -f $f >/dev/null 2>&1 || { echo "falhou: $f"; exit 1; }
done
$D -At -f $T6/conferencia.sql > $W/conf-antes.txt
for f in $R/00{07,08,09,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30}_*.sql; do
  $D --single-transaction -f $f >/dev/null || { echo "falhou: $f"; exit 1; }
done
$D -f $S/../0007/01_permissoes_supabase.sql >/dev/null
echo "1. Esquema e migrations 0001 a 0030 aplicados"
# Insumos em kg, L, porção e un antes da 0031, para conferir a conversão dos dados existentes.
$D -f $S/antes.sql >/dev/null
$D -At -f $S/valores.sql > $W/valores-antes.txt
$D --single-transaction -f $R/0031_preco_compra_insumo.sql >/dev/null || { echo "falhou: 0031"; exit 1; }
$D -f $S/../0007/01_permissoes_supabase.sql >/dev/null
echo "2. 0031 aplicada"
$D -At -f $S/valores.sql > $W/valores-depois.txt
diff $W/valores-antes.txt $W/valores-depois.txt && echo "Valores em reais (fichas, perdas, contagens e notas) iguais antes e depois da conversão"
$D -At -c "select nome, unidade, custo_unitario, compra_preco, compra_quantidade, compra_medida from public.fin_estoque_itens order by nome"
$D -f $S/depois.sql >/dev/null
resumo() { python3 -c "import json,sys; d=json.load(open('$1')); print('$2', d['passaram'], 'de', d['total']); [print('   falhou:', f['caso'], '| esperado', f['esperado'], '| obtido', f['obtido']) for f in d['falhas']]"; }
# Os testes da 0026 têm 2 casos que a 0029 mudou de propósito (NF-e sem itens e empresa sem estoque agora gravam): 25 de 27 é o esperado.
# A 0031 muda de propósito: o custo passa de 4 para 8 casas (5.0000 → 5.00000000: 0018 26 de 28, 0027 8 de 10, 0028 6 de 7) e
# insumo importado em L ou kg nasce em ml ou g (a ficha de 0,28 L vira 280 ml: 0023 10 de 12, 0025 13 de 14).
n=3
for t in 0008 0010 0011 0012 0018 0019 0023 0025 0026 0027 0028 0029 0030; do
  $D -At -f $S/../$t/testes.sql | tail -1 > $W/r$t.json; resumo $W/r$t.json "$n. Testes da $t, com a 0031:"; n=$((n+1))
done
$D -At -f $S/testes.sql | tail -1 > $S/resultado-testes-local.json; resumo $S/resultado-testes-local.json "$n. Testes da 0031:"
$D -At -c "select count(*) from public.fin_lancamentos" -c "select count(*) from public.acessos_central where edita_financeiro" | tr '\n' ' ' | grep -q "^0 0 $" && echo "Testes não deixaram resíduo"
$D -At -f $T6/conferencia.sql > $W/conf-fim.txt
diff -q $W/conf-antes.txt $W/conf-fim.txt >/dev/null && echo "Núcleo do diagnóstico igual ao de antes das migrations"
rm -r $W
