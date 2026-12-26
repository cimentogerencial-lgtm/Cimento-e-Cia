# Etapa 4.1 — Camada de API Segura & Transporte Padronizado

Atualização de 24/12/2026 na branch `dev`. A API principal usa Express 5 em Node.js 24. O adaptador Deno compartilha o mesmo roteador.

## Escopo e objetivos

O servidor em `backend/app.mjs` monta o roteador `supabase/functions/cimento-api/router.mjs` sob `/api`. O módulo `operations.mjs` valida o contrato de cada operação e `supabase.mjs` encaminha a autenticação e as chamadas permitidas ao Supabase. Os caminhos de módulos da interface são relativos a `frontend/`.

## Arquitetura implementada

```mermaid
flowchart LR
    UI["Frontend Modular (app.js / shared/sync.js)"] -->|"HTTPS + Bearer JWT + Idempotency-Key"| Client["Transporte Padronizado (shared/api-client.js)"]
    Client -->|"/api/v1/*"| API["Express 5"]
    API -->|"1. Valida JWT"| Auth["Supabase Auth (/auth/v1/user)"]
    API -->|"2. Sanitiza e valida contrato (400/413/422)"| Validator["payload-validation.mjs"]
    Validator -->|"3. Encaminha JWT do usuário"| PG["Gateways SQL (cimento_api NOBYPASSRLS)"]
    PG -->|"4. RLS granular + Transação ACID"| Core[("Schema Relacional cimento_core")]
```

### 1. Contrato HTTP/JSON padronizado (`supabase/functions/_shared/api-contract.mjs`, `supabase/functions/cimento-api/router.mjs`)
- **Envelope uniforme de resposta:**
  - Sucesso (`200`): `{ "ok": true, "data": { ... }, "meta": { "apiVersion": "v1", "requestId": "...", "timestamp": "..." } }`.
  - Erro (`4xx`/`5xx`): `{ "ok": false, "error": { "code": "...", "status": ..., "message": "...", "details": [...], "sqlState": "..." }, "meta": { ... } }`.
- **Códigos HTTP consistentes:**
  - `200 OK` / `204 No Content` (operações concluídas e preflight CORS).
  - `400 Bad Request` (`INVALID_JSON`, `INVALID_CONTENT_TYPE`, `INVALID_QUERY_PARAM`, `BAD_REQUEST`).
  - `401 Unauthorized` (`AUTH_REQUIRED`, `INVALID_TOKEN` — verificado via `/auth/v1/user` antes de qualquer consulta ou mutação).
  - `403 Forbidden` (`FORBIDDEN` com `sqlState: "42501"` para membro sem vínculo, inativo, sem permissões liberadas ou violação de RBAC/RLS por domínio).
  - `404 Not Found` / `405 Method Not Allowed` (com cabeçalho `Allow`).
  - `409 Conflict` (`REVISION_CONFLICT` em divergência de `expectedRevision` / `40001`, e `DUPLICATE_CONFLICT` em violação de unicidade ou reuso incompatível de `Idempotency-Key` / `23505`).
  - `413 Content Too Large` (`PAYLOAD_TOO_LARGE` acima de 10 MB).
  - `422 Unprocessable Entity` (`VALIDATION_ERROR` / `DOMAIN_INTEGRITY_ERROR` com lista estruturada `details: [{ field, code, message }]`).
  - `503 Service Unavailable` quando o serviço de autenticação está indisponível.
  - `500 Internal Server Error` (`SERVER_MISCONFIGURED` / `INTERNAL_ERROR` com redação automática de segredos e tokens via `redactSecrets`).
- **Cabeçalhos de segurança e rastreabilidade:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Request-Id` e `Vary: Origin` quando `ALLOWED_ORIGIN` está restrito.

### 2. Endpoints relativos a `/api` no Node e `/functions/v1/cimento-api` no adaptador Edge

| Método e Rota | Finalidade | Fonte / Persistência |
| :--- | :--- | :--- |
| `GET /v1/health` | Verificação autenticada de sessão, perfil e revisão ativa | `cimento_core.configuracoes_operacionais` + `cimento_app.members` |
| `GET /v1/modulo` | Sessão sem chaves ou consultas por tela com `key`, `offset`, `limit`, `day` e `search` | `public.cimento_ler_modulo` |
| `GET /v1/workspace?knownRevision=<n>` | Compatibilidade com carga completa ou incremental (`partial: true` / `unchanged: true`) projetada das tabelas normalizadas | 26 tabelas operacionais de `cimento_core` + `members` |
| `POST /v1/workspace/mutations` *(alias `PATCH /v1/workspace`)* | Gravação transacional ACID com `expectedRevision`, `Idempotency-Key`, RBAC por domínio e reconciliação de saldos | `cimento_core` com revisão em `cimento_app.workspace` |
| `PUT /v1/profiles` | Atualização transacional de perfis e permissões RBAC (exclusivo de administradores, com proteção do último admin ativo) | `cimento_app.members` |
| `GET /v1/relatorios/pedidos` | Relatório parametrizado de pedidos com paginação | `cimento_core.consultar_pedidos_relatorio` |
| `GET /v1/relatorios/media-ponderada-vendas` | Média ponderada de vendas e frete por cidade/produto | `cimento_core.consultar_media_ponderada_vendas` |
| `GET /v1/estoque/saldos` | Saldos físicos reconciliados por produto e unidade (`abaixo_minimo`) | `cimento_core.consultar_saldos_estoque` |
| `GET /v1/financeiro/recebiveis-resumo` | Resumo parametrizado de contas a receber e saldo em aberto | `cimento_core.consultar_recebiveis_resumo` |

### 3. Persistência relacional e isolamento RLS (`supabase/migrations/20261222004840_api_relacional.sql`)
- As funções privadas `cimento_app.cimento_api_health`, `cimento_app.cimento_api_load`, `cimento_app.cimento_api_save` e `cimento_app.cimento_api_query` pertencem ao papel interno `cimento_api` (`NOLOGIN`, `NOINHERIT`, `NOBYPASSRLS`) e são expostas apenas a `authenticated` por wrappers finos `SECURITY INVOKER` em `public`.
- A API encaminha sempre o JWT do próprio usuário autenticado (`Authorization: Bearer <user_jwt>`), nunca utilizando `service_role` em operações de negócio, de modo que todas as leituras e mutações em `cimento_core` passam pelas políticas RLS granulares da Etapa `3.2`.
- Todas as 36 tabelas locais permanecem sem grants diretos para `anon` e `authenticated`, e `cimento_core.migracoes_relacionais_log` continua inacessível inclusive ao papel `cimento_api`.
- Saldos de `cimento_core.estoque_saldos` são recalculados na mesma transação ACID a partir do razão relacional (`entradas_estoque`, `alocacoes_entrada`, `pedidos` e `pedido_itens`), mantendo `estoque_divergencias = 0` em `cimento_core.validar_integridade_migracao()`.

### 4. Transporte padronizado no frontend (`shared/api-client.js`, `shared/supabase-client.js`, `shared/sync.js`)
- O login solicita a sessão em `GET /v1/modulo`. As leituras por tela usam `shared/module-data.js` e as gravações passam por `shared/api-client.js` com `Idempotency-Key`. Veja o [contrato atual e o ensaio de migração](../supabase/README.md).
  - Renovação automática de JWT após `401` (`authenticatedRequest`);
  - Preservação de rascunho local em caso de conflito `409` (`REVISION_CONFLICT`);
  - Encerramento limpo de sincronização em caso de revogação de acesso `403` (`sqlState: "42501"`).
