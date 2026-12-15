# Supabase do Cimento & Cia

O aplicativo usa Supabase Auth para login e chamadas RPC para consultar e gravar os dados. A chave em `supabase-config.js` é pública. As credenciais administrativas ficam no ambiente das Edge Functions.

## Estrutura

- `cimento_migration.lotes` preserva o snapshot bruto, sua assinatura e as contagens de origem. As tabelas temporárias de importação são removidas depois da validação.
- `cimento_app` contém as tabelas operacionais e os membros autorizados.
- `cimento_load` consulta as tabelas e monta os dados usados pelas telas. Depois da carga inicial, a revisão permite consultar apenas as coleções atualizadas.
- `cimento_save` recebe alterações por posição e atualiza apenas linhas com conteúdo diferente. Também aceita listas completas para compatibilidade. A gravação é transacional e exige a revisão lida pelo navegador. Um conflito preserva o rascunho local para revisão.
- `cimento_save_profiles` também exige a revisão atual e devolve a nova revisão. Chamadas antigas, sem revisão, são rejeitadas antes de alterar acessos. As telas enviam somente o usuário editado.
- `manage-users` valida o administrador e cria contas pelo Supabase Auth Admin API.

As tabelas são privadas e têm RLS ativada. As funções de banco conferem o vínculo da conta antes de permitir operações. Os membros compartilham os dados operacionais da empresa. A escrita exige as permissões das áreas envolvidas, e somente administradores gerenciam acessos.

Os rascunhos locais são separados por usuário e página em `shared/drafts.js`. A referência em `sessionStorage` permite recuperar o rascunho após recarregar a mesma aba. Cópias anteriores e rascunhos de revisões incompatíveis são preservados para revisão; não são mesclados automaticamente. Atualizar a lista de usuários não substitui dados operacionais nem avança sua revisão de leitura.

Contas sem nenhuma permissão aguardam liberação do administrador. Os schemas `auth`, `storage`, `realtime`, `extensions` e os demais schemas gerenciados pertencem ao Supabase.

## Configuração e credenciais

A URL e a chave `sb_publishable_...` identificam o projeto no navegador e podem ser publicadas. Gerar esse arquivo com variáveis do GitHub Actions permite escolher o ambiente durante o deploy. O conteúdo entregue ao navegador continua visível aos visitantes.

Senhas de banco, chaves `sb_secret_...`, `service_role` e tokens de administração ficam em variáveis do servidor ou nos Secrets do ambiente de deploy. Os arquivos `.env` locais são ignorados pelo Git. A função `manage-users` usa a credencial administrativa fornecida pelo ambiente do Supabase.

Os CLIs de importação e migração leem o `.env` da raiz automaticamente, preservando a prioridade das variáveis do processo. `npm run config:public` gera o arquivo do navegador com uma lista fixa de campos públicos; `npm run check:secrets` verifica o código sem exibir os valores detectados. Os erros administrativos e da função de cadastro ocultam credenciais. Consulte o [registro da etapa 3.1](../docs/etapa-3-1-segredos.md) para configuração, testes e pendências operacionais.

A [etapa 3.2](../docs/etapa-3-2-rls.md) acrescenta políticas RLS por operação nas 50 tabelas locais. As quatro RPCs operacionais passam a usar `cimento_api`, um papel interno sem login ou bypass de RLS, preservando revisões e locks. O acesso direto às tabelas continua privado. A migration inclui as políticas de perfis, os helpers de identidade/autorização e a proteção dos privilégios de objetos futuros; a documentação distingue a validação local da implantação remota pendente.

## Limites desta etapa

A carga inicial ainda transfere o estado operacional completo. Paginação e filtros SQL por tela demandam adaptar os fluxos que hoje consultam listas em memória. Os registros preservam os campos legados em JSONB, com índices de chave primária em `ordinal`. Índices por documento, data ou status devem acompanhar consultas SQL que usem esses campos.

## Recriar no projeto oficial

1. Aplique as migrações de preparação e importe um snapshot completo e verificado.
2. Aplique as migrações operacionais na ordem dos arquivos. A ativação usa o último lote importado e verifica sua integridade.
3. Publique a função `manage-users` com a configuração deste diretório.
4. Crie o primeiro usuário em **Authentication → Users** pelo painel do Supabase. Depois, no SQL Editor, vincule o e-mail escolhido à empresa usando a consulta abaixo.
5. Atualize a URL e a chave pública em `supabase-config.js` para o novo projeto.

```sql
select public.cimento_register_member(
  id, email, 'Administrador', 'Administrador', '{}'::jsonb
)
from auth.users
where email = 'SUBSTITUA_PELO_EMAIL_DO_ADMINISTRADOR';
```

As senhas e contas do provedor anterior não fazem parte da exportação dos dados. Os demais acessos devem ser criados na tela de Configurações.

O projeto de testes usa o snapshot recuperado de 27/10/2026. As credenciais de teste são definidas no Auth e não fazem parte das migrações.

## Verificações

Na raiz, com Node.js 24, execute `npm ci`, `npm test` e `npm run check:structure`. As dependências são apenas de desenvolvimento; o frontend continua estático.

`npm run test:postgres` cria um PostgreSQL 17.12 temporário, importa dados fictícios e aplica as migrações deste diretório. Testa conexões simultâneas de membros distintos, conflitos, permissões, atomicidade e consistência de leitura. Encerra o cluster e remove o diretório temporário ao final, sem acessar o projeto remoto. Também executa `supabase/tests/concorrencia.sql` nesse ambiente isolado.

`npm run test:unit` cobre arquitetura, sincronização, regras de negócio, saldos e interface com rede simulada. `npm run benchmark` mede o cálculo de saldos com dados fictícios.

O diagnóstico desta etapa está em `docs/etapa-1-diagnostico.md`.
