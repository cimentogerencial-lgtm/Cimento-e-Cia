# Etapa 1 — diagnóstico técnico, código e refatoração

Revisão de 01/12/2026, no repositório e no projeto Supabase `cimento-e-cia` (`otwtmixfkukoobxhfatn`). As alterações do navegador estão no código local; a migração de concorrência foi aplicada ao projeto de testes. A publicação do frontend não foi realizada nesta revisão.

## Diagnóstico estrutural inicial

A separação inicial por área já existia. O sistema é uma aplicação JavaScript com módulos ES, HTML e CSS por tela, sem compilação ou dependências de execução instaladas por npm. O navegador acessa Auth, RPCs PostgREST e a Edge Function de gestão de usuários por `shared/supabase-client.js`.

O levantamento automático em `estrutura-modulos.json` lista todos os 30 arquivos JavaScript, suas importações, tamanho, linhas e referências às propriedades do estado. São 28 módulos conectados por importações estáticas a `app.js` e 212 importações no total. `startup.js` e `supabase-config.js` são pontos de entrada separados. Esse levantamento não acompanha URLs montadas dinamicamente nem propriedades de estado acessadas por índices variáveis.

```mermaid
flowchart LR
  A[index.html e startup.js] --> B[app.js carrega HTML e registra eventos]
  B --> C[Telas por área]
  C --> D[Estado operacional em memória]
  D --> E[sync.js captura mudanças]
  E --> F[change-set.js gera listas ou patches]
  E --> G[drafts.js preserva rascunhos por página]
  F --> H[Cliente HTTP autenticado]
  H --> I[RPCs públicas]
  I --> J[Funções privadas: membro, permissões, revisão e transação]
  J --> K[Tabelas cimento_app]
  K --> L[Leitura inicial ou incremental]
  L --> D
  D --> M[navigation.js atualiza a tela ativa]
```

| Fluxo                        | Módulos principais                                                                                           | Dados e efeitos                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inicialização e navegação    | `app.js`, `startup.js`, `shared/navigation.js`                                                               | Carrega fragmentos HTML, registra eventos e renderiza a área ativa e opções comuns.                                                                |
| Login e sessão               | `login/login.js`, `shared/supabase-client.js`, `shared/users.js`                                             | Autentica, renova token, consulta perfil e aplica permissões de navegação.                                                                         |
| Clientes e regras comerciais | `clientes/clientes.js`, `configuracoes/configuracoes.js`, `shared/payments.js`                               | Cadastros, vendedor/cidade, formas, prazos e regras de pagamento usados no pedido.                                                                 |
| Produtos e estoque           | `produtos/produtos.js`, `estoque/estoque.js`, `estoque/movimentacoes.js`                                     | Produtos, saldos por local, entradas, ajustes, transferências, movimentos e trava por data. A tela recalcula saldos pelo histórico.                |
| Notas e distribuição         | `notas/notas.js`, `estoque/distribuicao.js`                                                                  | Notas geram entradas; alocações destinam quantidades ao estoque ou a pedidos de carga direta e mantêm vínculos.                                    |
| Emissão e edição de pedidos  | `pedidos/formulario.js`, `pedidos/pedidos.js`                                                                | Cliente, itens, quantidade, preço, frete, origem, parcelas e vínculos com entradas/notas; cancelamento e exclusões ajustam registros relacionados. |
| Entrega e logística          | `dashboard/dashboard.js`, `logistica/logistica.js`, `estoque/estoque.js`                                     | Motorista, programação, status e baixa de estoque na entrega de pedidos comuns.                                                                    |
| Financeiro                   | `financeiro/financeiro.js`, `shared/payments.js`                                                             | Recebíveis, parcelas, baixas e contas; pedidos com baixa financeira têm restrições de edição.                                                      |
| Fretes e relatórios          | `fretes/fretes.js`, `relatorios/relatorios.js`, `relatorios/exportacao.js`                                   | Tarifas, agregações de vendas/média ponderada e exportação `.xls` em HTML.                                                                         |
| Gestão de acessos            | `configuracoes/configuracoes.js`, `login/login.js`, `supabase/functions/manage-users/index.ts`               | Criação no Auth com vínculo de membro e compensação em caso de falha; edição de perfil/permissões exige administrador no servidor.                 |
| Migração histórica           | `scripts/preparar-exportacao-firestore.cjs`, `scripts/importar-snapshot-supabase.cjs`, `supabase/migrations` | Preparação, integridade e importação do snapshot; não participam da navegação normal.                                                              |

