# Etapa 3.2 — Políticas de acesso no PostgreSQL

Implementação de 14/12/2026, na branch `dev`, sobre a base `3db7e97`.

## Diagnóstico e escopo

O PDF de escopo prevê RLS no banco e preservação dos fluxos existentes. As skills `eap-orchestrator`, `database-security-rls` e `qa-regression-docs` orientam esta entrega. Não foi encontrado `AGENTS.md` no repositório ou nos diretórios ancestrais consultados.

A base local já tinha RLS habilitada nas 50 tabelas dos schemas `cimento_app` (17), `cimento_core` (32) e `cimento_migration` (1), com privilégios diretos dos clientes revogados. Faltavam políticas por operação. As quatro RPCs operacionais executavam como `postgres`, ignorando RLS e dependendo exclusivamente das verificações internas.

A auditoria remota, somente de leitura, encontrou 18 tabelas com RLS habilitada sem políticas e dez migrations aplicadas, até `20261202003131`. As migrations do modelo relacional e sua correção continuam aguardando implantação. O aviso de [RLS sem políticas](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) descreve essa situação; a ausência de políticas em tabelas privadas já negava o acesso direto dos clientes.

## Modelo implementado

A migration `supabase/migrations/20261215004930_aplicar_rls_granular.sql`, gerada pelo CLI Supabase, adiciona políticas distintas de `SELECT`, `INSERT`, `UPDATE` e `DELETE` às 50 tabelas. O timestamp do nome está em UTC.

O papel interno `cimento_api` é `NOLOGIN`, `NOINHERIT` e `NOBYPASSRLS`, sem privilégios de administração. Ele passa a ser proprietário apenas das implementações privadas de `cimento_load`, `cimento_save`, `cimento_save_profiles` e `cimento_is_administrator`. As tabelas continuam pertencendo ao administrador técnico. As RPCs mantêm os contratos públicos, o controle de revisão, locks, atomicidade e verificações por chave do estado; suas consultas agora passam também pelas políticas RLS.

O papel recebe CRUD apenas nas coleções operacionais de `cimento_app`, `SELECT/UPDATE` em `members` e `workspace`, e execução dos helpers necessários. Os clientes continuam chamando as RPCs existentes. Os privilégios diretos de tabela permanecem revogados, inclusive para usuários administradores da aplicação, preservando as validações transacionais.

`cimento_app.rls_allowed(action, group)` faz o lookup privado da autorização: consulta exclusivamente o `auth.uid()` atual, verifica vínculo ativo e usa os valores persistidos de administrador/permissões. Não utiliza metadados editáveis do JWT ou identidade informada pelo cliente. É `STABLE`, tem `search_path=''` e retorna somente um booleano. Seu proprietário técnico permite consultar `members` sem recursão nas políticas dessa mesma tabela.

O proxy privado `cimento_app.rls_uid()` retorna somente o UUID da identidade atual, com `SECURITY DEFINER`, `STABLE` e `search_path=''`. Ele permite que `require_member` e as policies de perfis obtenham a identidade sem conceder ao papel interno acesso ao schema `auth`. A consulta remota confirmou que `postgres` não tem grant option em `auth`/`auth.uid()` nesse projeto; a implementação dispensa esse repasse.

Essa separação segue o [modelo de RLS e funções privilegiadas do Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security). O cadastro de novos membros continua restrito à rotina de servidor `service_role`, após a validação da Edge Function.

## Matriz preservada do legado

Um membro admitido tem vínculo ativo e é administrador ou possui pelo menos uma permissão com valor JSON booleano `true`. O nome textual do perfil, isoladamente, não concede privilégios.

| Área                                                                                        | Leitura                                       | Escrita pelas RPCs                                                                       |
| ------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Clientes e exclusões de clientes                                                            | Membro admitido                               | `clientes` ou `pedidos`                                                                  |
| Produtos/estoque, pedidos, entradas, movimentos, notas, recebíveis e exclusões relacionadas | Membro admitido                               | Uma das permissões: `pedidos`, `estoque`, `notas`, `logistica`, `financeiro`, `produtos` |
| Fretes e tipos de frete                                                                     | Membro admitido                               | `fretes`                                                                                 |
| Contas financeiras, vendedores, motoristas, cidades/carteiras e condições de pagamento      | Membro admitido                               | `configuracoes`                                                                          |
| Demais campos de `workspace.extra`                                                          | Membro admitido                               | Validação por chave na RPC, sob lock; padrão `configuracoes`                             |
| Perfis                                                                                      | Próprio perfil; administrador lista os ativos | Administrador por RPC com revisão                                                        |
| Snapshot bruto e log de migração                                                            | Administração técnica                         | Administração técnica                                                                    |

