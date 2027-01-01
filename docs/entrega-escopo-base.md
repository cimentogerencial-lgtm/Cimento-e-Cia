# Cimento & Cia — entrega das cinco etapas

Atualização de 01/01/2027. O projeto de testes recebeu as seis migrações e as funções `manage-users` v5 e `cimento-api` v3. O histórico local foi alinhado às 20 versões remotas. Não reaplique os arquivos de 31/12 com a numeração antiga. A produção e os lançamentos financeiros ficaram fora desta atualização.

## Situação por etapa

| Etapa | Implementação | Critério ainda pendente |
| --- | --- | --- |
| 1. Organização e manutenção | Remoção de funções sem uso, mapa atualizado de dependências e descarte de respostas antigas após baixa ou troca de sessão | Conferir os fluxos em duas abas com o servidor publicado em homologação |
| 2. Banco e consultas | Índices para consultas de carga e transferência, busca por documento e atualização do contato sem recarregar o histórico inteiro | Validar o tempo das telas em uso normal com perfis distintos |
| 3. Segurança | Expiração por inatividade, validação da origem administrativa, restrições por operação e revisão das políticas de linha | Validar os perfis por HTTPS e registrar a decisão sobre a proteção contra senhas vazadas |
| 4. API e regras | Transações de baixa e estorno, cálculo de pedidos e parcelas no banco, validação da data anterior do estoque em edições individuais e em lote, entrega, notas e frete | Conciliar recebimentos antigos sem conta e conferir o fechamento de uma venda completa |
| 5. Testes e aceite | Regressões de API, sessão, interface, estoque, pedidos e financeiro incluídas nos comandos de teste | Confirmar a verificação da imagem no GitHub Actions e registrar o aceite do responsável |

## Conferência do ambiente de testes

- A revisão dos dados da aplicação permaneceu em 18. As nove tabelas verificadas mantiveram o mesmo conteúdo antes e depois das migrações. A conferência incluiu clientes, pedidos, itens, recebíveis, contas, saldos, entradas, alocações e notas.
- O banco manteve 3.307 clientes, 4.258 pedidos e 5.377 títulos, com itens em todos os pedidos e nenhum saldo de estoque negativo. A [consulta financeira](../supabase/conferir-recebimentos.sql) lista 110 títulos distintos para análise. Dois dos três ajustes da importação também aparecem entre os 109 títulos sem conta. Não faça lançamentos sem conferir os comprovantes.
- Os cinco gatilhos e os dois índices novos foram confirmados. As 36 tabelas continuam com RLS ativa. O diagnóstico deixou de indicar políticas sobrepostas e a função de baixa não concede execução ao papel anônimo.
- A organização usa o plano Free. O aviso de [proteção contra senhas vazadas](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) segue aberto. A ativação nativa exige plano compatível.
- O código das duas funções ativas foi comparado com os arquivos enviados. Em HTTPS, a consulta de saúde da função de negócio e a chamada administrativa sem credencial retornaram HTTP 401. O aceite com usuários reais continua pendente. A aplicação Express deve estar atualizada antes de liberar gravações.

Em uma amostra do banco de testes, as consultas da primeira página de 50 registros levaram 19,1 ms para clientes, 49,2 ms para pedidos e 48,0 ms para financeiro. A medição por EXPLAIN ANALYZE inclui a execução das funções de consulta no PostgreSQL. Rede, autenticação e renderização ficam fora desses tempos.

## Arquitetura e responsabilidades

A interface solicita dados por tela. O Express confere a sessão, valida campos e encaminha o token do operador. O PostgreSQL usa o vínculo ativo em `cimento_app.members`, as políticas de acesso por linha e a revisão em `cimento_app.workspace`. As 33 tabelas de `cimento_core` e as três de `cimento_app` têm RLS ativa.

