# Escopo Base — Reestruturação Arquitetural & Backend Seguro (Cimento & Cia)

> **Contexto Git (Atualizado em 08/12/2026):** Branch `main` (`67218c3`) contém o legado monolítico (`app.js` 10.539 linhas, `index.html` 1.522 linhas, `styles.css` 1.897 linhas, `firebase-config.js` 13 linhas + lotes estáticos de clientes totalizando 137.631 linhas) e define o comportamento de negócio vigente. Branch `dev` concluiu toda a **Etapa 1 (`1.1` a `1.4`)** com paridade validada frente à `main`, proteções de concorrência no cliente/servidor e suíte completa de testes (`41/41` passando em `npm test` + `0` ciclos em `npm run check:structure`), desbloqueando a **Etapa `2.1`**.

## 1. Grafo de Dependências (Mermaid)

```mermaid
flowchart TD
    classDef done fill:#1e4620,stroke:#4caf50,color:#ffffff;
    classDef pending fill:#1e293b,stroke:#64748b,color:#e2e8f0;

    1.1["1.1 Diagnóstico Estrutural (main vs dev)"]:::done --> 1.2["1.2 Modularização do Monólito (>16k linhas)"]:::done
    1.2 --> 1.3["1.3 Higienização de Código Duplicado & Obsoleto"]:::done
    1.3 --> 1.4["1.4 Resolução de Concorrência no Cliente/Operação"]:::done
    1.4 --> 2.1["2.1 Modelagem Relacional (PK, FK, Integridade)"]:::pending
    2.1 --> 2.2["2.2 Indexação Estratégica & Padronização de Queries"]:::pending
    2.2 --> 2.3["2.3 Plano & Scripts de Migração de Dados Legados"]:::pending
    2.1 --> 3.1["3.1 Saneamento Frontend & Variáveis de Ambiente (.env)"]:::pending
    3.1 --> 3.2["3.2 Políticas de Acesso Granular (RLS) no Banco"]:::pending
    3.2 --> 3.3["3.3 Revisão de Autenticação e Perfis de Acesso"]:::pending
    2.2 --> 4.1["4.1 Camada de API Segura & Transporte Padronizado"]:::pending
    3.3 --> 4.1
    4.1 --> 4.2["4.2 Migração de Regras de Negócio e Escrita para API"]:::pending
    4.2 --> 4.3["4.3 Centralização de Validações Operacionais"]:::pending
    4.3 --> 5.1["5.1 Testes Funcionais de Regressão & Concorrência"]:::pending
    5.1 --> 5.2["5.2 Documentação Técnica Executiva & Homologação"]:::pending
```

---

## 2. Matriz de Controle e Critérios de Aceite

| Etapa | Status | Alvo / Escopo | Critérios de Aceite Técnicos |
| :--- | :---: | :--- | :--- |
| **1.1** | `[x]` | Branch `main` vs `dev` | • Mapear fluxos de dados, regras de negócio vigentes, dependências externas, chamadas diretas a banco/storage e gargalos do arquivo monolítico (> 16.000 linhas) da branch `main`.<br>• Auditar o que foi efetivamente alterado na branch `dev` e registrar eventuais lacunas ou alterações indevidas de regra antes de avançar para a Etapa 2. |
| **1.2** | `[x]` | Frontend modular (`dev`) | • Quebrar o monolito HTML/CSS/JS em módulos funcionais isolados por domínio/tela, preservando a identidade visual, o layout e as regras de negócio existentes (sem reescrever para framework externo).<br>• **Concluído:** Portado commit `67218c3` da `main` (`directLoadPriceEdits` em `pedidos/formulario.js` e `pedidos/edicao.js`), corrigido caractere corrompido (`•`) em `pedidos/formulario.js` e coberto por testes unitário e JSDOM. |
| **1.3** | `[x]` | Código modularizado | • Remover sistematicamente funções duplicadas, trechos comentados/inativos, listeners órfãos e scripts obsoletos mantendo exatamente as mesmas regras de negócio vigentes. |
| **1.4** | `[x]` | Fluxos críticos de escrita | • Identificar e conter condições de corrida em operações simultâneas (cliques duplos, edições concorrentes, atualização de saldos/registros) com locks/controle otimista ou transacional sem alterar a regra de negócio original.<br>• **Concluído:** Adicionados `AbortController` + token sequencial + deduplicação em voo para `fetchCnpjData` (`pedidos/formulario.js`, `clientes/clientes.js`, `clientes/cadastro.js`) e locks `disabled` + `try/finally` nos fluxos `async` de pedidos, clientes, produtos, logística, notas XML, estoque, login e configurações, cobertos por testes de interface e PostgreSQL. |
| **2.1** | `[ ]` | Schema SQL / Migrations | • Estruturar modelo relacional normalizado (tabelas, PKs, FKs, constraints `NOT NULL`/`UNIQUE`/`CHECK` e integridade referencial) cobrindo os dados/regras do legado e preparando base para o aditivo comercial. |
| **2.2** | `[ ]` | Queries & Índices | • Criar índices compostos/estratégicos para filtros, relatórios e chaves estrangeiras.<br>• Padronizar consultas SQL parametrizadas e eliminar queries N+1 ou varreduras completas preservando o resultado esperado pelo sistema. |
| **2.3** | `[ ]` | Scripts de Migração | • Construir scripts idempotentes de migração/saneamento dos dados legados para o novo esquema relacional com validação de contagem e integridade pós-carga. |
| **3.1** | `[ ]` | Frontend & Servidor `.env` | • Remover todas as chaves, URLs sensíveis, tokens e senhas expostas no código cliente (`HTML/JS`).<br>• Isolar leitura de segredos exclusivamente via `.env` no servidor. |
| **3.2** | `[ ]` | Banco de Dados (Supabase/PG) | • Implementar políticas granulares de **Row Level Security (RLS)** em todas as tabelas sensíveis, bloqueando leitura/escrita não autorizada mesmo fora da API. |
| **3.3** | `[ ]` | Auth & RBAC | • Revisar fluxo de autenticação, expiração de sessão/tokens e autorização por perfil de usuário mantendo os perfis e permissões vigentes do sistema. |
| **4.1** | `[ ]` | Camada de API Backend | • Criar endpoints dedicados e padronizados (contratos JSON, status HTTP consistentes, validação de payload e transporte seguro) conectando a interface existente ao banco. |
| **4.2** | `[ ]` | Regras de Negócio Backend | • Transferir as regras de escrita, cálculos críticos e fluxos de mutação do cliente JS para o backend **preservando o comportamento e as regras de negócio da `main`**. |
| **4.3** | `[ ]` | Validações Operacionais | • Centralizar bloqueios de consistência antes da persistência (campos obrigatórios, estados válidos, integridade de vínculos e concorrência) alinhados ao comportamento original. |
| **5.1** | `[ ]` | Suíte de Testes | • Executar testes funcionais de regressão comparando fluxos e regras de negócio da `main` com a `dev` e simular acessos simultâneos nos pontos críticos de escrita. |
| **5.2** | `[ ]` | Documentação Executiva | • Entregar manual descritivo resumido do esquema relacional, arquitetura, regras de negócio preservadas, políticas de segurança e guia de operação/homologação. |

