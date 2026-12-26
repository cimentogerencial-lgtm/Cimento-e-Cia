# Etapa 1 — diagnóstico, refatoração e concorrência

> Registro histórico. Consulte o [fluxo atual do Express](etapa-4-1-api-padronizada.md) para implantação e manutenção.

## Complemento da auditoria de 08/12/2026

Consultas CNPJ são invalidadas imediatamente ao selecionar outro cliente, editar a busca/documento, reiniciar o formulário ou abrir uma edição. O cancelamento usa o token sequencial e `AbortController`, liberando o botão sem permitir que uma resposta atrasada altere o cadastro ou o pedido. Os testes de interface cobrem esses casos com respostas fora de ordem, inclusive quando o transporte ignora o aborto. As medições e os resultados de 01/12 abaixo registram a entrega original; a validação atual está no [mapa de etapas](../.agents/skills/eap-orchestrator/references/escopo-base-eap.md).

Atualizado em 01/12/2026. Esta continuação altera o código local e acrescenta testes isolados. Não publica o frontend, não altera contas reais e não aplica novas mudanças ao Supabase remoto. A migração de revisão de acessos da entrega anterior permanece no histórico.

## Diagnóstico estrutural

O aplicativo continua estático, com módulos ES, HTML e CSS por área. As novas dependências npm são exclusivas de desenvolvimento e testes; não são necessárias para abrir o sistema pelo servidor local.

O inventário em [estrutura-modulos.json](estrutura-modulos.json) registra todos os módulos, importações, tamanhos e referências ao estado. O comando `npm run check:structure` valida os imports/exports e falha se encontrar dependências circulares.

| Indicador                               | Antes desta continuação  | Depois |
| --------------------------------------- | ------------------------ | ------ |
| Arquivos JavaScript                     | 30                       | 57     |
| Módulos conectados estaticamente ao app | 28                       | 55     |
| Grupo com dependências circulares       | 1, envolvendo 21 módulos | 0      |
| Importações estáticas                   | 212                      | 321    |

`startup.js` e `supabase-config.js` são entradas separadas. O inventário não resolve URLs montadas dinamicamente nem propriedades acessadas por índices variáveis.

### Fluxos e direção das dependências

`app.js` monta as telas, configura a sincronização e registra eventos. `shared/screens.js` reúne os renderizadores e conecta as interações entre listagem, distribuição e formulário. `shared/navigation.js` controla a navegação sem importar telas. `shared/store.js` contém o estado e os padrões, sem dependências; `shared/session.js` contém a identidade em uso, separada da tela de login.

As telas chamam serviços de negócio. Os serviços usam estado, formatação e outros serviços, sem importar as telas ou consultar o DOM. Isso é verificado por `tests/arquitetura.test.cjs`. A normalização inicial fica em `shared/state.js`; `shared/sync.js` recebe os callbacks de normalização e renderização na composição do aplicativo.

| Área                   | Serviços e responsabilidades extraídas                                                                                                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clientes               | `clientes/consulta.js`: busca, endereço e cidade; `clientes/cadastro.js`: normalização, consulta de CNPJ e atualização de cadastro.                                                                                                                                                                |
| Configurações          | `configuracoes/regras.js`: vendedores, motoristas e pagamentos; `configuracoes/opcoes.js`: opções de vendedor.                                                                                                                                                                                     |
| Pedidos                | `pedidos/regras.js`: itens, cidade, datas e numeração; `emissao.js`: registro do pedido, parcelas e vínculos; `edicao.js`: edição e ajuste de estoque; `carga-direta.js`: interface de carga direta; `workflow.js`: contrato de interação entre telas.                                             |
| Estoque                | `estoque/regras.js`: produtos, locais e validação de saldo; `quantidades.js`: quantidades e alocações; `alocacoes.js`: distribuição e estado da nota; `razao.js`: histórico detalhado; `saldos.js`: agregação dos saldos; `guards.js` e `view-state.js`: aviso de bloqueio e seleção da interface. |
| Financeiro             | `financeiro/regras.js`: parcelas, saldo a receber, recebimento e restrições de edição.                                                                                                                                                                                                             |
| Logística              | `logistica/regras.js`: entrega, estorno, bloqueio por data e validação de estoque.                                                                                                                                                                                                                 |
| Notas, painel e fretes | `notas/regras.js`, `dashboard/cargas.js` e `fretes/regras.js`: metadados, agrupamento de cargas e tarifas. A carga inicial legada de tarifas fica em `fretes/migracoes.js`.                                                                                                                        |
| Relatórios             | `relatorios/consultas.js`: projeção por produto, filtros e média ponderada; `exportacao.js`: exportação; `relatorios.js`: interação e apresentação.                                                                                                                                                |

A emissão comum cria o pedido e os recebíveis sem baixar estoque; a entrega faz a baixa e o estorno a devolve. Carga direta usa alocações da nota e não baixa novamente o estoque comum ao marcar entrega. O financeiro limita o recebimento ao saldo da parcela e impede edição de pedido com baixa registrada.

A persistência continua seguindo: estado em memória → captura de alterações → lista ou patch por posição → RPC autenticada → autorização, trava e revisão no banco → transação. Leituras posteriores atualizam apenas as coleções indicadas pela revisão. Os quinze conjuntos operacionais, membros e campos auxiliares mantêm o mesmo formato e esquema de dados.

