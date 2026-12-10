#!/bin/bash
# Valida a 0029 (notas fiscais) num Postgres local descartável: esquema 0001–0006, dados fictícios, migrations 0007 a 0028,
# os testes da 0026 antes da 0029, a 0029, os testes anteriores de novo e os testes da 0029.
# Uso: PGHOST=/caminho/do/socket PGPORT=5432 PGUSER=postgres supabase/testes/0029/rodar.sh
set -e
S=$(cd "$(dirname "$0")" && pwd); R=$S/../../migrations; T6=$S/../0006; W=$(mktemp -d)
P="psql -v ON_ERROR_STOP=1 -q -X"
$P -c "drop database if exists teste_0029" -c "create database teste_0029" 2>/dev/null
D="$P -d teste_0029"
for f in $T6/00_stubs.sql $R/000{1,2,3,4,5,6}_*.sql $T6/seed.sql $S/../0007/seed-local.sql; do
  $D -f $f >/dev/null 2>&1 || { echo "falhou: $f"; exit 1; }
done
$D -At -f $T6/conferencia.sql > $W/conf-antes.txt
for f in $R/00{07,08,09,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28}_*.sql; do
  $D --single-transaction -f $f >/dev/null || { echo "falhou: $f"; exit 1; }
done
$D -f $S/../0007/01_permissoes_supabase.sql >/dev/null
resumo() { python3 -c "import json,sys; d=json.load(open('$1')); print('$2', d['passaram'], 'de', d['total']); [print('   falhou:', f['caso'], '| esperado', f['esperado'], '| obtido', f['obtido']) for f in d['falhas']]"; }
echo "1. Esquema e migrations 0001 a 0028 aplicados"
$D -At -f $S/../0026/testes.sql | tail -1 > $W/r0026a.json; resumo $W/r0026a.json "2. Testes da 0026, antes da 0029:"
$D --single-transaction -f $R/0029_notas_fiscais.sql >/dev/null || { echo "falhou: 0029"; exit 1; }
$D -f $S/../0007/01_permissoes_supabase.sql >/dev/null
echo "3. 0029 aplicada"
$D -At -f $S/../0008/testes.sql | tail -1 > $W/r0008.json; resumo $W/r0008.json "4. Testes da 0007 e da 0008, com a 0029:"
$D -At -f $S/../0010/testes.sql | tail -1 > $W/r0010.json; resumo $W/r0010.json "5. Testes da 0009 e da 0010, com a 0029:"
$D -At -f $S/../0011/testes.sql | tail -1 > $W/r0011.json; resumo $W/r0011.json "6. Testes da 0011, com a 0029:"
$D -At -f $S/../0018/testes.sql | tail -1 > $W/r0018.json; resumo $W/r0018.json "7. Testes da 0018, com a 0029:"
$D -At -f $S/../0019/testes.sql | tail -1 > $W/r0019.json; resumo $W/r0019.json "8. Testes da 0019, com a 0029:"
$D -At -f $S/../0023/testes.sql | tail -1 > $W/r0023.json; resumo $W/r0023.json "9. Testes da 0023, com a 0029:"
$D -At -f $S/../0025/testes.sql | tail -1 > $W/r0025.json; resumo $W/r0025.json "10. Testes da 0025, com a 0029:"
echo "11. Testes da 0026 com a 0029 (2 mudam de propósito: NF-e sem itens e empresa sem estoque agora gravam):"
$D -At -f $S/../0026/testes.sql | tail -1 > $W/r0026b.json; resumo $W/r0026b.json "    "
$D -At -f $S/../0027/testes.sql | tail -1 > $W/r0027.json; resumo $W/r0027.json "12. Testes da 0027, com a 0029:"
$D -At -f $S/../0028/testes.sql | tail -1 > $W/r0028.json; resumo $W/r0028.json "13. Testes da 0028, com a 0029:"
$D -At -f $S/testes.sql | tail -1 > $S/resultado-testes-local.json; resumo $S/resultado-testes-local.json "14. Testes da 0029:"
$D -At -c "select count(*) from public.fin_estoque_notas" -c "select count(*) from public.fin_notas_arquivos" -c "select count(*) from public.empresas where estoque_ativo" | tr '\n' ' ' | grep -q "^0 0 0 $" && echo "15. Testes não deixaram resíduo"
$D -At -f $T6/conferencia.sql > $W/conf-fim.txt
diff -q $W/conf-antes.txt $W/conf-fim.txt >/dev/null && echo "16. Núcleo do diagnóstico igual ao de antes das migrations"
rm -r $W
