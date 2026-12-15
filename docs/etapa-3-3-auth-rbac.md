# Etapa 3.3 — Revisão de Autenticação, Sessão e Perfis de Acesso (RBAC)

Implementação de 15/12/2026 na branch `dev`, sobre a base `3f86932`.

## Escopo e objetivos

Revisar o fluxo de autenticação, expiração/revogação de sessão e autorização por perfil de usuário, preservando integralmente os perfis e regras de negócio vigentes da `main` e mantendo intactos o isolamento RLS e o ownership de `cimento_api` estabelecidos na Etapa `3.2`.

## Alterações implementadas

### 1. Banco de dados e RBAC SQL (`supabase/migrations/20261215193000_revisar_auth_perfis_rbac.sql`)
- **Paridade na identificação de administradores (`cimento_app.is_admin_role`):** normalização com `NFD` + remoção de acentos + `lower` + `btrim`, alinhando o PostgreSQL exatamente ao `isAdministratorRole` de `shared/users.js` (`Gestão`, `Gerência`, `Administrador`, `Admin`, inclusive com espaços ou acentuação).
- **Sanitização estrita de permissões (`cimento_app.sanitize_permissions`):** aplicada tanto em `cimento_save_profiles` quanto em `cimento_register_member`, rejeitando payloads não-objeto e mantendo exclusivamente os 11 módulos oficiais com valores JSON estritamente booleanos.
- **Proteção do ciclo de vida de administradores em `cimento_save_profiles`:** suporte opcional e retrocompatível ao campo booleano `active`, com bloqueio explícito de autodesativação, autorebaixamento e remoção/desativação do último administrador ativo. `cimento_load` continua listando somente membros ativos.
- **Resolução das duas divergências registradas na Etapa `3.2` (`docs/etapa-3-2-rls.md`):**
  - `financialAccounts` / `contas_financeiras`: incluído o grupo `financeiro_contas` (`financeiro` ou `configuracoes`, além de administradores) em `cimento_save`, `cimento_app.rls_allowed` e nas políticas de escrita de `cimento_app.contas_financeiras` e `cimento_core.contas_financeiras`. Isso corrige o bloqueio que impedia um perfil com `financeiro: true` (sem `configuracoes`) de salvar baixas ou cancelamentos de recebíveis que atualizam `financialAccounts.balance`.
  - `stockLockDate`: mantido **exclusivo de `configuracoes`**, pois o controle `#stock-lock-date` existe exclusivamente em `configuracoes/configuracoes.html` (não na tela de Estoque), preservando o princípio do menor privilégio.
- **Integridade de privilégios:** todas as migrations anteriores permanecem intactas; `cimento_load`, `cimento_save`, `cimento_save_profiles` e `cimento_is_administrator` preservam o owner `cimento_api` (`NOBYPASSRLS`); `is_admin_role` e `sanitize_permissions` permanecem privados sem `EXECUTE` para `PUBLIC`, `anon`, `authenticated` ou `service_role`.

### 2. Ciclo de vida de autenticação e sessão no cliente (`shared/supabase-client.js`, `shared/sync.js`, `login/login.js`)
- **Recuperação de `401` mid-session:** `rpc()` e `createAccount()` agora passam por `authenticatedRequest()`, que tenta uma única renovação de token (`refreshAccessToken({ force: true })`) caso o JWT seja rejeitado antes do `expires_at` local e encerra a sessão de forma segura se a renovação ou a retentativa falhar.
- **Validação estrutural e limpeza em `restoreSession()` / `signOut()`:** sessões corrompidas ou com `refresh_token` revogado (`400`/`401`/`403`) são descartadas com segurança; `signOut()` garante a remoção da sessão local em `finally` mesmo quando a revogação remota falha.
- **Sincronização entre abas (`storage` event):** logout realizado em uma aba encerra imediatamente a sessão nas demais abas abertas; renovações válidas mantêm o token em memória atualizado.
- **Tratamento de revogação de acesso no polling (`42501`):** se um membro for desativado ou tiver todas as permissões removidas durante o uso, `refreshSync()` interrompe o polling e dispara `cimento-access-revoked`, retornando o usuário à tela de login com a mensagem do servidor.

