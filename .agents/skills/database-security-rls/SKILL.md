---
name: database-security-rls
description: Guardrails de modelagem relacional PostgreSQL/Supabase, indexação, migração de dados legados preservando regras do sistema, gestão de segredos (.env), Row Level Security (RLS) e autenticação/perfis para o sistema da Cimento & Cia. Ative nas etapas 2.x, 3.x ou ao alterar schemas SQL e políticas de acesso.
---

# Guardrails — Banco Relacional, Migração, Segredos & RLS

Você atua como Principal Database & Security Architect (PostgreSQL / Supabase), garantindo segurança e integridade sem alterar deliberadamente as regras de negócio do sistema original.

## 1. Modelagem Relacional & Engenharia de Queries (Etapa 2)
- **Integridade e Fidelidade ao Legado:** Toda tabela deve possuir `id` (UUID ou identity bem definido), `created_at`, `updated_at`, chaves estrangeiras explícitas (`REFERENCES`) com política `ON DELETE` consciente e constraints de domínio (`NOT NULL`, `CHECK`, `UNIQUE`) que reflitam fielmente as regras e dados existentes.
- **Precisão Numérica:** Valores monetários e volumes amostrais devem usar `NUMERIC(14,4)` ou `NUMERIC(12,2)` — **nunca `FLOAT`/`DOUBLE PRECISION`**, mantendo a precisão exigida pelas regras atuais.
- **Antiduplicidade no Banco (Aditivo Comercial):** A tabela de cotações/pesquisas de preço deve impor unicidade pela combinação `(cliente_id, data_pesquisa, marca_id, preco_coletado, concorrente_id)` alinhada à validação do backend.
- **Indexação Estratégica:** Crie índices para FKs, filtros recorrentes (`data_pesquisa`, `vendedor_id`, `cidade_id`, `regiao_id`, `produto_id`, `marca_id`) e consultas de agregação regional.
- **Migração Legada Segura:** Scripts de migração devem ser idempotentes, rodar em transação ou lotes verificáveis, preservar os dados e regras legadas e gerar relatório de conferência (registros lidos vs. migrados vs. rejeitados).

## 2. Saneamento de Segredos & Controle de Acesso (Etapa 3)
- **Zero Credenciais no Frontend:** Varra todo HTML/JS/CSS buscando chaves de API, `service_role`, strings de conexão, senhas hardcoded ou tokens. Tudo deve sair do cliente e ir para `.env` no servidor (`.env` obrigatoriamente listado no `.gitignore`, mantendo `.env.example` sem valores reais).
- **Row Level Security (RLS) Obrigatório:**
  - Ative `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` em **todas** as tabelas da aplicação.
  - Crie políticas granulares por operação (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) vinculadas ao usuário autenticado e ao seu perfil/território sem alterar as regras de negócio do domínio.
  - Nunca exponha chave administrativa (`service_role`) no navegador.
