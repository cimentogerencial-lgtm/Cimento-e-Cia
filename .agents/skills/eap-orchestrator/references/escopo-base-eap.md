# Escopo Base — Reestruturação Arquitetural & Backend Seguro (Cimento & Cia)

> **Contexto Git (Atualizado em 15/12/2026):** Branch `main` (`67218c3`, e `origin/main` `46a71e6` apenas com ajuste de chunks do Firestore) contém o legado monolítico (`app.js` 10.539 linhas, `index.html` 1.522 linhas, `styles.css` 1.897 linhas, `firebase-config.js` 13 linhas + lotes estáticos de clientes totalizando 137.631 linhas) e define o comportamento de negócio vigente. Branch `dev` concluiu as **Etapas 1 (`1.1` a `1.4`), 2 (`2.1` a `2.3`) e 3 (`3.1` a `3.3`)** no código local, com schema relacional normalizado (`cimento_core`), 100% de cobertura de índices em FKs, consultas SQL parametrizadas, motor idempotente de migração legada, saneamento de segredos, RLS granular nas 50 tabelas e revisão completa de autenticação, sessão e RBAC. A suíte atual passa com `105/105` testes em `npm test`, `0` ciclos em `npm run check:structure` e `0` achados em `npm run check:secrets`. A implantação remota das 6 migrations posteriores a `20261202003131` e os ajustes do painel Auth hospedado permanecem pendentes para a janela de deploy. A próxima etapa de implementação é a **`4.1`**.

## 1. Grafo de Dependências (Mermaid)

```mermaid
flowchart TD
    classDef done fill:#1e4620,stroke:#4caf50,color:#ffffff;
    classDef pending fill:#1e293b,stroke:#64748b,color:#e2e8f0;

    1.1["1.1 Diagnóstico Estrutural (main vs dev)"]:::done --> 1.2["1.2 Modularização do Monólito (>16k linhas)"]:::done
    1.2 --> 1.3["1.3 Higienização de Código Duplicado & Obsoleto"]:::done
    1.3 --> 1.4["1.4 Resolução de Concorrência no Cliente/Operação"]:::done
    1.4 --> 2.1["2.1 Modelagem Relacional (PK, FK, Integridade)"]:::done
    2.1 --> 2.2["2.2 Indexação Estratégica & Padronização de Queries"]:::done
    2.2 --> 2.3["2.3 Plano & Scripts de Migração de Dados Legados"]:::done
    2.1 --> 3.1["3.1 Saneamento Frontend & Variáveis de Ambiente (.env)"]:::done
    3.1 --> 3.2["3.2 Políticas de Acesso Granular (RLS) no Banco"]:::done
    3.2 --> 3.3["3.3 Revisão de Autenticação e Perfis de Acesso"]:::done
    2.2 --> 4.1["4.1 Camada de API Segura & Transporte Padronizado"]:::pending
    3.3 --> 4.1
    4.1 --> 4.2["4.2 Migração de Regras de Negócio e Escrita para API"]:::pending
    4.2 --> 4.3["4.3 Centralização de Validações Operacionais"]:::pending
    4.3 --> 5.1["5.1 Testes Funcionais de Regressão & Concorrência"]:::pending
    4.1 --> Extras["E.1 a E.5 (ver mapa do aditivo)"]:::pending
    Extras --> 5.1
    5.1 --> 5.2["5.2 Documentação Técnica Executiva & Homologação"]:::pending
```

---

## 2. Matriz de Controle e Critérios de Aceite

