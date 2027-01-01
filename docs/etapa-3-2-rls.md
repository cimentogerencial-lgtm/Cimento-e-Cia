# Etapa 3.2 — Políticas de acesso no PostgreSQL

## Modelo implementado

A migration `supabase/migrations/20261222004722_acesso_relacional.sql` define as políticas de acesso. A tabela de origens de carga segue as políticas operacionais desde a migration `20261222221607_normalizar_origens_e_pagamentos.sql`. As 33 tabelas de `cimento_core` e as três de `cimento_app` têm RLS habilitada. Os papéis `anon` e `authenticated` não recebem privilégios diretos nas tabelas.

O papel interno `cimento_api` é `NOLOGIN`, `NOINHERIT` e `NOBYPASSRLS`. As funções privadas aplicam as permissões e controlam a revisão das gravações.

`cimento_app.rls_allowed(action, group)` faz o lookup privado da autorização: consulta exclusivamente o `auth.uid()` atual, verifica vínculo ativo e usa os valores persistidos de administrador/permissões. Não utiliza metadados editáveis do JWT ou identidade informada pelo cliente. É `STABLE`, tem `search_path=''` e retorna somente um booleano. Seu proprietário técnico permite consultar `members` sem recursão nas políticas dessa mesma tabela.

O proxy privado `cimento_app.rls_uid()` retorna somente o UUID da identidade atual, com `SECURITY DEFINER`, `STABLE` e `search_path=''`. Ele permite que `require_member` e as policies de perfis obtenham a identidade sem conceder ao papel interno acesso ao schema `auth`. A consulta remota confirmou que `postgres` não tem grant option em `auth`/`auth.uid()` nesse projeto; a implementação dispensa esse repasse.

Essa separação segue o [modelo de RLS e funções privilegiadas do Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security). O cadastro de novos membros continua restrito à rotina de servidor `service_role`, após a validação da Edge Function.

## Permissões de leitura e escrita

Um membro admitido tem vínculo ativo e é administrador ou possui pelo menos uma permissão com valor JSON booleano `true`. O nome textual do perfil, isoladamente, não concede privilégios.

A migration [20261226115759](../supabase/migrations/20261226115759_restringir_leituras_por_modulo.sql) define a matriz de leitura em `cimento_app.pode_consultar`. A autorização é por domínio. Um vendedor com acesso a pedidos pode consultar clientes e estoque para montar uma venda. Um perfil exclusivo do painel recebe o resumo do dia e não tem acesso às contas financeiras. O sistema ainda não segmenta linhas por vendedor ou cidade.

As RPCs checam cada chave e relatório solicitado. A leitura de compatibilidade filtra os domínios da resposta. O Express também valida a permissão da tela em `backend/api/queries.mjs`. Ao acrescentar uma dependência, revise as duas camadas e teste os perfis permitidos e negados.

| Área | Permissões de escrita pelas RPCs |
| --- | --- |
| Clientes e exclusões de clientes | `clientes` ou `pedidos` |
| Produtos, estoque, pedidos, entradas, movimentos, notas e recebíveis | Uma entre `pedidos`, `estoque`, `notas`, `logistica`, `financeiro` e `produtos` |
| Fretes e tipos de frete | `fretes` |
| Vendedores, motoristas, cidades, carteiras e condições de pagamento | `configuracoes` |
| Contas financeiras | `financeiro` ou `configuracoes` |
| Perfis | Administrador com revisão |
| Perfis importados e log de migração | Administração técnica |

Os administradores ativos têm acesso aos grupos de escrita. Os grupos operacionais ainda abrangem múltiplas áreas para permitir gravações transacionais cruzadas.

Na policy interna de `members`, o administrador também pode localizar um alvo inativo explicitamente informado à RPC, como já era possível. A resposta de `cimento_load` continua listando somente os ativos. Usuários comuns não podem alterar o próprio perfil ou se promover.

`workspace` só permite `SELECT/UPDATE` ao executor admitido: esse registro contém a revisão comum dos dados operacionais. A autorização das chaves JSON continua na RPC. Os clientes não recebem acesso direto para contornar essa checagem.

## Restrições por operação

A tabela anterior descreve os grupos de acesso. As funções e os gatilhos aplicam restrições adicionais, mesmo quando a política de linha permite a escrita.

- Emitir, editar ou excluir uma venda exige permissão de pedidos ou administração. A exclusão exige motivo e usa a identidade autenticada.
- Receber e estornar exigem financeiro ou administração. A mudança do valor pago ocorre na transação da baixa.
- A edição de contato com o mesmo documento dispara uma rotina privada limitada ao cliente vinculado. O operador não recebe permissão geral para alterar pedidos ou títulos.
- A migração 20270101125555 separa as políticas sobrepostas. O teste de RLS verifica a sobreposição por tabela, comando e papel. Em 01/01/2027, a auditoria do projeto de testes confirmou a remoção das 12 sobreposições.

## Preparação do modelo relacional

As tabelas operacionais normalizadas recebem políticas compatíveis com seus grupos de origem. `chaves_excluidas` verifica também a categoria da linha: `customer` usa clientes; `seller_city` e `payment_rule` usam configurações; as demais categorias usam o grupo operacional. `UPDATE` verifica tanto a linha anterior quanto a nova categoria.

As políticas comerciais são complementadas pela migration `20261222005155_validar_operacoes_e_visitas.sql`. O log de migração e os perfis de origem ficam reservados à administração técnica.

## Privilégios e evolução

- A migration rejeita a reutilização de `cimento_api` com atributos privilegiados, vínculos de papéis inesperados ou propriedade de tabelas/views/sequências. Apenas o administrador técnico `postgres` recebe esse papel para implantação.
- Os helpers têm `EXECUTE` revogado de `PUBLIC` e os grants necessários são explícitos.
- Funções futuras nos schemas privados, criadas pelo executor técnico da migration ou por `cimento_api`, passam a exigir `GRANT EXECUTE` explícito. A revogação do padrão `PUBLIC` é global para esses criadores: uma revogação apenas por schema não remove o default global de funções no [PostgreSQL 17](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html). Os grants explícitos por schema que já existem em `public`/`storage` no Supabase continuam sujeitos à sua própria revisão.
- Os defaults de tabelas/sequências nos dois schemas privados também permanecem fechados aos clientes. Novas migrations devem habilitar RLS e revisar os grants antes de expor qualquer objeto.

## Validação e implantação

`tests/rls.test.cjs` verifica privilégios, políticas de leitura e gravação, perfis e revisão em PostgreSQL isolado. Os testes simulam concessões indevidas dentro de transações revertidas. Consulte o [procedimento de implantação](../supabase/README.md).