As quinze coleções operacionais correspondem a clientes, produtos, pedidos, entradas de estoque, movimentações, notas fiscais, recebíveis, contas financeiras, fretes, motoristas, vendedores, cidades/vendedores, formas de pagamento, prazos e regras de pagamento. Campos auxiliares ficam em `workspace.extra`; membros ficam em `members`.

### Gargalos e limites encontrados

- A carga inicial ainda transfere o estado inteiro. As estimativas do banco consultado incluíam 3.261 clientes, 3.047 pedidos, 3.894 recebíveis, 3.207 movimentos e 1.160 entradas. São estimativas de estatísticas, não uma reconciliação contábil das contagens.
- Há um grupo de dependências circulares envolvendo 21 módulos de tela, estado, navegação e sincronização. A ligação de todos os módulos passa, mas a separação por pastas ainda não representa isolamento completo de regras de negócio. O mapa registra exatamente os participantes.
- `estoque/distribuicao.js`, `pedidos/formulario.js` e `relatorios/relatorios.js` continuam concentrando regras e apresentação. A próxima refatoração estrutural deve extrair serviços de distribuição, emissão e consultas, com cenários de negócio cobrindo o comportamento antes de trocar interfaces entre áreas.
- Filtros, agregações e buscas usam listas em memória e várias varreduras `find`/`filter`. Não foi medido tempo de resposta em uso real; estes são gargalos potenciais identificados no código. Paginação e consultas por tela devem preceder índices adicionais por documento/data/status.
- A revisão global evita sobrescrita silenciosa, mas também rejeita alterações de áreas distintas quando partem de uma revisão antiga. Mescla automática e revisão por entidade exigem outra estratégia de persistência; não são oferecidas pelo modelo atual baseado em posições.
- Rascunhos incompatíveis e cópias de páginas anteriores permanecem no armazenamento local para revisão técnica. Ainda não há uma tela de comparação, recuperação e limpeza dessas cópias. A recuperação automática usa a referência da mesma aba em `sessionStorage`; limpar esse armazenamento remove essa referência.

## Modularização do código

Confirmados os módulos por área e os compartilhados de formatação, DOM, usuários, pagamentos, estado, navegação e sincronização já existentes.

Nesta revisão, o armazenamento de rascunhos foi isolado em `shared/drafts.js`, e a geração/download do arquivo de relatórios saiu de `relatorios/relatorios.js` para `relatorios/exportacao.js`. A captura de mudanças usada tanto no cache quanto na gravação passou a ter implementação única em `shared/change-set.js`.

Isso amplia a divisão funcional existente. O acoplamento circular descrito acima continua sendo uma pendência de arquitetura, não deve ser tratado como eliminado por esta entrega.

## Higienização de código duplicado e inativo

Removidas as funções sem referências `repairPendingOrderStockPostings`, `normalizeDirectLoadDeliveries`, `migrateLegacyEntryAllocations` e `syncCurrentSessionPermissions`, além dos imports que ficaram sem uso. As três primeiras eram reparos antigos de estoque que já não eram executados; removê-las não aplica novos reparos aos registros.

Removida a lista fixa de seis usuários legados na inicialização. Os acessos continuam vindo dos membros autenticados do Supabase. Os scripts de importação e as migrações históricas foram preservados por serem necessários à reconstrução e auditoria da base.