| Etapa | Status | Alvo / Escopo | Critérios de Aceite Técnicos |
| :--- | :---: | :--- | :--- |
| **1.1** | `[x]` | Branch `main` vs `dev` | • Mapear fluxos de dados, regras de negócio vigentes, dependências externas, chamadas diretas a banco/storage e gargalos do arquivo monolítico (> 16.000 linhas) da branch `main`.<br>• Auditar o que foi efetivamente alterado na branch `dev` e registrar eventuais lacunas ou alterações indevidas de regra antes de avançar para a Etapa 2. |
| **1.2** | `[x]` | Frontend modular (`dev`) | • Quebrar o monolito HTML/CSS/JS em módulos funcionais isolados por domínio/tela, preservando a identidade visual, o layout e as regras de negócio existentes (sem reescrever para framework externo).<br>• **Concluído:** Portado commit `67218c3` da `main` (`directLoadPriceEdits` em `pedidos/formulario.js` e `pedidos/edicao.js`), corrigido caractere corrompido (`•`) em `pedidos/formulario.js` e coberto por testes unitário e JSDOM. |
| **1.3** | `[x]` | Código modularizado | • Remover sistematicamente funções duplicadas, trechos comentados/inativos, listeners órfãos e scripts obsoletos mantendo exatamente as mesmas regras de negócio vigentes. |
| **1.4** | `[x]` | Fluxos críticos de escrita | • Identificar e conter condições de corrida em operações simultâneas (cliques duplos, edições concorrentes, atualização de saldos/registros) com locks/controle otimista ou transacional sem alterar a regra de negócio original.<br>• **Concluído:** Adicionados `AbortController` + token sequencial + deduplicação em voo para `fetchCnpjData` (`pedidos/formulario.js`, `clientes/clientes.js`, `clientes/cadastro.js`) e locks `disabled` + `try/finally` nos fluxos `async` de pedidos, clientes, produtos, logística, notas XML, estoque, login e configurações, cobertos por testes de interface e PostgreSQL. A consulta CNPJ é invalidada ao selecionar outro cliente, editar a busca/documento ou reiniciar/editar o formulário. |
| **2.1** | `[x]` | Schema SQL / Migrations | • Estruturar modelo relacional normalizado (tabelas, PKs, FKs, constraints `NOT NULL`/`UNIQUE`/`CHECK` e integridade referencial) cobrindo os dados/regras do legado e preparando base para o aditivo comercial.<br>• **Concluído:** Criado schema `cimento_core` (`supabase/migrations/20261208100000_modelagem_relacional_core.sql`) com 32 tabelas normalizadas, PKs, FKs com `ON DELETE` consciente, `NUMERIC(14,4)`/`NUMERIC(12,2)` (zero `FLOAT`), triggers de `updated_at`, RLS habilitada em 100% das tabelas e trava antiduplicidade `ux_pesquisas_preco_antiduplicidade` para o aditivo comercial. |
| **2.2** | `[x]` | Queries & Índices | • Criar índices compostos/estratégicos para filtros, relatórios e chaves estrangeiras.<br>• Padronizar consultas SQL parametrizadas e eliminar queries N+1 ou varreduras completas preservando o resultado esperado pelo sistema.<br>• **Concluído:** Criada migração `supabase/migrations/20261208101000_indices_e_queries_padronizadas.sql` com 100% das FKs cobertas por índice líder, índice parcial analítico para pesquisas válidas e 6 consultas SQL parametrizadas (`consultar_pedidos_relatorio`, `consultar_media_ponderada_vendas`, `consultar_saldos_estoque`, `consultar_recebiveis_resumo`, `consultar_historico_comercial_cliente`, `consultar_medias_pesquisa_preco_regional`) validadas contra `relatorios/consultas.js`. |
| **2.3** | `[x]` | Scripts de Migração | • Construir scripts idempotentes de migração/saneamento dos dados legados para o novo esquema relacional com validação de contagem e integridade pós-carga.<br>• **Concluído:** Criados motor SQL idempotente/transacional `cimento_core.migrar_legado_para_core` + `validar_integridade_migracao` (`supabase/migrations/20261208102000_migracao_legado_para_core.sql`), CLI `scripts/migrar-dados-relacional.cjs` (`--simular`, `--aplicar`, `--verificar`) e documentação `docs/etapa-2-modelo-relacional.md`. |
| **3.1** | `[x]` | Frontend & Servidor `.env` | • Remover credenciais sensíveis do cliente e isolar segredos no ambiente do servidor.<br>• **Concluído (14/12/2026):** leitura de `.env` nos CLIs, geração pública por lista fixa, bloqueio de chaves administrativas no cliente, ocultação de segredos em erros e auditoria repetível. Suíte com `75/75` testes e zero ciclos.<br>• **Conferência operacional:** projeto reativado com autorização; três senhas históricas comparadas à única conta atual com senha, sem reutilização. Ver `docs/etapa-3-1-segredos.md`. |
| **3.2** | `[x]` | Banco de Dados (Supabase/PG) | • Implementar políticas granulares de **Row Level Security (RLS)** em todas as tabelas sensíveis, bloqueando leitura/escrita não autorizada mesmo fora da API.<br>• **Concluído localmente (14/12/2026):** 50 tabelas com políticas por operação; quatro RPCs sob executor `NOLOGIN`/`NOBYPASSRLS`; helpers privados de identidade/autorização; ACL direto fechado e grupos do legado preservados. Suíte `92/92`, incluindo 17 casos novos de RLS.<br>• Migration `20261215004930_aplicar_rls_granular.sql` e `docs/etapa-3-2-rls.md`. Implantação remota pendente junto das migrations relacionais anteriores. |
| **3.3** | `[x]` | Auth & RBAC | • Revisar fluxo de autenticação, expiração de sessão/tokens e autorização por perfil de usuário mantendo os perfis e permissões vigentes do sistema.<br>• **Concluído localmente (15/12/2026):** migration `20261215193000_revisar_auth_perfis_rbac.sql` (paridade de acentos em `is_admin_role`, sanitização de permissões, proteção do último admin ativo e grupo `financeiro_contas` em `cimento_save`/RLS mantendo `stockLockDate` em `configuracoes`), recuperação de `401` + logout resiliente + sincronização entre abas + tratamento de revogação `42501` no cliente, validação `401`/senha `>=8` em `manage-users` e ocultação de abas administrativas para não-admins em Configurações. Suíte `105/105` (13 cenários novos). Ver `docs/etapa-3-3-auth-rbac.md`. |
| **4.1** | `[ ]` | Camada de API Backend | • Criar endpoints dedicados e padronizados (contratos JSON, status HTTP consistentes, validação de payload e transporte seguro) conectando a interface existente ao banco. |
| **4.2** | `[ ]` | Regras de Negócio Backend | • Transferir as regras de escrita, cálculos críticos e fluxos de mutação do cliente JS para o backend **preservando o comportamento e as regras de negócio da `main`**. |
| **4.3** | `[ ]` | Validações Operacionais | • Centralizar bloqueios de consistência antes da persistência (campos obrigatórios, estados válidos, integridade de vínculos e concorrência) alinhados ao comportamento original. |
| **5.1** | `[ ]` | Suíte de Testes | • Executar testes funcionais de regressão comparando fluxos e regras de negócio da `main` com a `dev` e simular acessos simultâneos nos pontos críticos de escrita.<br>• Incluir os cenários E.1–E.5 e verificar o sigilo da exportação Fábrica antes da homologação final. |
| **5.2** | `[ ]` | Documentação Executiva | • Entregar manual descritivo resumido do esquema relacional, arquitetura, regras de negócio preservadas, políticas de segurança e guia de operação/homologação. |