### 3. Edge Function e RBAC na interface (`supabase/functions/manage-users/index.ts`, `configuracoes/configuracoes.js`, `configuracoes/configuracoes.html`, `shared/navigation.js`)
- **`manage-users/index.ts`:** rejeição imediata com `401` quando `Authorization: Bearer ...` está ausente/malformado (sem chamadas externas), tratamento seguro de JSON malformado (`400`), validação de formato de e-mail e endurecimento da senha inicial para **8 a 128 caracteres** (sincronizado com `minlength="8"` em `configuracoes/configuracoes.html`).
- **Consistência de RBAC na tela de Configurações:** usuários com `configuracoes: true` que não são administradores agora têm as abas exclusivas `Acessos` e `Permissões` ocultadas e são direcionados automaticamente à primeira aba operacional (`Vendedores`), além de bloqueio preventivo nos handlers antes de chamar a rede.
- **Navegação sem permissões:** `applyUserPermissions()` limpa `.view.active` caso nenhuma aba esteja liberada ao usuário.

## Matriz de RBAC atualizada

| Área / Chave | Leitura | Escrita pelas RPCs / RLS |
| :--- | :--- | :--- |
| `customers`, `deletedCustomerKeys` | Membro admitido | `clientes` ou `pedidos` |
| `orders`, `receivables`, `stock`, `stockEntries`, `movements`, `notes` e exclusões relacionadas | Membro admitido | `pedidos`, `estoque`, `notas`, `logistica`, `financeiro` ou `produtos` |
| `financialAccounts` / `contas_financeiras` | Membro admitido | `financeiro` ou `configuracoes` *(corrigido na 3.3)* |
| `freightRates`, `freightTypes` | Membro admitido | `fretes` |
| `stockLockDate`, `salespeople`, `drivers`, `sellerCities`, `paymentMethods`, `paymentTerms`, `paymentRules` | Membro admitido | `configuracoes` |
| Perfis (`cimento_app.members`) | Próprio perfil; administrador lista os ativos | Somente administrador via `cimento_save_profiles` (com revisão) e `manage-users` |

## Checklist operacional pendente no projeto Supabase hospedado

Esta entrega mantém o banco remoto intacto até a janela de implantação planejada:
1. Aplicar em ordem as migrations locais pendentes (de `20261208100000` até `20261215193000`) após backup e ensaio em cópia.
2. Publicar a versão atualizada da Edge Function `manage-users` e configurar `ALLOWED_ORIGIN` com o domínio oficial de produção.
3. No painel **Authentication → Policies / Attack Protection** do Supabase hospedado:
   - Habilitar **Leaked Password Protection** (achado registrado nos advisors da Etapa `3.1`).
   - Configurar comprimento mínimo de senha para **8 caracteres** (alinhado à Edge Function e ao formulário).
   - Conferir rotação automática de refresh tokens e janela de expiração do JWT de acesso.

## Validação automatizada

- `npm test`: **105/105 testes aprovados** (13 cenários novos em `tests/auth-rbac.test.cjs` e `tests/auth-rbac-postgres.test.cjs` cobrindo `401` + retry, `restoreSession`, `signOut`, sincronização entre abas, revogação `42501`, `manage-users`, UI RBAC, paridade de `is_admin_role`, sanitização de permissões, ciclo de vida de admins, `financialAccounts` vs `stockLockDate` e integridade de ownership/privilégios).
- `npm run check:structure`: **57 módulos válidos, 55 conectados, 323 importações, 0 ciclos**.
- `npm run check:secrets`: **limpo** (zero ocorrências).
- Próxima etapa desbloqueada: **`4.1` — Camada de API Segura & Transporte Padronizado**.
