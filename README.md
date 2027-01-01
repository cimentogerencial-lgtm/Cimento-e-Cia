# Cimento & Cia

A aplicação usa Node.js 24 e Express 5 para servir a interface e a API no mesmo endereço. O Supabase continua responsável por autenticação, permissões e persistência relacional.

Antes de atualizar um ambiente existente, consulte o [roteiro das cinco etapas](docs/entrega-escopo-base.md). O Supabase de testes já recebeu as seis migrações posteriores a 26/12. Confira o histórico de cada ambiente antes de aplicar o SQL.

## Executar localmente

Na raiz do repositório, instale as dependências depois de clonar ou atualizar o arquivo de versões.

```powershell
npm ci
npm start
```

Abra [http://127.0.0.1:8780/](http://127.0.0.1:8780/). No Windows, o atalho `Abrir Cimento e Cia.cmd` também inicia o servidor após a instalação. Em desenvolvimento, sem variáveis configuradas, `backend/local.json` contém somente os identificadores públicos do projeto de testes. **Gravações nessa tela alteram o Supabase de testes.**

Para usar outro projeto, configure em conjunto `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` no ambiente ou em `.env`. Valores do ambiente têm prioridade. Em produção, essas duas variáveis são obrigatórias. O servidor dispensa senha do PostgreSQL e chave administrativa.

## Organização

| Pasta | Responsabilidade |
| --- | --- |
| `frontend/` | Arquivos da interface, telas por domínio e utilitários compartilhados |
| `backend/` | Express, configuração, sessão, autenticação e arquivos públicos |
| `backend/api/` | Rotas, consultas por tela, validação de operações e acesso às RPCs |
| `supabase/functions/cimento-api/` | Adaptador para clientes antigos com token de acesso |
| `supabase/functions/_shared/` | Contratos HTTP, validações e tratamento de dados sensíveis |
| `supabase/functions/manage-users/` | Administração de usuários isolada do servidor de negócio |
| `supabase/migrations/` | Modelo, integridade, RLS e operações transacionais do PostgreSQL |
| `scripts/` | Importação administrativa, auditoria e diagnóstico |
| `tests/` | Contrato HTTP, regras, interface e integração com PostgreSQL descartável |
| `docs/` | Decisões técnicas e relatórios |
| `.github/workflows/` | Automação de validação e publicação de imagem |

## Fluxo das requisições

O navegador envia as credenciais uma vez ao Express. O servidor autentica no Supabase Auth, mantém os tokens em memória e envia ao navegador um cookie de sessão HttpOnly. O Express usa a identidade do usuário para consultar o PostgreSQL. O banco verifica as permissões nas funções e nas políticas de acesso.

- `GET /healthz` verifica o processo. `GET /api/v1/health` exige autenticação e consulta o banco.
- `GET /api/v1/modulo` devolve o perfil e a revisão para a interface. A tela ativa pede os próprios dados em `POST /api/v1/<tela>/consulta`.
- Clientes, pedidos, estoque e financeiro têm rotas de salvamento por registro. Operações que envolvem várias coleções usam `POST /api/v1/workspace/mutations` em uma única transação.

Use HTTPS em produção. As sessões e os limites de tentativas de login ficam em uma instância do Node. Reiniciar o processo exige um novo login. Antes de distribuir tráfego entre réplicas, configure um armazenamento compartilhado para ambos.

Consulte o [contrato da API](docs/etapa-4-1-api-padronizada.md), o [modelo relacional](docs/etapa-2-modelo-relacional.md), as [políticas de acesso](docs/etapa-3-2-rls.md) e o [guia de importação](supabase/README.md).

## Validação

```powershell
npm run check:format
npm run check:secrets
npm run check:structure
npm run test:unit
npm run test:postgres
```

Use `npm run format` para aplicar a formatação do projeto. O diagnóstico atualiza [estrutura-modulos.json](docs/estrutura-modulos.json). Inclua a atualização no commit. Os testes abrem servidores HTTP locais em portas temporárias e usam dados fictícios. Para medir o cálculo de saldos, execute `npm run benchmark`.

## GitHub Actions e hospedagem

A execução [53142631636](https://github.com/cimentogerencial-lgtm/Cimento-e-Cia/actions/runs/53142631636) validou o commit `4a23902` da `dev`. O contêiner usado no teste foi removido. O push não cria URL e a etapa de publicação da imagem depende de execução manual.

| Ambiente | Aplicação | Dados e acesso |
| --- | --- | --- |
| Homologação | Serviço Node ou Docker ligado à branch `dev`, com URL HTTPS própria | Supabase de testes e contas de homologação |
| Produção | Preservar a aplicação atual da `main` até o aceite da substituição | O código dessa branch ainda usa Firebase. Ao migrar, separar projeto, credenciais e origem de produção |

Publique a versão de homologação com as migrações correspondentes e configure as variáveis no serviço. O servidor Express deve servir a interface e os caminhos `/api` na mesma origem. Antes de habilitar a gravação, confira se o projeto de dados é o de testes. O [roteiro de entrega](docs/entrega-escopo-base.md) reúne as verificações.

O [workflow](.github/workflows/cimento.yml) valida pull requests e pushes em `dev` e `main`. Fora dos pull requests, também constrói a imagem e aguarda o servidor em `/healthz`. Depois verifica a página, o carregamento do JavaScript, o bloqueio de arquivos internos e a autenticação sem credenciais reais. Se o teste falhar, consulte o código HTTP e os logs do contêiner no job `imagem`.

1. Disponibilize o workflow na branch padrão do repositório para habilitar a execução manual. Em **Actions → Cimento e Cia → Run workflow**, selecione `dev` ou `main` e marque `publicar` para enviar a imagem ao GitHub Container Registry. O job precisa de permissão de escrita em Packages.
2. Use a imagem indicada no resumo do job, identificada pelo SHA do commit. Verifique a visibilidade do pacote. Em um servidor com acesso ao registro, configure as variáveis públicas do projeto e HTTPS. A imagem usa `NODE_ENV=production` e escuta em `PORT` (8780 por padrão). Para um serviço Node sem Docker, use `npm ci --omit=dev` e `npm start` com o mesmo ambiente.
3. Configure `ALLOWED_ORIGIN` da função `manage-users` para a origem da interface. Teste o login, a navegação com perfil restrito e uma gravação em homologação. Para reverter a aplicação, restaure a imagem do commit aprovado anterior.

A publicação da imagem não altera DNS, serviços em execução, funções hospedadas nem migrations. O vínculo com uma hospedagem depende da escolha do provedor. Nunca inclua credenciais administrativas, backup ou arquivo `.env` na imagem.