---

## 3. Registro Resumido das Auditorias e Fechamentos (`main` `67218c3` vs `dev`)

- **Etapa 1 concluída (`1.1` a `1.4`):**
  - **Modularização e diagnóstico (`1.1`, `1.2`):** Monólito quebrado em 57 módulos ES (55 conectados ao app, 0 ciclos verificados por `npm run check:structure` e `tests/arquitetura.test.cjs`), com paridade validada frente ao commit `67218c3` da `main` (`directLoadPriceEdits` portado para `pedidos/formulario.js` e `pedidos/edicao.js`).
  - **Higienização (`1.3`):** Remoção segura de 123.660 linhas de lotes estáticos duplicados, SDK legado Firebase, mock SEFAZ e 13 funções mortas sem referência na `main`.
  - **Concorrência cliente e servidor (`1.4`):** `cimento_save` / `cimento_save_profiles` transacionais com `FOR UPDATE` + `p_expected_revision` + `40001`, `AbortController` + token sequencial + deduplicação em voo em `fetchCnpjData` e locks `disabled` + `try/finally` em todos os fluxos `async` críticos. Consultas CNPJ também são invalidadas ao selecionar, editar ou reiniciar o cliente/pedido.
- **Etapa 2 concluída (`2.1` a `2.3`):**
  - **Modelagem relacional (`2.1`):** Schema `cimento_core` com 32 tabelas normalizadas cobrindo 100% do domínio legado (`clientes`, `cliente_ultimos_precos`, `produtos`, `marcas`, `unidades_estoque`, `estoque_saldos`, `pedidos`, `pedido_itens`, `notas_fiscais`, `nota_fiscal_pedidos`, `entradas_estoque`, `alocacoes_entrada`, `movimentacoes_estoque`, `recebiveis`, `contas_financeiras`, `tabelas_frete`, `vendedores`, `cidades`, `vendedor_cidades`, `motoristas`, `formas_pagamento`, `prazos_pagamento`, `regras_pagamento`, `configuracoes_operacionais`, `pedidos_excluidos`, `chaves_excluidas`) e a base do Aditivo Comercial (`regioes_preco`, `vendedor_regioes`, `concorrentes`, `visitas_comerciais`, `pesquisas_preco` com índice único parcial antiduplicidade `ux_pesquisas_preco_antiduplicidade`).
  - **Índices & Queries (`2.2`):** 100% das chaves estrangeiras cobertas por índices líderes, índices compostos operacionais e índice parcial analítico `idx_pesquisas_preco_validas_agregacao`, além de 6 funções SQL parametrizadas sem N+1 validadas em paridade exata com `relatorios/consultas.js`.
  - **Migração legada (`2.3`):** Motor idempotente/transacional `cimento_core.migrar_legado_para_core` + `validar_integridade_migracao`, CLI `scripts/migrar-dados-relacional.cjs` (credenciais via variáveis de ambiente), auditoria em `cimento_core.migracoes_relacionais_log` e documentação em `docs/etapa-2-modelo-relacional.md`.
  - **Correções da auditoria (08/12/2026):** Migração incremental `20261209010210_corrigir_paridade_e_conferencia_relacional.sql` preserva o fallback de quitação de parcelas recebidas, recupera a cidade pelos mesmos critérios de cadastro/endereço do legado, seleciona o primeiro frete não zero na ordem original dos pedidos e exige contagens esperadas em 20 domínios para aprovar a integridade. A atualização reprocessa a última origem/lote migrada e aborta se a conferência falhar; os helpers permanecem privados. A consolidação das condições por cliente, a preservação de cadastros excluídos como inativos e a reconciliação do razão por produto/unidade completam a correção. Migrações anteriores preservadas e nenhuma alteração no banco remoto nesta entrega.
  - **Validação automatizada:** `npm test` (`68/68` testes passando, incluindo 31 cenários em PostgreSQL 17.12 isolado em `tests/postgres.test.cjs`, `tests/relacional.test.cjs`, `tests/paridade-relacional.test.cjs` e `tests/preservacao-legado.test.cjs`), `npm run check:structure` (`57` módulos, `55` conectados, `0` ciclos) e `git diff --check` limpo.
