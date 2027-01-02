# Aditivo Pedidos Extras — Sistema Web de Pesquisa de Preços e Visitas (Cimento & Cia)

> **Dependência Base:** Integrado ao schema relacional (Etapa `2.1`), RLS/Auth (`3.2`/`3.3`) e camada de API (`4.1`) do Escopo Base, respeitando todas as regras de negócio existentes do sistema.

## 1. Grafo de Dependências (Mermaid)

```mermaid
flowchart TD
    classDef done fill:#1e4620,stroke:#4caf50,color:#ffffff;
    classDef pending fill:#1e293b,stroke:#64748b,color:#e2e8f0;

    E1["E.1 Gestão de Visitas, Histórico Unificado & Territórios"]:::done --> E2["E.2 Múltiplas Pesquisas 1:N & Cadastro Dinâmico de Concorrentes"]:::done
    E2 --> E3["E.3 Trava Antiduplicidade & Saneamento de Métricas"]:::done
    E3 --> E4["E.4 Inteligência Territorial & Médias Ponderadas"]:::done
    E4 --> E5["E.5 Motor de Exportação Dual (Interna vs. Fábrica Anonimizada)"]:::done
    E5 --> QA["5.1 Regressão, Concorrência e Sigilo da Exportação"]:::done
    QA --> Aceite["5.2 Documentação e Homologação Final"]:::pending
```

---

## 2. Matriz de Controle e Critérios de Aceite

| Etapa | Status | Módulo / Alvo | Critérios de Aceite Técnicos |
| :--- | :---: | :--- | :--- |
| **E.1** | `[x]` | Visitas & Territórios | • Permitir registro de visita comercial **desacoplado** de pesquisa de preço (atendimento/contato sem cotação vinculada).<br>• Exibir histórico cronológico unificado por cliente (visitas, vendedor responsável, anotações de campo e pesquisas).<br>• Vincular vendedores a cidades e regiões de atendimento (carteira/território).<br>• **Concluído:** Rotas `backend/routes/commercial.js` + `backend/api/commercial.js`, tela `frontend/comercial/*` (permissão `comercial` + abas Visitas/Histórico e Territórios), regras puras em `frontend/comercial/regras.js` e testes em `tests/comercial.test.cjs` + `tests/comercial-postgres.test.cjs`. |
| **E.2** | `[x]` | Pesquisas 1:N & Concorrentes | • Permitir lançar **1 para N** pesquisas de preço (múltiplos produtos, marcas e concorrentes) dentro de uma mesma visita.<br>• Estruturar metadados obrigatórios/facultativos: produto, marca, fornecedor/concorrente, preço coletado, modalidade de compra (CIF/FOB/retira/etc.), tipo de frete/transporte, praça e observações.<br>• Permitir cadastro rápido/dinâmico de novos concorrentes/fornecedores direto na tela da pesquisa sem perder o preenchimento atual.<br>• **Concluído:** Migration `20270102140000_comercial_concorrentes.sql` (`cimento_core.cadastrar_concorrente` normalizado por caixa/espaços), endpoint `POST /api/v1/comercial/concorrentes`, painel dinâmico 1:N + cadastro rápido de concorrente sem perda de rascunho em `frontend/comercial/*` e testes em `tests/comercial.test.cjs` + `tests/comercial-postgres.test.cjs`. |
| **E.3** | `[x]` | Antiduplicidade Backend | • Implementar trava impeditiva no backend e constraint/índice no banco barrando registros idênticos pela chave composta: **`Cliente + Data + Marca + Preço + Fornecedor/Concorrente`**.<br>• Garantir que registros bloqueados ou invalidados não distorçam contagens amostrais nem médias.<br>• **Concluído:** Pré-validação 5-tupla em `backend/api/commercial.js` (`409 DUPLICATE_QUOTE`) + índice único `ux_pesquisas_preco_antiduplicidade`, migration `20270102141000_comercial_antiduplicidade.sql` (`invalidar_pesquisa` + RLS de atualização), validação em `frontend/comercial/regras.js` e testes de duplicidade/concorrência/invalidação em `tests/comercial.test.cjs` e `tests/comercial-postgres.test.cjs`. |
| **E.4** | `[x]` | Inteligência & Médias | • Agrupar cidades em **Regiões de Preço** configuráveis (ex.: Lavras, Divinópolis, Formiga).<br>• Calcular automaticamente preço médio simples e volume amostral por **cidade**.<br>• Calcular **preço médio ponderado regional** considerando o peso amostral das coletas de cada praça.<br>• Disponibilizar tela analítica com filtros por período/data, vendedor, praça/região, marca e produto antes da exportação.<br>• **Concluído:** Aba `Inteligência & Médias` em `frontend/comercial/*` com KPIs, tabelas de médias ponderadas regionais e médias simples por cidade, filtros completos com descarte de requisições obsoletas, cálculo puro em `frontend/comercial/regras.js` e testes em `tests/comercial.test.cjs` + `tests/comercial-postgres.test.cjs`. |
| **E.5** | `[x]` | Exportação Dual (XLSX/CSV) | • Gerar arquivos compatíveis com Microsoft Excel e Google Planilhas.<br>• **Versão Interna (Auditoria):** Exportação completa contendo todos os campos, inclusive identificação nominal dos clientes pesquisados.<br>• **Versão Fábrica (Anonimizada):** Exportação comercial com médias e inteligência de preços **suprimindo obrigatoriamente** nome, CNPJ/CPF e qualquer dado identificador dos clientes.<br>• **Concluído:** Endpoint `POST /api/v1/comercial/exportacao` com allowlist estrita no backend para o modo `fabrica`, geradores Excel (`.xls`) e CSV UTF-8 BOM (`.csv`) em `frontend/comercial/regras.js` e `frontend/relatorios/exportacao.js`, botões duais na aba `Inteligência & Médias` e auditoria automatizada de zero vazamento de cliente (`91/91` unitários + `89/89` PostgreSQL 17). |