A captura duplicada de alterações foi consolidada. A revisão não demonstrou ausência de toda duplicação semântica de regras entre telas; esse trabalho deve acompanhar a extração dos serviços de negócio.

## Resolução e contenção de concorrência

Proteções já existentes e confirmadas: transação com trava de `workspace`, revisão esperada antes de gravar coleções, leitura protegida da revisão/estado, patches por posição, polling incremental, captura imutável do payload e rascunho em conflito.

Correções implementadas:

1. Respostas de gravações de uma sessão encerrada não alteram estado, cache, mensagens ou controle de uma nova gravação.
2. Quem aguarda salvar, inclusive logout, só recebe sucesso depois das edições feitas durante a requisição também serem confirmadas.
3. Rascunhos usam uma chave própria por página e usuário. Confirmar uma aba não apaga o rascunho de outra.
4. Atualizar acessos consulta e aplica somente os perfis no navegador, preservando edições operacionais e sua revisão de leitura. Criar um usuário não reinicializa mais todo o estado.
5. Escritas de perfil e operacionais não são enviadas simultaneamente pela mesma página. A gestão de acessos envia somente o usuário editado e bloqueia cliques concorrentes nesse fluxo.
6. A RPC de perfis exige revisão esperada e devolve a nova revisão. Outro administrador com dados antigos recebe conflito, inclusive se usar um cliente anterior sem o novo parâmetro.
7. A RPC operacional usa `IS DISTINCT FROM`: uma revisão nula também é rejeitada. A comparação anterior com `<>` não rejeitava `NULL`.
8. Renovação de token de uma sessão antiga não substitui nem encerra um login posterior.
9. Falha ao limpar o cache depois de confirmação remota não transforma uma gravação concluída em falha.

A migração `20261202003131_proteger_revisao_acessos_e_gravacoes.sql` foi aplicada ao projeto identificado acima. O frontend atualizado deve ser publicado junto com essa versão; abas antigas precisam ser recarregadas para editar acessos.

## Validação e observações do banco

- Treze testes automatizados de concorrência e patches passaram em Node.js 24, com rede, armazenamento e atrasos controlados.
- O diagnóstico validou sintaxe e ligação dos imports/exports dos módulos da aplicação, sem executar os fluxos de tela.
- A página inicial e os módulos de rascunhos, mudanças, sincronização e relatórios responderam HTTP 200 com os tipos de conteúdo corretos no servidor local existente, na porta 8780.
- Os testes SQL passaram no banco como `authenticated`, usando um administrador ativo e transação com rollback: revisão nula, gravação válida, revisão operacional antiga, cliente antigo de perfis, revisão de perfis antiga, atualização válida de perfis e leitura incremental. As alterações desses testes foram revertidas; a revisão operacional permaneceu em 17.
- As tabelas dos schemas da aplicação e migração consultadas têm RLS habilitada. Os avisos informativos de ausência de policies correspondem ao desenho privado com acesso via RPCs autorizadas. Não foram criadas policies liberando acesso direto para silenciar esses avisos. [Referência do advisor](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy).
- O advisor de saúde não retornou alertas. O de performance informou apenas `workspace_source_batch_idx` sem uso registrado; não há evidência suficiente para removê-lo em um ambiente recém-migrado.
- Permanece o aviso anterior de proteção contra senhas vazadas desabilitada no Auth. É uma configuração de autenticação separada desta refatoração. [Referência do Supabase](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
- Não foram executados testes completos de emissão, distribuição, entrega e baixa financeira pela interface com vários usuários reais. Os testes de regressão aqui validam os mecanismos técnicos descritos, e não substituem a homologação operacional.

Para repetir as verificações locais:

```powershell
node --experimental-vm-modules --test tests/concorrencia.test.cjs
node --experimental-vm-modules scripts/diagnosticar-estrutura.cjs
```

Os testes do banco estão em `supabase/tests/concorrencia.sql`. O inventário de dependências pode ser regenerado pelo segundo comando.