- **Próxima etapa desbloqueada (`4.1`):**
  - **Etapa `4.1` — Camada de API Segura & Transporte Padronizado**, conectando a interface modular ao schema relacional `cimento_core`.

O fechamento final de `5.1`/`5.2` depende também de `E.1` a `E.5`, incluindo testes de visitas desacopladas, pesquisas 1:N, antiduplicidade, médias e sigilo da exportação Fábrica. As etapas 1 e 2 estão validadas no código e em ambiente local isolado; a adoção remota do `cimento_core` e a integração da interface à API permanecem registradas para implantação e Etapa 4.

## 4. Etapa 3.1 — implementação e validação de 14/12/2026

- A base anterior já mantinha `.env` fora do Git e credenciais administrativas no runtime da Edge Function. A configuração pública atual contém URL e chave publishable.
- Implementados `scripts/lib/environment.cjs`, `scripts/gerar-configuracao-publica.cjs`, `scripts/auditar-segredos.cjs` e utilitários privados da Edge Function. O navegador rejeita credenciais administrativas antes das requisições; erros administrativos ocultam os valores sensíveis.
- `npm test`: **75/75 aprovados**, incluindo os sete cenários novos de segredos/configuração/HTTP/Edge Function. `npm run check:secrets`: sem ocorrências no código atual. `npm run check:structure`: 57 módulos, 55 conectados, 323 importações e zero ciclos.
- A auditoria do histórico identificou três senhas distintas em versões anteriores. Após a reativação autorizada do projeto `cimento-e-cia`, a comparação por `extensions.crypt` conferiu a única conta Auth atual com senha e vínculo ativo: zero reutilizações e zero hashes não suportados. As consultas retornaram somente contagens.
- Os advisors concluíram as checagens de segurança, desempenho e saúde. As 18 tabelas com RLS habilitada sem políticas diretas alimentam a etapa `3.2`; a proteção contra senhas vazadas desabilitada alimenta `3.3`. Referências e limites estão em `docs/etapa-3-1-segredos.md`.
- **Status da entrega 3.1:** concluída. O fechamento local de `3.2` está registrado abaixo; a implantação do código e a adoção remota do `cimento_core` seguem o procedimento do projeto.

