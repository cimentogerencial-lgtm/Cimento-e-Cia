# Autenticação, sessão e perfis

## Ciclo da sessão

O formulário envia e-mail e senha ao Express na mesma origem. O servidor consulta o Supabase Auth e mantém os tokens de acesso e renovação em memória. A resposta para a interface contém o identificador do usuário e uma marca pública da sessão. O cookie contém uma chave aleatória, tem `HttpOnly` e `SameSite=Strict` e, em produção, usa `Secure` e o prefixo `__Host-`. Publique atrás de HTTPS.

- O login aceita até dez tentativas por e-mail e sessenta por IP em um minuto. Em ambientes com proxy, verifique o endereço observado pelo Node antes de liberar o serviço.
- A sessão dura até oito horas e expira após uma hora sem atividade. A verificação automática de revisão envia `X-Cimento-Poll: 1` e não renova o prazo de inatividade.
- Requisições simultâneas da mesma sessão compartilham a renovação do token. A API valida a identidade no Auth e envia o token do usuário às funções do banco.
- O logout remove a sessão local antes de solicitar a revogação remota. Se o Auth estiver indisponível, a resposta informa `revoked: false`.
- O processo mantém até 2.000 sessões. Reiniciar o serviço exige novo login. Múltiplas réplicas precisam compartilhar o armazenamento de sessões e dos contadores de tentativas.

## Navegador

O cliente em `frontend/shared/http.js` envia `X-Cimento` no fluxo de autenticação e `X-Session-Tag` nas requisições autenticadas. O servidor compara a marca com a sessão do cookie e rejeita requisições de outras origens sinalizadas pelo navegador.

A marca pública em `localStorage` sincroniza a troca de conta e a saída entre abas. A restauração remove o antigo registro de autenticação local. Rascunhos novos usam `sessionStorage`. O código de recuperação continua reconhecendo rascunhos antigos.

## Perfis

A interface consulta o vínculo do usuário e as permissões ao iniciar. Um perfil inativo perde acesso aos dados. As [políticas do banco](etapa-3-2-rls.md) autorizam as leituras por domínio e as gravações por grupo. O cadastro de usuários passa por `POST /api/v1/usuarios` e pela função `manage-users`, que confere o administrador antes de usar a chave privilegiada. A edição de perfis exige uma revisão válida.

## Conferência

Rode `npm run test:unit` para verificar o fluxo HTTP com Auth simulado e `npm run test:postgres` para verificar permissões no PostgreSQL local. Em homologação, teste o login por HTTPS, a troca de conta entre abas e a revogação de acesso durante uma sessão. A proteção contra senhas vazadas é uma configuração separada do Supabase Auth e continuava desativada no projeto de testes em 01/01/2027. O plano Free da organização não inclui a [proteção nativa](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
