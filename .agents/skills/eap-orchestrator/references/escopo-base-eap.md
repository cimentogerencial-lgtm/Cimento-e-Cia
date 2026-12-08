# Escopo Base — Reestruturação Arquitetural & Backend Seguro (Cimento & Cia)

> **Contexto Git (Auditado em 08/12/2026):** Branch `main` (`67218c3`) contém o legado monolítico (`app.js` 10.539 linhas, `index.html` 1.522 linhas, `styles.css` 1.897 linhas, `firebase-config.js` 13 linhas + lotes estáticos de clientes totalizando 137.631 linhas) e define o comportamento de negócio vigente. Branch `dev` (`c79d939`, derivada de `d801d36`) contém a modularização ES Modules, higienização e migração transitória para coleções JSONB no Supabase, restando ajustes pontuais nas Etapas `1.2` e `1.4` antes de iniciar a Etapa `2.1`.

## 1. Grafo de Dependências (Mermaid)

```mermaid
flowchart TD
    classDef done fill:#1e4620,stroke:#4caf50,color:#ffffff;
    classDef pending fill:#1e293b,stroke:#64748b,color:#e2e8f0;

    1.1["1.1 Diagnóstico Estrutural (main vs dev)"]:::done --> 1.2["1.2 Modularização do Monólito (>16k linhas)"]:::pending
    1.2 --> 1.3["1.3 Higienização de Código Duplicado & Obsoleto"]:::done
    1.3 --> 1.4["1.4 Resolução de Concorrência no Cliente/Operação"]:::pending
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
| **1.2** | `[ ]` | Frontend modular (`dev`) | • Quebrar o monolito HTML/CSS/JS em módulos funcionais isolados por domínio/tela, preservando a identidade visual, o layout e as regras de negócio existentes (sem reescrever para framework externo).<br>• **Pendência de auditoria:** Portar commit `67218c3` da `main` (edição de preços por item em pedidos agrupados de carga direta — `directLoadPriceEdits` em `pedidos/formulario.js` e `pedidos/edicao.js`) e corrigir caractere corrompido (`a€¢`) em `pedidos/formulario.js:348`. |
| **1.3** | `[x]` | Código modularizado | • Remover sistematicamente funções duplicadas, trechos comentados/inativos, listeners órfãos e scripts obsoletos mantendo exatamente as mesmas regras de negócio vigentes. |
| **1.4** | `[ ]` | Fluxos críticos de escrita | • Identificar e conter condições de corrida em operações simultâneas (cliques duplos, edições concorrentes, atualização de saldos/registros) com locks/controle otimista ou transacional sem alterar a regra de negócio original.<br>• **Pendência de auditoria:** Adicionar `AbortController`/token sequencial e lock contra chamadas concorrentes de `fetchCnpjData` (`blur`/`input`/`click` em `pedidos/formulario.js` e `clientes/clientes.js`) e aplicar bloqueio `disabled` + `try/finally` nos envios/ações `async` (`handleSale`, `handleCustomerForm`, `handleProductForm`, `updateOrderStage`, `importXmlFiles`, `logout` e botões de `savingAccess` em `configuracoes/configuracoes.js`). |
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

## 3. Registro Resumido da Auditoria (`main` `67218c3` vs `dev` `c79d939`)

- **Entregas validadas (`1.1` e `1.3`):**
  - Monólito quebrado em 57 módulos ES (55 conectados ao app, 0 ciclos verificados por `npm run check:structure` e `tests/arquitetura.test.cjs`), separando HTML/CSS/renderização de serviços puros de negócio.
  - Remoção segura de 123.660 linhas de lotes estáticos duplicados (`imported-customers-batch*.js`), SDK legado Firebase, simulação mockada SEFAZ (`importSefazNotes` / `sefazSampleXmls`) e 13 funções mortas sem referência na `main`, preservando todos os 128 event listeners operacionais.
  - Correções legítimas de bug/segurança na `dev`: escape XSS (`escapeHtml`/`escapeAttr`), soma de itens repetidos do mesmo produto na validação de saldo (`hasStockForOrderItems`), bloqueio de exclusão de pedido com baixa financeira ou em data de estoque travada (`deletePreparedOrder`), redistribuição financeira em centavos inteiros (`replaceOpenReceivablesForOrder`), remoção de fallback administrativo por e-mail/usuário fixo (`ana`/`fiscal@cimentocompanhia.com.br`) e cálculo indexado de saldos em lote (~28,5x mais rápido com paridade validada contra o razão).
  - Controle transacional/otimista de sincronização (`cimento_save` / `cimento_save_profiles` com `FOR UPDATE` + `p_expected_revision` + `40001`, fila single-flight de salvamento/refresh JWT, `sessionGeneration` e isolamento de rascunhos por aba/usuário).
- **Bloqueios identificados antes da Etapa `2.1` (`1.2` e `1.4`):**
  1. **Regressão de paridade (`1.2`):** A `dev` ramificou em `d801d36` e não incorporou o commit `67218c3` da `main` (`directLoadPriceEdits`). Hoje, editar um pedido único de carga direta com múltiplos itens da mesma NF bloqueia o salvamento (`qty > directAvailable` comparado apenas contra a 1ª entrada) e não exibe os campos de preço unitário por produto.
  2. **Concorrência de UI no cliente (`1.4`):** Consultas de CNPJ (`lookupCustomer` e `lookupCustomerRegister`) disparam requisições concorrentes sem `AbortController`/token sequencial; formulários e botões `async` (`handleSale`, `handleCustomerForm`, `handleProductForm`, `updateOrderStage`, `importXmlFiles`, `logout`, `savingAccess`) carecem de lock `disabled` garantido por `try/finally`.
  3. **Ambiente local de testes:** Executar `npm ci` para disponibilizar `jsdom`, `pg` e `embedded-postgres` localmente e rodar 100% de `npm test` (`test:unit` + `test:postgres`).
  4. **Nota arquitetural para `2.1`:** O schema atual em `supabase/migrations/` usa tabelas de transição documento-coleção (`ordinal bigint PK, payload jsonb`), servindo como staging fiel do Firestore; a modelagem relacional normalizada com PKs/FKs/constraints de domínio permanece integralmente escopo da Etapa `2.1`.
