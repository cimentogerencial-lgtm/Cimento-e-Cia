# Etapa 3.1 — Saneamento do frontend e gestão de segredos

Auditoria de 14/12/2026 sobre a branch `dev`, a partir de `07e1b33`.

## Situação

A implementação e a validação da etapa 3.1 estão concluídas. Após autorização do responsável, o projeto `cimento-e-cia` foi reativado pela conexão Supabase e alcançou `ACTIVE_HEALTHY`. A comparação das três senhas históricas distintas com a única conta atual com senha não encontrou reutilização. Nenhum valor sensível foi incluído nos relatórios ou neste documento.

O mapa marca `3.1` como concluída e mantém `3.2` e `3.3` pendentes. A única ação operacional no projeto foi a reativação autorizada; a conferência utilizou consultas de leitura. Os testes preservam os cálculos, transações, sessões e perfis vigentes. O código desta entrega está preparado para implantação.

## Base que já existia

- `.env` e `.env.*` ignorados pelo Git, com exceção de `.env.example`.
- Configuração do navegador contendo somente URL e chave pública do Supabase.
- Credencial administrativa lida por `Deno.env` na função `manage-users`.
- Servidor local com lista explícita de arquivos e pastas públicos.

## Complementos implementados

| Área                    | Entrega                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scripts administrativos | `scripts/lib/environment.cjs` lê o `.env` da raiz com o parser nativo do Node.js. Variáveis já definidas no processo têm prioridade. A leitura ocorre na execução dos CLIs de importação/migração, sem alterar seus cálculos ou transações.                                                                   |
| Configuração pública    | `npm run config:public` gera `supabase-config.js` com uma lista fixa de três campos: `enabled`, `url`, `publishableKey`. O gerador aceita chave publishable ou anon legada e rejeita credenciais administrativas, placeholders e URLs contendo credenciais. Um erro de validação preserva o arquivo anterior. |
| Navegador               | O cliente bloqueia chaves `sb_secret_...` e JWTs administrativos antes de enviar requisições. Sessões e regras de negócio permanecem com o mesmo contrato.                                                                                                                                                    |
| Mensagens de erro       | Senhas, tokens, chaves administrativas e URLs de banco são ocultados nos erros dos CLIs. A Edge Function também oculta os valores de sua credencial, do token da requisição e da senha enviada pelo usuário.                                                                                                  |
| Auditoria repetível     | `npm run check:secrets` examina arquivos versionados e arquivos novos não ignorados. O relatório informa somente tipo, arquivo e linha. `--historico` inclui blobs do histórico e retorna falha quando encontra ocorrências.                                                                                  |
| Servidor local          | Testes HTTP confirmam que `.env`, metadados Git e código administrativo não são servidos. As respostas de arquivos públicos recebem `X-Content-Type-Options: nosniff`.                                                                                                                                        |

A classificação de chaves segue a [documentação do Supabase](https://supabase.com/docs/guides/getting-started/api-keys): a URL e a chave pública identificam o projeto; credenciais administrativas ficam no servidor. O arquivo público nunca deve receber o conteúdo completo de `process.env`.

## Configuração e operação

Use Node.js 24 ou superior. Se ainda não existir `.env` na raiz:

```powershell
if (-not (Test-Path -LiteralPath .env)) {
  Copy-Item -LiteralPath .env.example -Destination .env
}
```

Preencha o arquivo localmente. Para publicar a configuração do navegador, informe `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` e execute:

```powershell
npm run config:public
npm run check:secrets
```

Os CLIs de importação e migração carregam o `.env` da raiz automaticamente. Credenciais definidas pelo ambiente do servidor/deploy continuam tendo prioridade. O servidor estático não carrega nem publica esse arquivo.

No Supabase hospedado, a função utiliza as variáveis disponibilizadas ao runtime para URL e credencial de serviço. `ALLOWED_ORIGIN` pode ser configurada no ambiente da função conforme o domínio da aplicação. A configuração do runtime segue o [guia de variáveis das Edge Functions](https://supabase.com/docs/guides/functions/secrets).

## Evidências e limites da auditoria

- Varredura do código atual: nenhuma ocorrência de credencial sensível pelos padrões implementados.
- Auditoria inicial do histórico, na base `07e1b33`: 415 blobs examinados, com ocorrências do padrão de senha literal em 77 versões de `app.js`, `configuracoes/configuracoes.js` e `login/login.js`. As ocorrências correspondem a três senhas distintas; o relatório não reproduz os valores.
- A `main` e a `dev` atuais não contêm as senhas fixas identificadas nas versões antigas.
- A primeira consulta encontrou o projeto inativo. Após a reativação autorizada, a comparação foi executada no banco com `extensions.crypt`, retornando somente contagens. Não foram feitas tentativas de login com as senhas históricas.
- A auditoria por padrões é uma checagem reproduzível do código; ela não comprova a revogação de credenciais nem substitui a validação do ambiente implantado.

Os sete cenários em `tests/segredos.test.cjs` cobrem carregamento e precedência do ambiente, geração pública, bloqueio de chave administrativa no cliente, ocultação de segredos, auditoria, isolamento HTTP e respostas da Edge Function com transporte simulado, incluindo cadastro administrativo e recusa de outros perfis. A suíte completa passou com **75/75 testes**, mantendo os testes de negócio e PostgreSQL das etapas anteriores. O inventário mantém **57 módulos, 55 conectados, 323 importações e zero ciclos**.

## Conferência operacional de 14/12/2026

| Verificação                                    | Resultado |
| ---------------------------------------------- | --------: |
| Senhas históricas distintas comparadas         |         3 |
| Contas Auth atuais                             |         1 |
| Contas com senha e hash bcrypt suportado       |         1 |
| Vínculos ativos da aplicação conferidos        |         1 |
| Contas com senha não suportada pela comparação |         0 |
| Contas reutilizando uma das senhas históricas  |         0 |

A cobertura inclui todas as contas atuais com senha deste projeto na data da consulta. Essa conferência não avalia contas de outros serviços. O histórico permanece disponível para auditoria; a ausência de reutilização foi comprovada no projeto atual.

Os advisors do Supabase concluíram as checagens de segurança, desempenho e saúde. Foram registrados os seguintes pontos para continuidade:

| Achado                                                                                    | Encaminhamento                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 18 tabelas com RLS habilitada sem políticas diretas (`cimento_app` e `cimento_migration`) | Conferir o uso por RPCs e definir as políticas por operação/perfil na etapa **3.2**. [Referência do linter](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy). |
| Proteção contra senhas vazadas desabilitada                                               | Avaliar a configuração de Auth na etapa **3.3**. [Guia de segurança de senhas](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).               |
| Índice `workspace_source_batch_idx` sem uso registrado                                    | Avaliar estatísticas com carga representativa no acompanhamento de desempenho. [Referência do linter](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).                |

As etapas 3.2 e 3.3 continuam pendentes. A implantação das alterações desta entrega e a adoção remota do `cimento_core` devem seguir o procedimento de implantação do projeto.
