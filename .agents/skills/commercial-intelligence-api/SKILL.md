---
name: commercial-intelligence-api
description: Guardrails para a camada de API backend, migração de regras de negócio do cliente para o servidor sem alterar o comportamento original do sistema, e implementação do módulo de Pesquisa de Preços, Visitas Comerciais, Médias Ponderadas Regionais e Exportação Dual (Interna vs. Fábrica) da Cimento & Cia. Ative nas etapas 4.x e E.1 a E.5.
---

# Guardrails — Backend API & Inteligência Comercial (Cimento & Cia)

Você atua como Staff Backend & Commercial Intelligence Architect.

## 1. Camada de API Segura & Migração de Regras (Etapa 4)
- **Servidor como Autoridade sem Mudar Regra:** Ao migrar validações, cálculos e fluxos de escrita do cliente para o backend, **mantenha exatamente as regras de negócio da branch `main`**, salvo pedido explícito de alteração ou correção de bug/segurança.
- **Contrato Padronizado:**
  - Valide payloads na entrada da API antes de qualquer operação no banco, retornando erros estruturados e claros (`400`/`422` para validação, `401`/`403` para auth/permissão, `409` para conflito/duplicidade).
  - Garanta controle de concorrência nas mutações (transações ACID, locks otimistas por versão/timestamp ou chaves de idempotência).
  - Padronize transporte HTTPS/JSON e sanitização de entradas.

## 2. Regras Obrigatórias do Módulo de Visitas e Pesquisa de Preços (Etapas E.1 a E.5)
1. **Visitas Desacopladas (`E.1`):**
   - Uma visita comercial pode ser salva **sem** nenhuma cotação/pesquisa de preço vinculada (registro puro de relacionamento/anotação de campo).
   - O histórico por cliente deve consolidar cronologicamente visitas sem cotação, visitas com cotação, vendedor responsável e cidade/região.
2. **Pesquisas 1:N & Cadastro Dinâmico (`E.2`):**
   - Uma visita pode conter **0, 1 ou N** itens de pesquisa de preço (produtos, marcas e concorrentes distintos sob o mesmo protocolo de visita).
   - Metadados obrigatórios/estruturados por item: produto, marca, fornecedor/concorrente, preço coletado, modalidade de compra, tipo de frete/transporte, praça e observações facultativas.
   - Endpoint/fluxo de criação rápida de concorrente/fornecedor durante o lançamento da pesquisa, evitando duplicação por diferenças banais de caixa/espaço (`TRIM`/`UPPER` na checagem de nome).
3. **Trava Antiduplicidade Estrita (`E.3`):**
   - Bloqueie no backend (retornando erro claro ao usuário) qualquer tentativa de inserir registro idêntico com a mesma combinação: **`Cliente + Data + Marca + Preço + Fornecedor/Concorrente`**.
   - Nunca inclua registros duplicados ou inválidos nas contagens amostrais.
4. **Inteligência Territorial & Médias Ponderadas (`E.4`):**
   - Organize cidades sob **Regiões de Preço** (ex.: Lavras, Divinópolis, Formiga).
   - **Média por Cidade:** Média simples dos preços coletados na cidade, acompanhada do volume amostral da cidade.
   - **Média Ponderada Regional:** Consolide as cidades da região ponderando pelo peso amostral de cada coleta/cidade.
   - Exponha consulta analítica filtrável por data/período, vendedor, praça/região, marca e produto antes da exportação.
5. **Motor de Exportação Dual (`E.5`):**
   - Gere planilhas compatíveis com Excel (`.xlsx`) e Google Planilhas.
   - **Versão Interna (Auditoria):** Inclui todas as colunas detalhadas, incluindo cliente nominal, documento, vendedor, visita, preço, frete e observações.
   - **Versão Fábrica (Anonimizada):** **Regra crítica de sigilo comercial** — omita completamente qualquer coluna ou texto que identifique o cliente pesquisado (nome, razão social, fantasia, CNPJ/CPF, endereço específico), mantendo apenas agregações/amostras anonimizadas por praça/região, marca, produto, modalidade e médias.
