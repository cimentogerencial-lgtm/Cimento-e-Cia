# Banco relacional do Cimento & Cia

A aplicação usa `cimento_core` como fonte de dados. A API projeta o estado para o navegador e aplica alterações parciais na mesma ordem sob bloqueio da revisão. Não há espelho de coleções por posição. Em `cimento_app`, `workspace` controla a revisão, `members` vincula o Auth às permissões e `perfis_importados` guarda os perfis de origem sem conceder acesso.

## Carga oficial em uma base nova

1. Escolha um projeto Supabase vazio. Confira o projeto vinculado antes de executar `supabase db push`. Aplique todas as migrations da branch em ordem. A instalação nova cria as tabelas sem exigir o backup. Os trechos de transição detectam se existe o esquema anterior.
2. No computador administrativo com Node 24, execute `npm ci`. Prepare o ZIP completo do Firestore ou o JSON de documentos em uma pasta nova e privada.
3. Configure `DATABASE_URL` ou `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` e `PGPASSWORD` no ambiente do processo. Use conexão administrativa direta como postgres com TLS. O navegador não recebe essa credencial.
4. Simule, confira o relatório e só então aplique. A carga ocorre em uma transação separada das migrations. Verifique novamente antes de abrir o sistema.

```powershell
node scripts/preparar-exportacao-firestore.cjs "C:\privado\backup.zip" "C:\privado\carga"
npm run migrate:relational -- "C:\privado\carga" --simular
npm run migrate:relational -- "C:\privado\carga" --aplicar
npm run migrate:relational -- "C:\privado\carga" --verificar
```

O leitor do ZIP valida CRC e inventário das partes, segue o documento `empresas/cimento-e-cia` e recompõe a revisão ativa por índices, revisão e comprimento UTF-16. A preparação gera `state.json` e `manifest.json`. Proteja esses arquivos como o próprio backup. Não versione o ZIP nem os dados descompactados.

A conferência compara quantidades esperadas em 20 domínios, pedidos sem itens, valores financeiros e saldo por produto e unidade. Divergências revertem a transação. Repetir o mesmo SHA-256 verifica os dados sem reaplicar. Outra origem exige base nova para evitar sobrescrever operações e acessos.

A importação não cria credenciais nem envia convites. Vincule somente usuários autorizados pelo fluxo de administração. O provisionamento de usuários e a implantação das Edge Functions são independentes da carga do banco.

## Conferência e recuperação

- Consulte `cimento_core.migracoes_relacionais_log` como administrador. Confira `integridade_ok`, `estoque_divergencias`, `contagens`, `totais` e `rejeitados`. O status `parcial` sinaliza ajustes que exigem revisão, mesmo com integridade válida.
- Um valor pago acima do título fica preservado em `valor_pago_original`. O valor operacional respeita o limite do título. Confira a diferença com o financeiro antes de liberar o uso.
- Produtos fora do catálogo podem estar inativos para preservar referências de estoque. As consultas operacionais consideram apenas os ativos. Não associe descrições antigas a um SKU de outro peso por semelhança.
- Mantenha o backup original até a homologação. Para trocar a origem ou recuperar uma importação, use outra base limpa, valide e só depois direcione a aplicação para ela.

```sql
select codigo_legado, pedido_codigo, valor, valor_pago, valor_pago_original,
       valor_pago_original - valor_pago as diferenca
from cimento_core.recebiveis
where valor_pago_original is not null;
```
