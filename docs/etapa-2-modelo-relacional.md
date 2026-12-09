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

| Arquivo                                                                             |     Etapa     | Responsabilidade                                                                                                                                                                                                                |
| :---------------------------------------------------------------------------------- | :-----------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `supabase/migrations/20261208100000_modelagem_relacional_core.sql`                  |    **2.1**    | Criação do schema `cimento_core`, funções utilitárias determinísticas, 32 tabelas normalizadas, PKs, FKs, constraints de domínio, trava antiduplicidade, triggers de `updated_at` e RLS ativado em todas as tabelas.            |
| `supabase/migrations/20261208101000_indices_e_queries_padronizadas.sql`             |    **2.2**    | Cobertura de 100% das chaves estrangeiras com índices líderes, índices compostos operacionais/analíticos (incluindo índice parcial `idx_pesquisas_preco_validas_agregacao`) e 6 funções de consulta SQL parametrizadas sem N+1. |
| `supabase/migrations/20261208102000_migracao_legado_para_core.sql`                  |    **2.3**    | Motor transacional e idempotente `cimento_core.migrar_legado_para_core(origem, batch_id)`, conferência pós-carga `cimento_core.validar_integridade_migracao(...)` e auditoria em `cimento_core.migracoes_relacionais_log`.      |
| `supabase/migrations/20261209010210_corrigir_paridade_e_conferencia_relacional.sql` | **2.2 / 2.3** | Correção incremental de quitação, cidade, frete, contagens, condições por cliente, exclusões e saldos por produto/unidade, preservando as migrações anteriores.                                                                 |

### Catálogo de Consultas SQL Parametrizadas (`cimento_core`)

1. `consultar_pedidos_relatorio(...)`: paridade exata com `projectReportOrders` (`relatorios/consultas.js`), filtrando por período, produto, vendedor e status de entrega com paginação (`p_limite`, `p_offset`).
2. `consultar_media_ponderada_vendas(...)`: paridade exata com `weightedAverageSummaryRows`, excluindo `pedido_retira = true` e resolvendo frete via `LEFT JOIN` em consulta única.
3. `consultar_saldos_estoque(...)`: saldos por produto e unidade com indicador `abaixo_minimo`, reconstruídos a partir do razão durante a carga. As futuras mutações da API na Etapa 4 devem manter esse saldo na mesma transação da operação.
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

- Contagens lidas, esperadas e presentes no destino (`lidos`, `esperados`, `core`, `bate`), além da lista explícita de registros rejeitados/saneados com motivo. As quantidades esperadas são calculadas pelas identidades válidas da origem, considerando duplicatas consolidadas, descartes e referências que criam cadastros adicionais.
- Conferência obrigatória de 20 domínios, incluindo itens de pedidos, alocações, vínculos entre notas e pedidos, últimos preços e saldos por unidade. `contagens_ok = false` também torna `integridade_ok = false`, mesmo quando as somas continuam iguais; o CLI reverte a aplicação nessa situação.
- Paridade de somas monetárias e físicas: `pedidos_valor`, `recebiveis_valor`, `recebiveis_pago`, `contas_saldo` e `estoque_quantidade`.
- Garantia de zero pedidos sem linhas em `pedido_itens` e zero violações de integridade referencial.
- Comparação de saldos por produto/unidade (`estoque_divergencias`); diferenças compensadas entre unidades também reprovam a integridade.
- Identificação de clientes/produtos excluídos mantidos inativos (`inativos_preservados`). As contagens operacionais consideram clientes/produtos ativos e últimos preços de clientes ativos; `lidos` preserva a quantidade bruta da origem.

### Correções da auditoria de 08/12/2026

A migração corretiva mantém as regras existentes no frontend:

- **Quitação:** para parcelas com status `Recebido`, `paidValue` ausente, `null`, vazio ou zero numérico usa `value`. Pagamentos parciais explícitos e a string `"0"` mantêm seus valores, como no operador `||` do JavaScript. O saneamento de valores negativos ou acima do valor da parcela permanece.
- **Cidade:** a resolução respeita o cadastro do cliente, a carteira do vendedor no endereço cadastral e os nomes de cidades/formatos de endereço reconhecidos pelo legado. `pedidos.cidade_relatorio` guarda o texto usado pelos relatórios, inclusive quando não há cidade estruturada no cadastro.
- **Frete:** `pedidos.ordem_legado` guarda a posição original do pedido. A média ponderada seleciona o primeiro frete diferente de zero nessa ordem, após aplicar os filtros; a data, o código e o maior valor não definem essa escolha.
- **Conferência:** registros excedentes ou ausentes reprovam a carga mesmo sem impacto monetário. Descartes e consolidações legítimos são considerados no cálculo das quantidades esperadas.
- **Condições de pagamento:** regras antigas do tipo `customer` são consolidadas por documento ou nome, respeitando a ordem, os métodos configurados e as regras excluídas, antes de deixarem de ser regras independentes. Referências antigas de vendedores, métodos e prazos continuam explicando os cadastros auxiliares históricos.
- **Exclusões:** `deletedCustomerKeys` e `deletedProductKeys` impedem a reativação dos respectivos cadastros. Registros já migrados ficam inativos para preservar histórico; a resolução de vínculos operacionais usa cadastros ativos.
- **Saldos:** a carga reconstrói as quantidades por produto/unidade considerando entradas, alocações em estoque e pedidos entregues, com os mesmos critérios de ID/nome do razão. Cargas diretas não provocam uma segunda baixa. Valores antigos em `qty`/`locations` são substituídos pelo saldo reconciliado.

Na atualização de uma base já migrada, a nova migração reprocessa a última origem/lote registrada com sucesso ou parcialmente. A origem bruta permanece intacta. Se a conferência falhar, a migração aborta; investigue o relatório antes de reaplicar. Execute pelo fluxo transacional de migrações, sem executar trechos isolados do arquivo.

Os cenários de regressão estão em `tests/paridade-relacional.test.cjs` e `tests/preservacao-legado.test.cjs` e integram `npm test` e `npm run test:postgres`. Os testes criam PostgreSQL temporário local, com dados fictícios; sua execução não aplica a correção ao banco remoto.

Antes da adoção remota, preserve um backup verificado, ensaie a carga em uma cópia e revise contagens, cadastros inativos, valores financeiros e saldos por unidade. Aplique a migração inteira em transação e confira o relatório antes de liberar o uso. Uma falha deve reverter a transação; o frontend continua em `cimento_app` até a integração prevista na Etapa 4.

Validação conjunta das auditorias: **68/68 testes aprovados**, com 57 módulos ES, 55 conectados, 323 importações e zero ciclos. A próxima etapa de implementação é **3.1**; a migração corretiva ainda não foi aplicada ao banco remoto.