- Um pedido agrupa itens, parcelas e origens de carga. A venda calcula o total dos itens e distribui centavos entre as parcelas. A baixa modifica o título, o saldo da conta e a situação do pedido.
- A entrada de estoque referencia um produto. Suas alocações indicam a unidade ou o pedido de carga direta. A entrega comum movimenta o saldo da unidade. A carga direta consome a alocação da nota.
- O [modelo relacional](etapa-2-modelo-relacional.md) detalha as chaves e os índices. O [diagnóstico](etapa-1-diagnostico.md) registra a divisão do monólito em módulos.

## Operação e limites

O Express recebe a sessão e valida a requisição. O PostgreSQL confere o usuário e a permissão, controla a revisão e confirma as mudanças relacionadas na mesma transação. O navegador ainda calcula prévias e reúne dados de operações compostas. A troca de documento e algumas consultas ampliadas ainda podem exigir coleções inteiras. Uma revisão compartilhada pode causar conflito mesmo entre telas diferentes.

- **Clientes.** Consulte pelo documento antes de cadastrar. Ao editar o contato mantendo o documento, confira o nome nos títulos e o endereço de entrega nos pedidos vinculados. Os valores pagos devem permanecer iguais.
- **Pedidos.** Confira o total e a soma das parcelas após salvar. A última parcela absorve a diferença de centavos. Para excluir, informe o motivo. Pedidos com pagamento têm restrições de edição.
- **Estoque.** Confira o saldo disponível e a data de fechamento. Uma transferência deve aparecer nas duas pontas. Confirme as quantidades do pedido, o documento do destinatário e o frete antes de concluir.
- **Financeiro.** Informe o valor, a data e uma conta ativa. Aguarde a confirmação. Baixas parciais do mesmo título usam a mesma conta. O estorno desfaz todo o pagamento acumulado. Para títulos marcados como **Conta a conciliar**, identifique a conta no comprovante e confira o extrato antes de qualquer ajuste autorizado. Atribuir uma conta por suposição ou lançar outra baixa pode distorcer o saldo.
- **Conflitos.** Após falha de conexão, reenvie a mesma operação com a chave original. Em caso de revisão desatualizada, recarregue e compare o rascunho com o registro atual antes de salvar. Registre o identificador da requisição, sem copiar documentos, cookies ou tokens.

## Atualização de um ambiente

1. Confirme o projeto, interrompa as gravações e guarde a versão anterior da aplicação e das funções. Gere uma cópia restaurável do banco em local privado e teste a restauração em ambiente isolado. Registre quantidades de clientes, pedidos e títulos, saldos por conta e estoque por produto.
2. Confira o [histórico de migração](../supabase/README.md). Se o banco ainda tem somente as 14 migrações anteriores, aplique as seis abaixo em ordem. Caso já existam com outras versões, confira o histórico antes de prosseguir. Em um banco vazio, siga todo o histórico de arquivos SQL. Pare se houver divergência no histórico ou erro de aplicação.
3. Valide os totais antes de reabrir a escrita. Revise títulos quitados sem conta e avisos de pagamentos limitados ao valor da parcela no relatório de importação. Preserve os comprovantes fora do Git.
4. Atualize as funções afetadas, incluindo `manage-users`, e configure `ALLOWED_ORIGIN` com a origem da interface. Se houver clientes que usam `cimento-api`, atualize também esse adaptador. Use Node.js 24, `npm ci` e `npm start`. Configure `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` do ambiente correto. Sem configuração, o desenvolvimento usa o projeto de testes. Use HTTPS e uma única instância enquanto sessões e limites de login estiverem em memória.
5. Verifique `GET /healthz`, autenticação e `GET /api/v1/health`. Execute o roteiro de aceite antes de liberar usuários. Em caso de divergência, mantenha as gravações suspensas e avalie o impacto. Voltar a imagem não desfaz SQL. Restaure o conjunto compatível em ambiente isolado e reconcilie eventuais gravações posteriores antes de uma reversão autorizada.

