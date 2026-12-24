# Cimento & Cia

Aplicação estática de gestão, com autenticação e persistência no Supabase.

## Abrir o sistema

No Windows, execute `Abrir Cimento e Cia.cmd`. Também é possível iniciar o servidor com `node scripts/servidor-local.cjs` e acessar `http://127.0.0.1:8780/`.

O frontend não exige instalação de pacotes npm. A configuração pública está em `supabase-config.js`; a estrutura do banco e as migrações estão documentadas em [supabase/README.md](supabase/README.md).

## Verificar alterações

Com Node.js 24:

```powershell
npm ci
npm test
npm run check:structure
```

- `npm run test:unit`: regras de negócio, arquitetura, sincronização e interface com rede simulada.
- `npm run test:postgres`: concorrência, paridade e preservação dos dados legados em PostgreSQL local descartável, com dados fictícios e todas as migrações. Não usa o banco remoto.
- `npm run benchmark`: medição do cálculo de saldos com volume fictício semelhante ao migrado.
- `npm run check:secrets`: auditoria de credenciais no código, com relatório sem os valores encontrados. Use `-- --historico` para incluir versões antigas.
- `npm run config:public`: gera a configuração pública do Supabase usando somente as variáveis permitidas do ambiente/`.env`.

Os testes e o importador administrativo usam as dependências npm. O banco temporário é encerrado e removido ao terminar.

O [diagnóstico da etapa 1](docs/etapa-1-diagnostico.md) descreve a arquitetura, os ajustes, a validação e os limites atuais. O [inventário de módulos](docs/estrutura-modulos.json) é regenerado por `npm run check:structure`, que rejeita dependências circulares.

O [guia de carga do Supabase](supabase/README.md) descreve a preparação do ZIP, as migrations e as verificações da base oficial. A aplicação usa a [API relacional](docs/etapa-4-1-api-padronizada.md) e o [controle de acesso](docs/etapa-3-3-auth-rbac.md).

A [etapa 3.1](docs/etapa-3-1-segredos.md) documenta a separação de segredos, a leitura de `.env`, a geração pública e a conferência que descartou a reutilização das senhas históricas nos acessos atuais do projeto.

A [etapa 3.2](docs/etapa-3-2-rls.md) documenta as políticas por operação, a matriz de acesso preservada, o executor das RPCs sujeito a RLS e o procedimento de implantação. Os testes de RLS fazem parte de `npm test` e `npm run test:postgres`.