## 5. Etapa 3.2 — RLS e autorização de 14/12/2026

- Migration incremental gerada pelo CLI: `20261215004930_aplicar_rls_granular.sql`. RLS e políticas de SELECT/INSERT/UPDATE/DELETE nas 50 tabelas locais, com acesso técnico restrito para snapshots/logs e políticas administrativas nas tabelas futuras do aditivo.
- As quatro RPCs de operação passam a pertencer a `cimento_api`, sem login, herança ou bypass de RLS. O papel não possui tabelas; o acesso direto dos clientes continua revogado para preservar revisão, locks e validações por chave.
- A leitura operacional global, os grupos de escrita e a gestão de perfis permanecem iguais ao legado. Helpers privados evitam recursão e dispensam repasse de grants do Auth hospedado. A guarda de implantação rejeita papéis contaminados e os defaults de funções privadas exigem grants explícitos.
- Validação: `npm test` com **92/92 aprovados**, 17 casos novos de RLS; auditoria de segredos sem ocorrências e estrutura com 57 módulos, 55 conectados, 323 importações e zero ciclos. Os testes cobrem ACL/RLS real, perfis inválidos, negação de autoelevação, WITH CHECK, privilégios futuros e compatibilidade com Auth sem grants para o executor.
- Auditoria remota somente de leitura: 18 tabelas atuais sem policies e migrations aplicadas até `20261202003131`; a nova migration e as migrations relacionais anteriores aguardam implantação. O banco remoto não foi alterado nesta etapa.
- **Status:** implementação local de `3.2` concluída.

## 6. Etapa 3.3 — autenticação, sessão e RBAC de 15/12/2026

- Migration incremental `supabase/migrations/20261215193000_revisar_auth_perfis_rbac.sql` adiciona `cimento_app.is_admin_role` (paridade de acentos/espaços com `shared/users.js`), `cimento_app.sanitize_permissions` (11 módulos oficiais com booleanos estritos), suporte seguro a `active` e bloqueio de autodesativação/remoção do último administrador ativo em `cimento_save_profiles`, e o grupo `financeiro_contas` (`financeiro` ou `configuracoes`) para `financialAccounts`/`contas_financeiras` (mantendo `stockLockDate` exclusivo de `configuracoes`). Ownership `cimento_api` das 4 RPCs e privacidade dos helpers permanecem preservados.
- Cliente (`shared/supabase-client.js`, `shared/sync.js`, `login/login.js`): `authenticatedRequest` com retry único após `401` e encerramento de sessão em falha, `restoreSession` tolerante a `400`/corrupção, `signOut` com limpeza garantida em `finally`, sincronização entre abas via evento `storage` e saída limpa no polling em caso de revogação `42501`.
- Edge Function e UI (`supabase/functions/manage-users/index.ts`, `configuracoes/configuracoes.js`, `configuracoes/configuracoes.html`, `shared/navigation.js`): bloqueio imediato `401` sem Bearer token, validação estrita de JSON/e-mail e senha de 8 a 128 caracteres, ocultação preventiva das abas `Acessos` e `Permissões` para não-administradores e limpeza de view ativa quando todas as permissões são removidas.
- Validação: `npm test` com **105/105 aprovados** (`tests/auth-rbac.test.cjs` + `tests/auth-rbac-postgres.test.cjs`), `npm run check:structure` (`57` módulos, `55` conectados, `323` importações, `0` ciclos), `npm run check:secrets` limpo e `git diff --check` limpo.
- **Status:** implementação local de `3.3` concluída (implantação remota das migrations e ativação de Leaked Password Protection no painel Auth hospedado registradas em `docs/etapa-3-3-auth-rbac.md`); próxima etapa **`4.1`**.
