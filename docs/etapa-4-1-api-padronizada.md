# API do Cimento & Cia

O Express serve a interface e a API na mesma origem. Os caminhos da tabela são relativos a `/api/v1`. O processo também oferece `GET /healthz` para monitoramento sem acesso ao banco.

| Método e rota | Uso |
| --- | --- |
| `POST /auth/login` | Recebe e-mail e senha e cria uma sessão |
| `GET /auth/session` | Recupera a identificação da sessão ou devolve `null` |
| `POST /auth/logout` | Encerra a sessão atual |
| `GET /health` | Verifica a integração autenticada com o PostgreSQL |
| `GET /modulo` | Recupera perfil, permissões e revisão sem carregar as coleções |
| `POST /<tela>/consulta` | Consulta os dados permitidos da tela |
| `POST /pedidos/ultimo-preco` | Localiza o último preço por documento e produto |
| `POST /<dominio>/salvar` | Insere ou atualiza registros de clientes, pedidos, estoque ou financeiro |
| `POST /logistica/atualizar` | Registra baixa, estorno, motorista ou previsão de entrega de um pedido |
| `POST /dashboard/mover` | Move um cartão inteiro ou muda sua data, respeitando as travas |
| `POST /financeiro/receber` | Registra a baixa parcial ou total em conta ativa |
| `POST /financeiro/estornar` | Estorna o total recebido na conta original |
| `POST /workspace/mutations` | Grava alterações relacionadas na mesma transação |
| `PUT /profiles` | Atualiza perfis com revisão |
| `POST /usuarios` | Solicita cadastro administrativo à função `manage-users` |
| `GET /relatorios/pedidos` e `GET /relatorios/media-ponderada-vendas` | Consulta relatórios de venda |
| `GET /estoque/saldos` e `GET /financeiro/recebiveis-resumo` | Consulta saldos e recebíveis |

## Consulta por tela

O cliente envia JSON com os campos opcionais `mode`, `offset`, `day`, `filters`, `search` e `knownRevision`. A rota define a tela. O servidor escolhe as chaves de dados e o tamanho dos lotes em `backend/api/queries.mjs`. As RPCs verificam as chaves autorizadas e o Express confirma a permissão da tela.

Clientes, pedidos e financeiro usam páginas de 50 registros nas listagens padrão. Uma consulta de pedidos pode reaproveitar o catálogo da mesma revisão. A busca ampliada de clientes e algumas edições precisam de coleções completas. O servidor consulta esses dados em lotes de até 500 e interrompe a leitura com HTTP 409 se a revisão mudar entre lotes.

## Entregas

A consulta `POST /api/v1/logistica/consulta` usa o período inclusivo entre `filters.inicio` e `filters.fim`. Sem datas, o servidor usa o dia em São Paulo. O filtro `filters.status` aceita uma string vazia, `Entregue` ou `Nao entregue`. A última opção engloba todos os pedidos ainda sem entrega. A primeira página usa `offset: 0` e as demais avançam em múltiplos de 50.

Uma chamada a `cimento_listar_entregas` devolve revisão, perfil, motoristas e até 50 pedidos. O objeto `logisticsPage` informa o intervalo, o status, a posição, a quantidade total e se há outra página. Os itens contêm apenas produto e quantidade. A permissão de logística isolada não concede leitura geral de vendas, preços, pagamentos, entradas ou movimentações.

Para dar baixa, envie `POST /api/v1/logistica/atualizar` com uma sessão autorizada e `Idempotency-Key`.

```json
{ "expectedRevision": 18, "id": "PV-01", "field": "deliveryStatus", "value": "Entregue" }
```

| Campo | Valor aceito |
| --- | --- |
| `deliveryStatus` | `Entregue` para baixar ou `Pedido` para estornar |
| `driver` | Nome de motorista ativo ou texto vazio para remover |
| `deliveryForecast` | Data ISO válida ou texto vazio para remover |

O servidor aceita um campo por comando. A RPC `cimento_atualizar_entrega` trava a revisão e confere o perfil, a repetição da chave, o pedido e a transição. A data de estoque usa a previsão ou, na ausência dela, a data do pedido. O fechamento protege tanto a data original quanto a nova previsão de uma entrega baixada. Uma carga direta não admite baixa física nessa rota.