## Modularização e higienização

Além de separar os serviços acima, as importações dos consumidores foram redirecionadas aos serviços, os imports sem uso foram removidos e as dependências foram consolidadas. Os módulos de navegação, identidade, estado e sincronização não dependem mais das telas que os utilizam.

Foram unificadas duas validações de estoque do formulário em `hasStockForOrderItems`. A regra soma itens do mesmo produto antes de validar, incluindo o crédito do pedido entregue em edição. Isso corrige o caso em que duas linhas de seis unidades passavam individualmente contra saldo de dez. Uma edição recusada por falta de saldo não gera mais movimentos artificiais de estorno e reaplicação.

A projeção de pedidos por produto usada nos relatórios foi centralizada. A apuração do estoque também ganhou uma implementação única em lote. Os reparos inativos e usuários fixos removidos na revisão anterior continuam removidos. Scripts e migrações históricos foram mantidos para reconstrução e auditoria.

## Desempenho

O gargalo medido era o cálculo repetido do razão completo para cada produto e local, com ordenação do histórico mesmo quando a tela precisava somente do saldo. A listagem ainda repetia o cálculo ao filtrar e ao desenhar cada linha.

Agora a tela calcula os saldos em lote, indexando produtos por ID e nome normalizado e percorrendo entradas e itens dos pedidos entregues. O razão detalhado continua disponível para o produto selecionado. Testes comparam todos os saldos novos com o razão por produto/local e cobrem correspondência simultânea por ID e nome, distribuição, locais e nomes equivalentes.

A medição registrada em [desempenho-local.json](desempenho-local.json) usou dados fictícios: 12 produtos, 1.160 entradas e 3.047 pedidos com dois itens cada. Na máquina registrada no arquivo, a mediana de sete execuções foi:

| Cálculo de todos os saldos       | Mediana     |
| -------------------------------- | ----------- |
| Razão separado por produto/local | 1.386,92 ms |
| Agregação indexada em lote       | 48,67 ms    |

O ganho foi de aproximadamente **28,5 vezes nesse cálculo**. A medição não inclui rede, DOM ou renderização e não representa o tempo total de uma tela em produção. Pode ser repetida com `npm run benchmark`.

## Concorrência e testes

A suíte mantém os treze testes anteriores de sincronização, token, rascunhos e patches. Foram acrescentados testes de arquitetura, negócios, equivalência dos saldos e interface, além de testes com conexões PostgreSQL simultâneas.

Resultado final: **24 testes de regressão aprovados e 9 cenários aprovados na suíte PostgreSQL**. O Node contabiliza 34 testes ao incluir o teste que agrupa a suíte do banco. A checagem estrutural e `git diff --check` também passaram.

O teste de PostgreSQL inicia um cluster temporário 17.12 em endereço local, importa um snapshot fictício e aplica **todas as migrações reais do repositório**. Dois membros fictícios usam conexões e transações distintas com o papel `authenticated`. O contrato mínimo do Auth é simulado localmente; não há chamadas a contas Supabase reais. O cluster é encerrado e o diretório temporário é removido ao terminar.

Cenários concorrentes cobertos:

- Duas emissões que escolhem o mesmo número: somente um pedido e suas parcelas são confirmados.
- Duas entregas disputando estoque: somente uma revisão é confirmada, sem saldo negativo nem gravação parcial.
- Duas baixas da mesma parcela: o valor recebido e o saldo da conta não são duplicados.
- Duas distribuições da mesma nota: as alocações confirmadas não excedem sua quantidade.
- Dois administradores alterando acessos: a revisão antiga é rejeitada.
- Leitura durante uma gravação: o teste observa a espera pela trava e confere que revisão e dados pertencem à mesma transação.
- Falha em uma coleção: as outras alterações da transação e a revisão são revertidas.
- Identidade sem vínculo: consulta e gravação são rejeitadas.

Os testes de negócio cobrem emissão com vários itens, arredondamento de parcelas, entrega repetida, estorno repetido, falta de saldo, trava por data, edição de pedido entregue, bloqueio após pagamento, distribuição parcial e relatórios. O teste de interface em JSDOM carrega o HTML real, autentica com rede simulada, navega por todas as áreas e emite pedidos comum e de carga direta. Ele não é um teste visual de navegador.

### Como repetir

Requer Node.js 24 e as dependências de desenvolvimento:

```powershell
npm ci
npm test
npm run check:structure
```

Para executar separadamente: `npm run test:unit` e `npm run test:postgres`. O segundo usa exclusivamente o banco temporário criado pelo teste; não aceita URL de banco remoto. Os testes SQL anteriores de `supabase/tests/concorrencia.sql` também são executados nesse cluster.

## Limites preservados

A carga inicial continua transferindo todo o estado operacional. Paginação e consultas SQL por tela exigem evolução do contrato de persistência e não foram misturadas a esta refatoração. Também permanece a revisão global: uma sessão desatualizada recebe conflito mesmo que tenha editado outra área; não há mescla automática por entidade.

Rascunhos incompatíveis e cópias anteriores permanecem preservados no navegador, sem uma tela de comparação e recuperação. Os avisos de configuração do Auth registrados na revisão anterior não foram alterados. A suíte cobre os cenários descritos, mas não comprova ausência de todos os defeitos nem substitui a aceitação operacional pela equipe.
