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

Execute [conferir-recebimentos.sql](conferir-recebimentos.sql) com acesso administrativo para listar títulos sem conta e valores ajustados na importação. A consulta retorna uma linha por título. As colunas `sem_conta` e `revisar_importacao` podem estar marcadas juntas. Confronte o pedido, a parcela, a data, a forma de pagamento e o valor com o comprovante e o extrato. Registre a conta confirmada e o destino da diferença em controle privado. Não some os dois grupos nem lance outra baixa para preencher uma conta ausente.

## Login, telas e salvamentos

Aplique as migrations em ordem antes de atualizar o Express e a interface juntos. A migration `20261226115759_restringir_leituras_por_modulo.sql` restringe as RPCs por domínio, inclusive para clientes que usem o adaptador Edge. Confira o [contrato da API](../docs/etapa-4-1-api-padronizada.md) e as [políticas de acesso](../docs/etapa-3-2-rls.md).

1. Verifique se `GET /api/v1/modulo` sem credencial retorna 401. Entre com uma conta restrita e confira se as telas permitidas carregam.
2. Teste uma conta com acesso apenas ao painel. Uma consulta a contas financeiras deve retornar 403. Repita com acesso financeiro para confirmar o caminho permitido.
3. Teste a edição de um registro, o reenvio da mesma operação e o conflito entre duas sessões. Uma página parcial nunca deve substituir a coleção completa.

A revisão de escrita é comum à empresa. O navegador consulta a revisão a cada 60 segundos. Em conflito, confira o rascunho e os dados atuais antes de reenviar.

## Ensaio de 24/12/2026

Com o ZIP de 09/12 preparado e PostgreSQL 17 local, a aplicação levou 95,4 s e a verificação levou 12,3 s. Repetir a mesma origem levou 14,1 s sem duplicação. Esses tempos excluem o preparo do ZIP e a latência de rede do ambiente oficial.

A conferência dos 20 domínios encontrou 3.307 clientes, 4.258 pedidos, 4.964 itens e 5.377 recebíveis. As 110 origens de carga foram vinculadas em `cimento_core.pedido_entradas`. O estoque fechou sem divergência. Os pagamentos de PV-125, PV-268 e PV-303 somam R$ 626,90 acima do nominal. Consulte `cimento_core.divergencias_pagamentos` e valide os comprovantes antes de lançar qualquer crédito. A importação continua marcada como parcial. Os nove perfis importados precisam de vinculação explícita para obter acesso.

Uma edição por tipo, seguida de releitura em transação local revertida, levou 71 ms para cliente, 150 ms para pedido, 83 ms para entrada e 32 ms para recebível. São amostras individuais. Para verificar conflitos entre gravações, repetição de requisições e permissões, rode `npm run test:postgres`. Execute `npm run test:unit` para validar regras e interface com rede simulada.
