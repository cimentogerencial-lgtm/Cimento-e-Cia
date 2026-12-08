# Etapa 2 — Modelo Relacional, Índices, Queries Parametrizadas e Migração Legada

## 1. Visão Geral da Arquitetura de Dados

A Etapa 2 introduz o schema relacional normalizado **`cimento_core`** em coexistência segura com **`cimento_app`** (tabelas de transição JSONB mantidas para preservar 100% do funcionamento do frontend legado até a migração de endpoints na Etapa 4) e **`cimento_migration`** (backup imutável e verificado dos lotes de origem do Firestore).

### Guardrails Aplicados
- **Integridade referencial explícita:** 32 tabelas normalizadas com `PK`, `created_at`, `updated_at` (mantido via trigger `BEFORE UPDATE`), chaves estrangeiras (`REFERENCES`) com política `ON DELETE` consciente (`RESTRICT` em entidades históricas/financeiras, `CASCADE` em itens 1:N dependentes, `SET NULL` em metadados opcionais) e constraints `NOT NULL`, `CHECK` e `UNIQUE`.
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

## 3. Migrações SQL e Consultas Padronizadas

| Arquivo | Etapa | Responsabilidade |
| :--- | :---: | :--- |
| `supabase/migrations/20261208100000_modelagem_relacional_core.sql` | **2.1** | Criação do schema `cimento_core`, funções utilitárias determinísticas, 32 tabelas normalizadas, PKs, FKs, constraints de domínio, trava antiduplicidade, triggers de `updated_at` e RLS ativado em todas as tabelas. |
| `supabase/migrations/20261208101000_indices_e_queries_padronizadas.sql` | **2.2** | Cobertura de 100% das chaves estrangeiras com índices líderes, índices compostos operacionais/analíticos (incluindo índice parcial `idx_pesquisas_preco_validas_agregacao`) e 6 funções de consulta SQL parametrizadas sem N+1. |
| `supabase/migrations/20261208102000_migracao_legado_para_core.sql` | **2.3** | Motor transacional e idempotente `cimento_core.migrar_legado_para_core(origem, batch_id)`, conferência pós-carga `cimento_core.validar_integridade_migracao(...)` e auditoria em `cimento_core.migracoes_relacionais_log`. |

### Catálogo de Consultas SQL Parametrizadas (`cimento_core`)
1. `consultar_pedidos_relatorio(...)`: paridade exata com `projectReportOrders` (`relatorios/consultas.js`), filtrando por período, produto, vendedor e status de entrega com paginação (`p_limite`, `p_offset`).
2. `consultar_media_ponderada_vendas(...)`: paridade exata com `weightedAverageSummaryRows`, excluindo `pedido_retira = true` e resolvendo frete via `LEFT JOIN` em consulta única.
3. `consultar_saldos_estoque(...)`: saldos em tempo real por produto e unidade com indicador `abaixo_minimo`.
4. `consultar_recebiveis_resumo(...)`: parcelas parametrizadas com cálculo exato de `saldo_aberto`.
5. `consultar_historico_comercial_cliente(...)`: linha do tempo unificada de visitas comerciais (desacopladas ou não) e pesquisas de preço 1:N por cliente (base para E.1/E.2).
6. `consultar_medias_pesquisa_preco_regional(...)`: média simples por cidade, volume amostral e **média ponderada regional** considerando exclusivamente `status_validacao = 'valida'` e sem exposição de PII de clientes (base para E.3/E.4/E.5).

---

## 4. Plano e Execução da Migração de Dados Legados (Etapa 2.3)

A migração pode ser executada a partir da base operacional ativa (`cimento_app`) ou de qualquer lote bruto verificado em `cimento_migration.lotes`, utilizando credenciais exclusivamente via variáveis de ambiente (`DATABASE_URL` ou `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`).

```bash
# 1. Simular em transação revertida (dry-run seguro com relatório completo)
npm run migrate:relational -- --simular --origem=cimento_app

# 2. Aplicar de forma idempotente (transacional; reverte se integridade_ok != true)
npm run migrate:relational -- --aplicar --origem=cimento_app

# 3. Conferir contagens e somas pós-carga a qualquer momento
npm run migrate:relational -- --verificar --origem=cimento_app
```

### Validação de Integridade Pós-Carga
O relatório JSON emitido por `validar_integridade_migracao` e persistido em `cimento_core.migracoes_relacionais_log` verifica automaticamente:
- Contagens lidas vs. migradas por coleção + lista explícita de registros rejeitados/saneados com motivo.
- Paridade de somas monetárias e físicas: `pedidos_valor`, `recebiveis_valor`, `recebiveis_pago`, `contas_saldo` e `estoque_quantidade`.
- Garantia de zero pedidos sem linhas em `pedido_itens` e zero violações de integridade referencial.