| Ordem | Migração | Efeito principal |
| --- | --- | --- |
| 1 | [20270101125320_financeiro.sql](../supabase/migrations/20270101125320_financeiro.sql) | Baixa e estorno transacionais |
| 2 | [20270101125332_pedidos.sql](../supabase/migrations/20270101125332_pedidos.sql) | Totais, parcelas, autoria e proteção de pedidos pagos |
| 3 | [20270101125337_estoque.sql](../supabase/migrations/20270101125337_estoque.sql) | Integridade de movimentações, distribuição, notas e fretes |
| 4 | [20270101125555_politicas_e_consultas.sql](../supabase/migrations/20270101125555_politicas_e_consultas.sql) | Políticas de acesso e índices |
| 5 | [20270101125601_contato_cliente.sql](../supabase/migrations/20270101125601_contato_cliente.sql) | Propagação privada de alterações de contato |
| 6 | [20270101125606_trava_movimentacoes.sql](../supabase/migrations/20270101125606_trava_movimentacoes.sql) | Verificação da data original das entradas alteradas |

## Verificação e aceite

Execute na raiz com as dependências de desenvolvimento instaladas.

```powershell
npm run check:format
npm run check:structure
npm run check:secrets
npm run test:unit
npm run test:postgres
```

Em 01/01/2027, após alinhar as 20 versões locais com o Supabase, os 138 testes passaram, sem falhas ou testes ignorados. Formatação e estrutura passaram, com 55 módulos e nenhum ciclo. A auditoria de segredos não encontrou ocorrências nos 168 arquivos analisados da árvore atual.

A verificação local usa HTTP em portas temporárias e PostgreSQL 17 descartável com 20 migrações. O Auth é simulado. O comando `npm test` executa as duas suítes em conjunto. O GitHub Actions também aprovou os 67 testes unitários e os 71 de integração no commit `fe5eeb9`. A verificação da imagem perdeu a conexão na inicialização. A correção de espera passou no ensaio local com interrupção simulada e ainda precisa rodar no GitHub. A conferência cobre a edição de uma entrada já travada, a emissão e a entrega concorrentes, o reenvio de baixas e o bloqueio de estorno sem conta. Não use o modo em memória como evidência de concorrência entre conexões.

### Evidências locais

| Item | Verificação automatizada |
| --- | --- |
| 1.4 e 5.1 | Duas conexões disputam a mesma revisão em emissão, entrega, alocação, baixa e atualização de perfis. Uma operação vence e a outra recebe conflito. |
| 2.1 a 2.3 | Testes de integridade, cobertura de índices, paridade, importação em base descartável e repetição idempotente. |
| 3.1 a 3.3 | Auditoria dos arquivos atuais, ACL, RLS, restrições a perfis, expiração da sessão e revogação de acesso. |
| 4.1 a 4.3 | Validação de payload, gravações atômicas, cálculo de parcelas, trava do estoque e histórico de exclusões. |
| 5.2 | Este manual, contrato da API e guias de dados, acesso e implantação. |

### Aceite no ambiente compartilhado

Use dados de teste identificados e perfis autorizados. O aceite abaixo deve ser registrado separadamente dos testes automatizados.

- [ ] Em duas sessões, salvar a mesma revisão. Confirmar uma gravação e um conflito, sem duplicação de parcelas ou saídas.
- [ ] Tentar editar perfis sem administração, acessar financeiro sem permissão e usar sessão expirada enquanto a aba consulta revisões.
- [ ] Emitir pedido parcelado, distribuir estoque e verificar que saldo insuficiente, transferência incompleta, documento divergente ou frete repetido não deixam alterações parciais.
- [ ] Simular perda de resposta na baixa. Reenviar e confirmar um único crédito. Completar a baixa, conferir o pedido e estornar na conta original.
- [ ] Alterar contato após baixa. Comparar valores e vínculos. Usar a [consulta administrativa](../supabase/conferir-recebimentos.sql) e revisar as exceções com o responsável financeiro.
- [ ] Registrar versão, ambiente, data, perfil testado, resultado, pendências e responsável pelo aceite.

Consulte o [contrato da API](etapa-4-1-api-padronizada.md), o [ciclo de sessão](etapa-3-3-auth-rbac.md) e a [matriz de acesso](etapa-3-2-rls.md).
