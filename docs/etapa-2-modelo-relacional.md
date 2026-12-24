# Etapa 2 — Modelo Relacional, Índices, Queries Parametrizadas e Migração Legada

## 1. Visão Geral da Arquitetura de Dados

O schema `cimento_core` é a fonte dos dados operacionais. O schema `cimento_app` mantém a revisão, os membros autorizados e os perfis importados para conferência. A API monta a resposta do navegador a partir das tabelas relacionais.

### Guardrails Aplicados

- **Integridade referencial explícita:** 33 tabelas normalizadas com `PK`, `created_at`, `updated_at` (mantido via trigger `BEFORE UPDATE`), chaves estrangeiras (`REFERENCES`) com política `ON DELETE` consciente (`RESTRICT` em entidades históricas/financeiras, `CASCADE` em itens 1:N dependentes, `SET NULL` em metadados opcionais) e constraints `NOT NULL`, `CHECK` e `UNIQUE`.
- **Precisão numérica estrita:** `NUMERIC(14,4)` para quantidades, preços unitários, preços coletados e volumes amostrais; `NUMERIC(12,2)` para totais monetários, parcelas, fretes e saldos financeiros. **Zero colunas `FLOAT`/`REAL`/`DOUBLE PRECISION`**.
- **Segurança por padrão:** `ENABLE ROW LEVEL SECURITY` ativado em 100% das tabelas do schema `cimento_core` e privilégios revogados de `public`, `anon` e `authenticated`.
- **Antiduplicidade Comercial (Aditivo E.3):** Índice único parcial `ux_pesquisas_preco_antiduplicidade` impondo unicidade em `(cliente_id, data_pesquisa, marca_id, preco_coletado, concorrente_id) WHERE status_validacao = 'valida'`.

---

## 2. Diagrama Entidade-Relacionamento (`cimento_core`)

```mermaid
erDiagram
    REGIOES_PRECO ||--o{ CIDADES : agrupa
    CIDADES ||--o{ CLIENTES : localiza
    CIDADES ||--o{ TABELAS_FRETE : precifica
    VENDEDORES ||--o{ VENDEDOR_CIDADES : atende
    CIDADES ||--o{ VENDEDOR_CIDADES : pertence
    VENDEDORES ||--o{ VENDEDOR_REGIOES : cobre
    REGIOES_PRECO ||--o{ VENDEDOR_REGIOES : vincula
    VENDEDORES ||--o{ CLIENTES : gerencia

    MARCAS ||--o{ PRODUTOS : fabrica
    PRODUTOS ||--o{ ESTOQUE_SALDOS : possui
    UNIDADES_ESTOQUE ||--o{ ESTOQUE_SALDOS : armazena
    CLIENTES ||--o{ CLIENTE_ULTIMOS_PRECOS : registra
    PRODUTOS ||--o{ CLIENTE_ULTIMOS_PRECOS : referencia

    NOTAS_FISCAIS ||--o{ ENTRADAS_ESTOQUE : origina
    PRODUTOS ||--o{ ENTRADAS_ESTOQUE : entra
    UNIDADES_ESTOQUE ||--o{ ENTRADAS_ESTOQUE : recebe
    ENTRADAS_ESTOQUE ||--o{ ALOCACOES_ENTRADA : distribui

    CLIENTES ||--o{ PEDIDOS : realiza
    VENDEDORES ||--o{ PEDIDOS : vende
    FORMAS_PAGAMENTO ||--o{ PEDIDOS : define
    PEDIDOS ||--|{ PEDIDO_ITENS : contem
    PRODUTOS ||--o{ PEDIDO_ITENS : compoe
    PEDIDOS ||--o{ RECEBIVEIS : gera
    CONTAS_FINANCEIRAS ||--o{ RECEBIVEIS : liquida
    NOTAS_FISCAIS ||--o{ NOTA_FISCAL_PEDIDOS : vincula
    PEDIDOS ||--o{ NOTA_FISCAL_PEDIDOS : referencia
    PRODUTOS ||--o{ MOVIMENTACOES_ESTOQUE : movimenta

    CLIENTES ||--o{ VISITAS_COMERCIAIS : recebe
    VENDEDORES ||--o{ VISITAS_COMERCIAIS : executa
    VISITAS_COMERCIAIS ||--o{ PESQUISAS_PRECO : contem_1_N
    CLIENTES ||--o{ PESQUISAS_PRECO : pesquisado_em
    MARCAS ||--o{ PESQUISAS_PRECO : marca_cotada
    CONCORRENTES ||--o{ PESQUISAS_PRECO : fornecedor_cotado
    PRODUTOS ||--o{ PESQUISAS_PRECO : produto_cotado
```

---

## 3. Migrações e consultas

As migrations em [supabase/migrations](../supabase/migrations) criam as tabelas, índices, consultas, regras de acesso e rotinas de importação. A instalação nova funciona sem tabelas de coleções.

### Catálogo de Consultas SQL Parametrizadas (`cimento_core`)

1. `consultar_pedidos_relatorio(...)`: paridade exata com `projectReportOrders` (`relatorios/consultas.js`), filtrando por período, produto, vendedor e status de entrega com paginação (`p_limite`, `p_offset`).
2. `consultar_media_ponderada_vendas(...)`: paridade exata com `weightedAverageSummaryRows`, excluindo `pedido_retira = true` e resolvendo frete via `LEFT JOIN` em consulta única.
3. `consultar_saldos_estoque(...)`: saldos por produto e unidade com indicador `abaixo_minimo`, reconstruídos a partir do razão durante a carga. As futuras mutações da API na Etapa 4 devem manter esse saldo na mesma transação da operação.
4. `consultar_recebiveis_resumo(...)`: parcelas parametrizadas com cálculo exato de `saldo_aberto`.
5. `consultar_historico_comercial_cliente(...)`: linha do tempo unificada de visitas comerciais (desacopladas ou não) e pesquisas de preço 1:N por cliente (base para E.1/E.2).
6. `consultar_medias_pesquisa_preco_regional(...)`: média simples por cidade, volume amostral e **média ponderada regional** considerando exclusivamente `status_validacao = 'valida'` e sem exposição de PII de clientes (base para E.3/E.4/E.5).

---

## 4. Importação e conferência

Siga o [procedimento de carga](../supabase/README.md) para preparar, simular, aplicar e verificar a revisão ativa do Firestore. Confira os totais financeiros, os saldos por unidade, os cadastros históricos e os ajustes de pagamentos antes da homologação.