A transação atualiza a situação, recalcula os saldos do razão e grava os movimentos de cada item na unidade do pedido ou do item. Saldo insuficiente desfaz a transação. O retorno informa `revision` e `idempotentReplay`. Uma resposta perdida permite repetir o comando idêntico com a mesma chave. Em conflito, consulte a página novamente antes de tomar outra decisão. A troca de motorista ou de previsão não cria movimentos.

Aplique a migração de entregas antes de publicar a nova interface e o Express. A versão anterior da tela usa gravação genérica e deixa de funcionar para quem tem apenas a permissão de logística.

## Movimentação do painel

Envie `POST /api/v1/dashboard/mover` com a sessão ativa, permissão de painel e `Idempotency-Key`. O exemplo representa um pedido movido para a primeira posição do dia.

```json
{
  "expectedRevision": 18,
  "moves": [{ "kind": "order", "id": "PV-01", "day": "2027-01-04", "slot": 0 }]
}
```

Para uma nota, use `kind: "entry"` e envie todas as entradas do mesmo cartão, até 500, com a mesma data e posição. A troca de dia exige `slot: null`. A posição vai de 0 a 23. A RPC verifica origem e destino, considera a trava manual e bloqueia a data após dois dias úteis pelo calendário do painel. Uma mudança de posição em um cartão já ocupado troca as posições persistidas na mesma transação. A resposta traz `revision` e `idempotentReplay`. A interface consulta o painel de novo antes de indicar sucesso. Pedidos e entradas não aceitam uma alteração direta desses campos pelas rotas genéricas.

## Salvamento

As rotas de registros recebem `expectedRevision` e `records` com 1 a 500 itens. Essas rotas aceitam somente `expectedRevision` e `records` no corpo. O cabeçalho `Idempotency-Key` é obrigatório nelas e também nas gravações compostas com cookie, inclusive `PATCH /workspace`. A API aceita chamadas antigas com token em operações compostas sem essa chave. Uma venda que afeta estoque e financeiro usa `workspace/mutations` com `expectedRevision`, `changes` e a chave de idempotência. As alterações relacionadas são enviadas juntas a `cimento_api_save`. Algumas exclusões e cadastros auxiliares ainda usam coleções.

Datas informadas para pedidos, previsão de entrega, entradas, vencimentos e pagamentos precisam existir no calendário. A API recusa mudanças vazias, nomes de campo reservados ou com caracteres de controle e objetos com mais de 32 níveis.

A revisão é compartilhada. Em falha de transporte, repita a mesma operação com a mesma chave. Em HTTP 409, atualize os dados antes de conciliar o rascunho. Use outra chave se a operação mudar.

## Recebimentos

As duas rotas exigem permissão de financeiro ou administração, sessão válida e o cabeçalho `Idempotency-Key`. A baixa recebe o seguinte corpo.

```json
{
  "expectedRevision": 42,
  "id": "titulo-1",
  "amount": 19.90,
  "paymentDate": "2026-12-30",
  "accountId": "conta-1"
}
```

O estorno recebe apenas `expectedRevision` e `id`. A quantia da baixa deve ser positiva, com até duas casas decimais e dentro do saldo do título. Baixas parciais sucessivas usam a mesma conta. A função `cimento_movimentar_recebivel` bloqueia a revisão, o título e a conta e confirma saldo, pagamento e situação do pedido em uma única transação. Se outro operador já avançou a revisão depois de uma operação repetida, consulte novamente a tela antes de atualizar os saldos exibidos.

## Autenticação e diagnóstico

Consulte o [ciclo de sessão](etapa-3-3-auth-rbac.md). O adaptador `supabase/functions/cimento-api` usa o mesmo roteador com tokens Bearer. As rotas de sessão pertencem ao servidor Node. A leitura geral em `GET /workspace` e o uso de parâmetros em `GET /modulo` ficam reservados a clientes antigos com token e respeitam as permissões do banco.

O roteador de negócio retorna `ok`, `data` ou `error` e `meta.requestId`. Para rastrear uma falha, use o identificador da requisição. Evite registrar corpos, cookies, tokens e documentos pessoais. HTTP 400 indica parâmetros inválidos, 401 exige autenticação, 403 indica falta de permissão, 413 sinaliza excesso de tamanho e 429 pede aguardar antes de repetir.