---

## 3. Registro Resumido da Auditoria e Fechamento da Etapa 1 (`main` `67218c3` vs `dev`)

- **Entregas validadas (`1.1` a `1.4` — Etapa 1 concluída):**
  - **Modularização e diagnóstico (`1.1`, `1.2`):** Monólito quebrado em 57 módulos ES (55 conectados ao app, 0 ciclos verificados por `npm run check:structure` e `tests/arquitetura.test.cjs`), separando HTML/CSS/renderização de serviços puros de negócio. Commit `67218c3` da `main` (`directLoadPriceEdits` para edição de preços unitários por item em pedidos agrupados de carga direta) portado para `pedidos/formulario.js` e `pedidos/edicao.js`, além da correção do separador corrompido (`•`) em `pedidos/formulario.js`.
  - **Higienização (`1.3`):** Remoção segura de 123.660 linhas de lotes estáticos duplicados (`imported-customers-batch*.js`), SDK legado Firebase, simulação mockada SEFAZ (`importSefazNotes` / `sefazSampleXmls`) e 13 funções mortas sem referência na `main`, preservando todos os 128 event listeners operacionais.
  - **Correções legítimas de bug/segurança preservadas na `dev`:** escape XSS (`escapeHtml`/`escapeAttr`), soma de itens repetidos do mesmo produto na validação de saldo (`hasStockForOrderItems`), bloqueio de exclusão de pedido com baixa financeira ou em data de estoque travada (`deletePreparedOrder`), redistribuição financeira em centavos inteiros (`replaceOpenReceivablesForOrder`), remoção de fallback administrativo por e-mail/usuário fixo (`ana`/`fiscal@cimentocompanhia.com.br`) e cálculo indexado de saldos em lote (~28,5x mais rápido com paridade validada contra o razão).
  - **Concorrência cliente e servidor (`1.4`):**
    - Sincronização transacional/otimista (`cimento_save` / `cimento_save_profiles` com `FOR UPDATE` + `p_expected_revision` + `40001`, fila single-flight de salvamento/refresh JWT, `sessionGeneration` e isolamento de rascunhos por aba/usuário).
    - Consultas de CNPJ (`lookupCustomer`, `lookupCustomerRegister`, `fetchCnpjData`) protegidas por `AbortController`, token sequencial anti-sobrescrita e deduplicação em voo para o mesmo documento.
    - Ações/formulários `async` protegidos com lock de reentrância, `disabled` e liberação garantida por `try/finally` (`handleSale`, `handleCustomerForm`, `importCustomersFile`, `handleProductForm`, `updateOrderStage`, `importXmlFiles`, `updateStockEntryDestination`, `handleStockAdjustment`, `reverseStockTransfer`, `logout` e botões de `savingAccess` em `configuracoes/configuracoes.js`).
  - **Validação automatizada:** `npm ci`, `npm run check:structure` (`0` ciclos), `npm test` (`41/41` testes passando, cobrindo arquitetura, negócio, saldos, concorrência de sync, interface JSDOM e 9 cenários reais em PostgreSQL 17 isolado) e `git diff --check` limpo.
- **Próxima etapa desbloqueada (`2.1`):**
  - O schema atual em `supabase/migrations/` utiliza tabelas de transição documento-coleção (`ordinal bigint PK, payload jsonb`), servindo como staging fiel do Firestore; com a Etapa 1 encerrada, a modelagem relacional normalizada com PKs/FKs/constraints de domínio na **Etapa `2.1`** está desbloqueada.
