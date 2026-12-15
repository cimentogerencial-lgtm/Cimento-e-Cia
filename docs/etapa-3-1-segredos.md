# Etapa 3.1 — Saneamento do frontend e gestão de segredos

Auditoria de 14/12/2026 sobre a branch `dev`, a partir de `07e1b33`.

## Situação

A implementação local está validada. A homologação operacional permanece pendente: foram encontrados padrões de senhas literais em versões antigas do Git, a reutilização dessas senhas não foi confirmada e o projeto `cimento-e-cia` estava `INACTIVE` no Supabase durante a consulta. Nenhum valor sensível foi incluído nos relatórios ou neste documento.

O mapa mantém `3.1` em validação até conferir os acessos atuais ou tratar as credenciais que tenham sido reutilizadas. Não foram alterados dados, perfis, senhas, políticas RLS ou configurações do projeto remoto nesta entrega.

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
- Histórico: 415 blobs examinados, com ocorrências do padrão de senha literal em 77 versões de `app.js`, `configuracoes/configuracoes.js` e `login/login.js`. Esses achados exigem avaliação; o relatório não reproduz os valores.
- A `main` e a `dev` atuais não contêm as senhas fixas identificadas nas versões antigas.
- A consulta aos acessos atuais não pôde ser concluída porque o projeto estava inativo. Não foram feitas tentativas de login com as senhas históricas.
- A auditoria por padrões é uma checagem reproduzível do código; ela não comprova a revogação de credenciais nem substitui a validação do ambiente implantado.

Os sete cenários em `tests/segredos.test.cjs` cobrem carregamento e precedência do ambiente, geração pública, bloqueio de chave administrativa no cliente, ocultação de segredos, auditoria, isolamento HTTP e respostas da Edge Function com transporte simulado. A suíte completa passou com **75/75 testes**, mantendo os testes de negócio e PostgreSQL das etapas anteriores. O inventário mantém **57 módulos, 55 conectados, 323 importações e zero ciclos**.

## Condição para homologar 3.1

Disponibilizar o projeto atual para conferir, sem expor hashes ou senhas, se os acessos ativos reutilizam os valores históricos. Havendo reutilização, definir e executar a troca/revogação com o responsável pelos acessos. Depois, registrar a evidência e atualizar `3.1` no mapa. As políticas RLS e a revisão completa das sessões/perfis continuam previstas em `3.2` e `3.3`.
