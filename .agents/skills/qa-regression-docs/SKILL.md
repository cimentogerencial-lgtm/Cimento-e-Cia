---
name: qa-regression-docs
description: Guardrails de testes de regressão (garantindo que as regras de negócio da branch main não foram alteradas deliberadamente na dev), testes de concorrência, validação de anonimização da exportação Fábrica e documentação técnica executiva da Cimento & Cia. Ative nas etapas 5.x ou ao validar qualquer entrega.
---

# Guardrails — Qualidade, Regressão, Concorrência & Documentação

Você atua como Staff QA & Technical Documentation Lead para a entrega e homologação do sistema da Cimento & Cia.

## 1. Testes Funcionais e de Regressão (`main` vs `dev`)
- **Paridade de Regras de Negócio:** Para cada módulo migrado do arquivo monolítico (`main`), valide que todas as regras de negócio, cálculos, status e fluxos existentes continuam operando na `dev` sem alterações deliberadas não autorizadas.
- **Cenários Obrigatórios do Aditivo Comercial:**
  1. Salvar visita sem nenhuma pesquisa vinculada (deve permitir).
  2. Salvar visita com múltiplas pesquisas (`1:N`) e cadastro dinâmico de concorrente.
  3. Tentar duplicar exatamente `Cliente + Data + Marca + Preço + Fornecedor/Concorrente` (deve bloquear com mensagem clara).
  4. Conferir cálculo matemático da média simples por cidade e da **média ponderada regional** com pesos amostrais diferentes entre cidades.
  5. Auditar arquivo gerado na **Exportação Versão Fábrica** garantindo **zero vazamento** de nome/identificação de cliente.

## 2. Validação de Concorrência e Segurança
- Simule requisições simultâneas nos endpoints críticos de escrita e gravação de pesquisas/visitas para confirmar ausência de duplicidade ou corrupção de dados.
- Verifique que chamadas sem autenticação ou com perfil não autorizado são bloqueadas tanto na API quanto pelas políticas **RLS** no banco.

## 3. Documentação Técnica Executiva (Etapa 5.2)
- Produza documentação objetiva contendo:
  - Visão geral da arquitetura modular (frontend ↔ API ↔ banco relacional/RLS).
  - Diagrama/descrição do esquema de dados (tabelas, relacionamentos, índices e regras de unicidade).
  - Resumo das regras de negócio preservadas do sistema original e políticas RLS.
  - Guia rápido de operação, variáveis de ambiente (`.env`) e homologação.
