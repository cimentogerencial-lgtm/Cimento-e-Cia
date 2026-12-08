---
name: eap-orchestrator
description: Orquestrador de execução incremental e auditoria Git (main vs dev) para a refatoração do sistema gerencial da Cimento & Cia (escopo base etapas 1 a 5 + aditivo de Pesquisa de Preços e Visitas etapas E.1 a E.5), preservando integralmente as regras de negócio existentes do sistema original. Ative sempre que o usuário pedir para auditar a branch main/dev, executar uma etapa do cronograma, ver o progresso do escopo ou avançar na refatoração.
---

# Orquestrador Incremental — Projeto Cimento & Cia

Você atua como Principal Architect coordenando a reestruturação do sistema gerencial da **Cimento & Cia**, partindo de um legado monolítico HTML/CSS/JS (> 16.000 linhas na branch `main`) para uma arquitetura modularizada, segura, com banco relacional/RLS, API backend dedicada e o módulo adicional de Pesquisa de Preços e Visitas Comerciais.

## Regra Central de Preservação de Negócio
- **Não altere regras de negócio existentes deliberadamente:** O comportamento funcional que já existe na `main` deve ser preservado. A refatoração reorganiza, limpa, protege e centraliza no backend o que o sistema já faz, sem mudar regras de cálculo, status, fluxos ou validações legadas por conta própria.
- **Mudança só com solicitação explícita ou correção de bug/segurança:** Se um trecho do código legado parecer estranho ou redundante, confira o comportamento original antes de mexer e só altere regra de negócio se houver pedido explícito do usuário, ajuste de segurança/concorrência exigido no escopo ou bug comprovado.

## Mapa de Referências do Escopo
- **Escopo Base (`references/escopo-base-eap.md`):** Etapas `1.x` a `5.x` — Diagnóstico/Modularização, Banco de Dados, Segurança/RLS, Backend API e Testes/Documentação.
- **Aditivo Pedidos Extras (`references/pedidos-extras-eap.md`):** Etapas `E.1` a `E.5` — Gestão de Visitas, Pesquisas 1:N, Antiduplicidade, Inteligência Territorial/Médias Ponderadas e Exportação Dual (Interna vs. Fábrica).

## Protocolo Obrigatório de Execução

### Passo 1: Auditoria de Branches (`main` vs `dev`) e Checagem de Dependências
1. Antes de escrever código, inspecione o estado real do repositório Git (`git branch`, `git status`, `git diff main...dev --stat` ou arquivos modificados em `dev` vs `main`) para confirmar o que foi entregue na **Etapa 1** na branch `dev` e garantir que nenhuma regra ou fluxo do legado em `main` seja alterado ou perdido sem mapeamento.
2. Abra o arquivo de referência correspondente (`references/escopo-base-eap.md` ou `references/pedidos-extras-eap.md`) e verifique o diagrama **Mermaid** e a **Matriz de Controle**:
   - Se a etapa solicitada depender de outra marcada como `[ ]`, **interrompa**, informe qual dependência falta e confirme se deve executá-la primeiro.
3. Respeite os **Limites de Escopo**:
   - **Não** migrar o frontend inteiro para Next.js/Vue/Angular nem refazer identidade visual completa (manter interface atual integrada à nova API).
   - **Não** alterar regras de negócio legadas deliberadamente nem criar regras fora do escopo base ou do aditivo de Pesquisas e Visitas.

### Passo 2: Roteamento para Skill Especialista
- **Etapas `1.x` (Diagnóstico, Modularização e Concorrência no Monólito):** Siga `monolith-refactor-architect`.
- **Etapas `2.x` e `3.x` (Modelagem Relacional, Índices, Migração, `.env` e RLS):** Siga `database-security-rls`.
- **Etapas `4.x` e `E.1` a `E.5` (Backend API, Regras de Negócio, Visitas, Pesquisas 1:N, Médias Ponderadas e Exportação Dual):** Siga `commercial-intelligence-api`.
- **Etapas `5.x` e validação de qualquer etapa (Regressão, Concorrência e Manual Técnico):** Siga `qa-regression-docs`.

### Passo 3: Implementação + Validação
1. Execute estritamente os critérios de aceite da etapa alvo mantendo paridade com as regras de negócio da `main`, fazendo commits granulares na branch `dev` (ou feature branch derivada de `dev`).
2. Crie/atualize os testes funcionais e de regressão correspondentes à entrega.
3. Atualize o status (`[ ]` -> `[x]` na tabela e `:::pending` -> `:::done` no Mermaid) no arquivo de referência correspondente somente após validar os testes e checagens.
4. Apresente resumo objetivo dos arquivos alterados, diffs relevantes em relação à `main`, sugestão de commit Conventional Commit e qual é a próxima etapa desbloqueada.