Administradores ativos passam pelos grupos de escrita. A leitura operacional global é necessária ao funcionamento cruzado das telas atuais. Não foi criado filtro por vendedor/cidade nos dados legados.

Na policy interna de `members`, o administrador também pode localizar um alvo inativo explicitamente informado à RPC, como já era possível. A resposta de `cimento_load` continua listando somente os ativos. Usuários comuns não podem alterar o próprio perfil ou se promover.

`workspace` só permite `SELECT/UPDATE` ao executor admitido: esse registro contém a revisão comum de todas as coleções. A autorização das chaves JSON continua na RPC. Os clientes não recebem acesso direto para contornar essa checagem.

## Preparação do modelo relacional

As tabelas operacionais normalizadas recebem políticas compatíveis com seus grupos de origem. `chaves_excluidas` verifica também a categoria da linha: `customer` usa clientes; `seller_city` e `payment_rule` usam configurações; as demais categorias usam o grupo operacional. `UPDATE` verifica tanto a linha anterior quanto a nova categoria.

As cinco tabelas do aditivo comercial (`regioes_preco`, `vendedor_regioes`, `concorrentes`, `visitas_comerciais`, `pesquisas_preco`) recebem políticas administrativas conservadoras. As permissões funcionais e vínculos territoriais dessas telas serão definidos nas etapas do aditivo. Não se infere identidade de vendedor por nome.

`migracoes_relacionais_log` e os lotes brutos de `cimento_migration` têm políticas explícitas de negação para os papéis da aplicação. Os schemas, tabelas, sequências e funções do core/migração continuam sem grants aos clientes; o papel executor das RPCs também não ganha CRUD no core. A integração pela API continua prevista na etapa 4.

## Privilégios e evolução

- A migration rejeita a reutilização de `cimento_api` com atributos privilegiados, vínculos de papéis inesperados ou propriedade de tabelas/views/sequências. Apenas o administrador técnico `postgres` recebe esse papel para implantação.
- Os helpers têm `EXECUTE` revogado de `PUBLIC` e os grants necessários são explícitos.
- Funções futuras nos schemas privados, criadas pelo executor técnico da migration ou por `cimento_api`, passam a exigir `GRANT EXECUTE` explícito. A revogação do padrão `PUBLIC` é global para esses criadores: uma revogação apenas por schema não remove o default global de funções no [PostgreSQL 17](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html). Os grants explícitos por schema que já existem em `public`/`storage` no Supabase continuam sujeitos à sua própria revisão.
- Os defaults de tabelas/sequências nos três schemas privados também permanecem fechados aos clientes. Novas migrations devem habilitar RLS e revisar os grants antes de expor qualquer objeto.

## Validação

A suíte completa passou com **92/92 testes**, incluindo 17 casos novos de RLS (16 subtestes e seu teste pai). A suíte executa SQL real em PostgreSQL 17 isolado, com dados fictícios e todas as migrations, diferenciando bloqueio por ACL de bloqueio efetivo pelas policies. Grants temporários usados para testar as policies ficam dentro de transações revertidas.

Os cenários cobrem anônimo, identidade ausente, membro sem vínculo/inativo/sem permissões, leitura global e perfis próprios, escrita por grupo, negação de mutações diretas, autoelevação, troca de categoria em `UPDATE WITH CHECK`, tabelas administrativas, defaults de funções futuras e rejeição de papéis contaminados. Também reproduzem a ausência de acesso do executor ao Auth hospedado e verificam o proprietário das quatro RPCs.

`npm run check:secrets` não encontrou ocorrências no código atual; `npm run check:structure` confirmou 57 módulos, 55 conectados, 323 importações e zero ciclos. `git diff --check` passou. As migrations anteriores e seus testes de negócio/concorrência permaneceram intactos.

## Implantação e continuidade

Esta entrega prepara a migration versionada e seus testes; não aplica DDL, migra dados ou altera permissões no projeto remoto. A implantação precisa incluir as migrations anteriores pendentes, a conferência do modelo relacional e os testes com os papéis reais do Supabase. A criação do papel interno requer o executor técnico com `CREATEROLE` e permissão de transferência das quatro funções. Após aplicar, conferir os proprietários, grants, policies e advisors novamente.

Continuam registrados para a revisão 3.3 dois limites anteriores da matriz SQL: a tela financeira modifica `financialAccounts.balance`, mas a chave exige `configuracoes`; a tela de estoque modifica `stockLockDate`, também protegido por `configuracoes`. A política desta etapa preserva a autorização atual. Qualquer ajuste deve ter teste funcional específico e decisão explícita sobre a ampliação de acesso.

A proteção contra senhas vazadas desabilitada no Auth continua registrada para a etapa 3.3 ([referência](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)). A próxima etapa é **3.3 — revisão de autenticação e perfis**.
