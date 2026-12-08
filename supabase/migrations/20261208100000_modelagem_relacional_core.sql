-- Etapa 2.1: Modelagem relacional normalizada (PK, FK, integridade e base do aditivo comercial).
-- Coexiste com cimento_app (staging operacional usado pelas RPCs legadas até a Etapa 4)
-- sem alterar regras de negócio vigentes da branch main.

create schema cimento_core;

revoke all on schema cimento_core from public, anon, authenticated;

-- Funções utilitárias determinísticas (sem depender de extensões externas).
create function cimento_core.normalize_key(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      translate(
        lower(coalesce(p_text, '')),
        'áàâãäéèêëíìîïóòôõöúùûüçñýÿ',
        'aaaaaeeeeiiiiooooouuuucnyy'
      ),
      '\s+',
      ' ',
      'g'
    )
  )
$$;

create function cimento_core.normalize_product_key(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(
    replace(
      regexp_replace(
        regexp_replace(
          cimento_core.normalize_key(
            regexp_replace(
              coalesce(p_text, ''),
              '\s*-\s*(divinopolis|arcos)\s*$',
              '',
              'i'
            )
          ),
          '\m\d+(?:[.,]\d+)?\s*sacos?\M',
          '',
          'g'
        ),
        '\mtonelada\M',
        'ton',
        'g'
      ),
      'tona',
      'ton'
    ),
    '[^a-z0-9]+',
    '',
    'g'
  )
$$;

create function cimento_core.clean_digits(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(coalesce(p_text, ''), '[^0-9]+', '', 'g')
$$;

create function cimento_core.safe_date(p_text text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  cleaned text := btrim(coalesce(p_text, ''));
begin
  if cleaned = '' then
    return null;
  end if;
  if cleaned ~ '^\d{4}-\d{2}-\d{2}' then
    return substring(cleaned from 1 for 10)::date;
  end if;
  if cleaned ~ '^\d{2}/\d{2}/\d{4}$' then
    return to_date(cleaned, 'DD/MM/YYYY');
  end if;
  return null;
exception
  when invalid_datetime_format or datetime_field_overflow then
    return null;
end
$$;

create function cimento_core.safe_timestamptz(p_text text)
returns timestamptz
language plpgsql
immutable
set search_path = ''
as $$
declare
  cleaned text := btrim(coalesce(p_text, ''));
begin
  if cleaned = '' then
    return null;
  end if;
  return cleaned::timestamptz;
exception
  when invalid_datetime_format or datetime_field_overflow then
    return null;
end
$$;

create function cimento_core.safe_numeric(p_text text, p_default numeric default 0)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  cleaned text := btrim(coalesce(p_text, ''));
begin
  if cleaned = '' or lower(cleaned) in ('nan', 'infinity', '-infinity', 'null') then
    return p_default;
  end if;
  return cleaned::numeric;
exception
  when invalid_text_representation or numeric_value_out_of_range then
    return p_default;
end
$$;

create function cimento_core.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- 1. Configurações operacionais (singleton de parâmetros globais preservando legado).
create table cimento_core.configuracoes_operacionais (
  id boolean primary key default true check (id),
  data_trava_estoque date,
  sequencia_estoque_manual integer not null default 0 check (sequencia_estoque_manual >= 0),
  travas_dashboard jsonb not null default '{}'::jsonb check (jsonb_typeof(travas_dashboard) = 'object'),
  tipos_frete_meta jsonb not null default '{}'::jsonb check (jsonb_typeof(tipos_frete_meta) = 'object'),
  ids_pedido_reutilizaveis text[] not null default '{}'::text[],
  metadados_legado jsonb not null default '{}'::jsonb check (jsonb_typeof(metadados_legado) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Unidades de estoque (Divinópolis, Arcos e extensões futuras).
create table cimento_core.unidades_estoque (
  id uuid primary key default gen_random_uuid(),
  codigo text not null unique check (btrim(codigo) <> ''),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into cimento_core.unidades_estoque (codigo, nome, nome_normalizado)
values
  ('Divinopolis', 'Divinópolis', 'divinopolis'),
  ('Arcos', 'Arcos', 'arcos')
on conflict (codigo) do nothing;

-- 3. Regiões de preço configuráveis (Aditivo Comercial E.4).
create table cimento_core.regioes_preco (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  uf char(2) not null default 'MG' check (uf ~ '^[A-Z]{2}$'),
  descricao text not null default '',
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Cidades / praças vinculadas a regiões de preço.
create table cimento_core.cidades (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  uf char(2) not null default 'MG' check (uf ~ '^[A-Z]{2}$'),
  chave_normalizada text not null unique check (btrim(chave_normalizada) <> ''),
  regiao_preco_id uuid references cimento_core.regioes_preco (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Vendedores (com vínculo opcional ao usuário autenticado em cimento_app.members).
create table cimento_core.vendedores (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  member_auth_id uuid unique references cimento_app.members (auth_id) on delete set null,
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Carteira territorial: cidades atendidas por vendedor (legado sellerCities + Aditivo E.1).
create table cimento_core.vendedor_cidades (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text unique,
  vendedor_id uuid not null references cimento_core.vendedores (id) on delete cascade,
  cidade_id uuid not null references cimento_core.cidades (id) on delete cascade,
  principal boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (vendedor_id, cidade_id)
);

-- 7. Carteira territorial: regiões atendidas por vendedor (Aditivo E.1).
create table cimento_core.vendedor_regioes (
  id uuid primary key default gen_random_uuid(),
  vendedor_id uuid not null references cimento_core.vendedores (id) on delete cascade,
  regiao_preco_id uuid not null references cimento_core.regioes_preco (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (vendedor_id, regiao_preco_id)
);

-- 8. Motoristas.
create table cimento_core.motoristas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 9. Formas de pagamento.
create table cimento_core.formas_pagamento (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 10. Prazos de pagamento.
create table cimento_core.prazos_pagamento (
  id uuid primary key default gen_random_uuid(),
  descricao text not null check (btrim(descricao) <> ''),
  descricao_normalizada text not null unique check (btrim(descricao_normalizada) <> ''),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 11. Regras de pagamento por cidade ou vendedor.
create table cimento_core.regras_pagamento (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text unique,
  tipo text not null check (tipo in ('city', 'seller')),
  referencia text not null check (btrim(referencia) <> ''),
  referencia_normalizada text not null check (btrim(referencia_normalizada) <> ''),
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  vendedor_id uuid references cimento_core.vendedores (id) on delete set null,
  forma_pagamento_id uuid not null references cimento_core.formas_pagamento (id) on delete restrict,
  prazo_pagamento_id uuid not null references cimento_core.prazos_pagamento (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tipo, referencia_normalizada, forma_pagamento_id, prazo_pagamento_id)
);

-- 12. Contas financeiras.
create table cimento_core.contas_financeiras (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text not null unique check (btrim(codigo_legado) <> ''),
  nome text not null check (btrim(nome) <> ''),
  saldo numeric(12, 2) not null default 0,
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 13. Marcas / fabricantes (compartilhada entre produtos e pesquisas de preço).
create table cimento_core.marcas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 14. Produtos.
create table cimento_core.produtos (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text not null unique check (btrim(codigo_legado) <> ''),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null check (btrim(nome_normalizado) <> ''),
  fabrica text not null default '',
  marca_id uuid references cimento_core.marcas (id) on delete set null,
  lote text not null default '',
  estoque_minimo numeric(14, 4) not null default 100 check (estoque_minimo >= 0),
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 15. Saldos de estoque por produto e unidade (substitui objeto locations{Divinopolis, Arcos}).
create table cimento_core.estoque_saldos (
  id uuid primary key default gen_random_uuid(),
  produto_id uuid not null references cimento_core.produtos (id) on delete cascade,
  unidade_estoque_id uuid not null references cimento_core.unidades_estoque (id) on delete restrict,
  quantidade numeric(14, 4) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (produto_id, unidade_estoque_id)
);

-- 16. Clientes.
create table cimento_core.clientes (
  id uuid primary key default gen_random_uuid(),
  chave_legado text not null unique check (btrim(chave_legado) <> ''),
  documento text not null default '' check (documento = '' or documento ~ '^[0-9]+$'),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null check (btrim(nome_normalizado) <> ''),
  nome_fantasia text not null default '',
  endereco_completo text not null default '',
  logradouro text not null default '',
  numero text not null default '',
  complemento text not null default '',
  bairro text not null default '',
  cep text not null default '',
  telefone text not null default '',
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  cidade_nome text not null default '',
  uf text not null default '',
  vendedor_id uuid references cimento_core.vendedores (id) on delete set null,
  vendedor_nome text not null default '',
  forma_pagamento_id uuid references cimento_core.formas_pagamento (id) on delete set null,
  forma_pagamento_nome text not null default '',
  prazo_pagamento text not null default '',
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 17. Últimos preços praticados por cliente e produto (substitui lastPrices jsonb).
create table cimento_core.cliente_ultimos_precos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references cimento_core.clientes (id) on delete cascade,
  produto_id uuid references cimento_core.produtos (id) on delete set null,
  produto_chave text not null check (btrim(produto_chave) <> ''),
  ultimo_preco numeric(14, 4) not null check (ultimo_preco >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cliente_id, produto_chave)
);

-- 18. Tabelas de frete por modalidade e praça.
create table cimento_core.tabelas_frete (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text unique,
  tipo text not null check (tipo in ('entrega', 'retorno', 'galpao')),
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  cidade_nome text not null check (btrim(cidade_nome) <> ''),
  cidade_normalizada text not null check (btrim(cidade_normalizada) <> ''),
  valor numeric(12, 2) not null check (valor >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tipo, cidade_normalizada)
);

-- 19. Notas fiscais de entrada (XML).
create table cimento_core.notas_fiscais (
  id uuid primary key default gen_random_uuid(),
  numero text not null check (btrim(numero) <> ''),
  fornecedor text not null check (btrim(fornecedor) <> ''),
  fornecedor_normalizado text not null check (btrim(fornecedor_normalizado) <> ''),
  data_emissao date,
  numero_ov text not null default '',
  pedido_fabrica text not null default '',
  motorista_nome text not null default '',
  unidade_destino_id uuid references cimento_core.unidades_estoque (id) on delete set null,
  quantidade_itens integer not null default 1 check (quantidade_itens >= 0),
  status text not null default 'Importada',
  observacao text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (numero, fornecedor_normalizado)
);

-- 20. Entradas de estoque (XML, manuais e transferências).
create table cimento_core.entradas_estoque (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text not null unique check (btrim(codigo_legado) <> ''),
  nota_fiscal_id uuid references cimento_core.notas_fiscais (id) on delete set null,
  produto_id uuid references cimento_core.produtos (id) on delete restrict,
  produto_nome text not null default '',
  unidade_estoque_id uuid references cimento_core.unidades_estoque (id) on delete restrict,
  data_entrada date,
  quantidade numeric(14, 4) not null default 0,
  quantidade_solicitada numeric(14, 4),
  tipo_movimento text check (tipo_movimento is null or tipo_movimento in ('entrada', 'saida', 'ajuste')),
  fornecedor text not null default '',
  numero_nota text not null default '',
  numero_ov text not null default '',
  pedido_fabrica text not null default '',
  motorista_nome text not null default '',
  distribuicao_iniciada boolean not null default false,
  observacao text not null default '',
  manual_token text not null default '',
  pedido_gerado_codigo text not null default '',
  pedido_vinculado_codigo text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 21. Pedidos de venda (padrão e carga direta).
create table cimento_core.pedidos (
  id uuid primary key default gen_random_uuid(),
  codigo text not null unique check (btrim(codigo) <> ''),
  cliente_id uuid references cimento_core.clientes (id) on delete restrict,
  cliente_documento text not null default '',
  cliente_nome text not null default '',
  endereco_entrega text not null default '',
  telefone text not null default '',
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  vendedor_id uuid references cimento_core.vendedores (id) on delete set null,
  vendedor_nome text not null default 'Nao informado',
  usuario_emissor text not null default 'nao-informado',
  usuario_emissor_nome text not null default 'Nao informado',
  usuario_emissor_perfil text not null default 'Responsavel nao informado',
  unidade_estoque_id uuid references cimento_core.unidades_estoque (id) on delete restrict,
  forma_pagamento_id uuid references cimento_core.formas_pagamento (id) on delete set null,
  forma_pagamento_nome text not null default '',
  prazo_pagamento text not null default '',
  tipo_frete text not null default 'entrega' check (tipo_frete in ('entrega', 'retorno')),
  pedido_retira boolean not null default false,
  carga_direta boolean not null default false,
  data_pedido date not null,
  previsao_entrega date,
  data_painel date,
  slot_carga_diaria text not null default '',
  motorista_nome text not null default '',
  status_financeiro text not null default 'Aberto'
    check (status_financeiro in ('Aberto', 'Parcial', 'Recebido', 'Cancelado')),
  status_entrega text not null default 'Pedido'
    check (status_entrega in ('Pedido', 'Nao entregue', 'Entregue')),
  estoque_baixado boolean not null default false,
  distribuicao_pendente boolean not null default false,
  distribuicao_concluida boolean not null default false,
  entrada_origem_id uuid references cimento_core.entradas_estoque (id) on delete set null,
  nota_origem text not null default '',
  pedido_fabrica_origem text not null default '',
  produto_resumo text not null default '',
  quantidade_total numeric(14, 4) not null default 0 check (quantidade_total >= 0),
  preco_unitario_medio numeric(14, 4) not null default 0 check (preco_unitario_medio >= 0),
  valor_total numeric(12, 2) not null default 0 check (valor_total >= 0),
  observacao text not null default '',
  observacao_entrega text not null default '',
  emitido_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 22. Itens do pedido (1:N normalizado para pedidos multi-item e carga direta agrupada).
create table cimento_core.pedido_itens (
  id uuid primary key default gen_random_uuid(),
  pedido_id uuid not null references cimento_core.pedidos (id) on delete cascade,
  ordem integer not null check (ordem >= 0),
  produto_id uuid references cimento_core.produtos (id) on delete restrict,
  produto_nome text not null default '',
  unidade_estoque_id uuid references cimento_core.unidades_estoque (id) on delete restrict,
  entrada_origem_id uuid references cimento_core.entradas_estoque (id) on delete set null,
  nota_origem text not null default '',
  pedido_fabrica_origem text not null default '',
  quantidade numeric(14, 4) not null check (quantidade >= 0),
  preco_unitario numeric(14, 4) not null default 0 check (preco_unitario >= 0),
  valor_total numeric(12, 2) not null default 0 check (valor_total >= 0),
  origem_carga_direta boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pedido_id, ordem)
);

-- 23. Alocações de distribuição de entradas de estoque (para pedido ou galpão).
create table cimento_core.alocacoes_entrada (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text unique,
  entrada_estoque_id uuid not null references cimento_core.entradas_estoque (id) on delete cascade,
  tipo text not null check (tipo in ('order', 'stock')),
  pedido_id uuid references cimento_core.pedidos (id) on delete set null,
  pedido_codigo text not null default '',
  unidade_estoque_id uuid references cimento_core.unidades_estoque (id) on delete restrict,
  quantidade numeric(14, 4) not null check (quantidade > 0),
  cliente_nome text not null default '',
  cliente_documento text not null default '',
  produto_nome text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((tipo = 'stock' and unidade_estoque_id is not null) or tipo = 'order')
);

-- 24. Vínculo N:M entre notas fiscais e pedidos gerados/vinculados.
create table cimento_core.nota_fiscal_pedidos (
  id uuid primary key default gen_random_uuid(),
  nota_fiscal_id uuid not null references cimento_core.notas_fiscais (id) on delete cascade,
  pedido_id uuid not null references cimento_core.pedidos (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (nota_fiscal_id, pedido_id)
);

-- 25. Movimentações de estoque (histórico de operações de entrada/saída/estorno).
create table cimento_core.movimentacoes_estoque (
  id uuid primary key default gen_random_uuid(),
  ordem_legado bigint unique check (ordem_legado is null or ordem_legado >= 0),
  data_movimento date not null,
  operacao text not null check (btrim(operacao) <> ''),
  produto_id uuid references cimento_core.produtos (id) on delete restrict,
  produto_nome text not null default '',
  unidade_estoque_id uuid references cimento_core.unidades_estoque (id) on delete set null,
  pedido_id uuid references cimento_core.pedidos (id) on delete set null,
  entrada_estoque_id uuid references cimento_core.entradas_estoque (id) on delete set null,
  quantidade numeric(14, 4) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 26. Contas a receber (parcelas de pedidos).
create table cimento_core.recebiveis (
  id uuid primary key default gen_random_uuid(),
  codigo_legado text not null unique check (btrim(codigo_legado) <> ''),
  pedido_id uuid references cimento_core.pedidos (id) on delete cascade,
  pedido_codigo text not null default '',
  cliente_id uuid references cimento_core.clientes (id) on delete restrict,
  cliente_nome text not null default '',
  vendedor_id uuid references cimento_core.vendedores (id) on delete set null,
  vendedor_nome text not null default 'Nao informado',
  forma_pagamento_id uuid references cimento_core.formas_pagamento (id) on delete set null,
  forma_pagamento_nome text not null default '',
  conta_financeira_id uuid references cimento_core.contas_financeiras (id) on delete set null,
  parcela text not null default '1/1',
  data_vencimento date,
  valor numeric(12, 2) not null default 0 check (valor >= 0),
  valor_pago numeric(12, 2) not null default 0 check (valor_pago >= 0 and valor_pago <= valor),
  status text not null default 'Aberto'
    check (status in ('Aberto', 'Parcial', 'Recebido', 'Cancelado')),
  status_faturamento text not null default 'Nao faturado',
  data_pagamento date,
  recebido_por text not null default '',
  cancelado_por text not null default '',
  cancelado_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 27. Histórico de pedidos excluídos (preserva regra de numeração sequencial nextOrderId).
create table cimento_core.pedidos_excluidos (
  id uuid primary key default gen_random_uuid(),
  codigo_pedido text not null unique check (btrim(codigo_pedido) <> ''),
  motivo text not null default '',
  excluido_por text not null default '',
  excluido_em timestamptz,
  payload_legado jsonb not null default '{}'::jsonb check (jsonb_typeof(payload_legado) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 28. Chaves de exclusão (tombstones legados para impedir recriação indesejada).
create table cimento_core.chaves_excluidas (
  id uuid primary key default gen_random_uuid(),
  categoria text not null check (
    categoria in (
      'product',
      'manual_stock_entry',
      'stock_movement',
      'customer',
      'seller_city',
      'payment_rule'
    )
  ),
  chave text not null check (btrim(chave) <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (categoria, chave)
);

-- 29. Aditivo Comercial (E.2): Concorrentes / Fornecedores pesquisados (suporta cadastro dinâmico).
create table cimento_core.concorrentes (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  nome_normalizado text not null unique check (btrim(nome_normalizado) <> ''),
  ativo boolean not null default true,
  criado_por_auth_id uuid references cimento_app.members (auth_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 30. Aditivo Comercial (E.1): Visitas comerciais desacopladas de pesquisa de preço.
create table cimento_core.visitas_comerciais (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references cimento_core.clientes (id) on delete restrict,
  vendedor_id uuid references cimento_core.vendedores (id) on delete restrict,
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  data_visita date not null,
  tipo_contato text not null default 'presencial'
    check (tipo_contato in ('presencial', 'telefone', 'whatsapp', 'outro')),
  status text not null default 'realizada'
    check (status in ('realizada', 'agendada', 'cancelada')),
  observacoes text not null default '',
  criado_por_auth_id uuid references cimento_app.members (auth_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 31. Aditivo Comercial (E.2 / E.3 / E.4): Pesquisas de preço 1:N vinculáveis a visitas.
create table cimento_core.pesquisas_preco (
  id uuid primary key default gen_random_uuid(),
  visita_id uuid references cimento_core.visitas_comerciais (id) on delete set null,
  cliente_id uuid not null references cimento_core.clientes (id) on delete restrict,
  vendedor_id uuid references cimento_core.vendedores (id) on delete set null,
  cidade_id uuid references cimento_core.cidades (id) on delete set null,
  produto_id uuid references cimento_core.produtos (id) on delete set null,
  marca_id uuid not null references cimento_core.marcas (id) on delete restrict,
  concorrente_id uuid not null references cimento_core.concorrentes (id) on delete restrict,
  data_pesquisa date not null,
  preco_coletado numeric(14, 4) not null check (preco_coletado > 0),
  volume_amostral numeric(14, 4) not null default 1 check (volume_amostral > 0),
  modalidade_compra text not null default 'CIF'
    check (modalidade_compra in ('CIF', 'FOB', 'RETIRA', 'OUTRO')),
  tipo_frete text not null default '',
  praca text not null default '',
  observacoes text not null default '',
  status_validacao text not null default 'valida'
    check (status_validacao in ('valida', 'invalidada', 'duplicada_bloqueada')),
  criado_por_auth_id uuid references cimento_app.members (auth_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Trava antiduplicidade no banco (E.3): impede cotações válidas idênticas por
-- Cliente + Data + Marca + Preço + Fornecedor/Concorrente.
create unique index ux_pesquisas_preco_antiduplicidade
  on cimento_core.pesquisas_preco (
    cliente_id,
    data_pesquisa,
    marca_id,
    preco_coletado,
    concorrente_id
  )
  where status_validacao = 'valida';

-- 32. Auditoria de execuções da migração legado -> relacional (Etapa 2.3).
create table cimento_core.migracoes_relacionais_log (
  id bigint generated always as identity primary key,
  executado_em timestamptz not null default now(),
  origem text not null check (origem in ('cimento_app', 'cimento_migration')),
  lote_origem_id bigint references cimento_migration.lotes (id) on delete set null,
  workspace_revision bigint,
  status text not null check (status in ('sucesso', 'parcial', 'erro')),
  resumo jsonb not null check (jsonb_typeof(resumo) = 'object'),
  rejeitados jsonb not null default '[]'::jsonb check (jsonb_typeof(rejeitados) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ativa RLS e trigger de updated_at em TODAS as tabelas do schema cimento_core.
do $$
declare
  tbl record;
begin
  for tbl in
    select tablename
    from pg_tables
    where schemaname = 'cimento_core'
  loop
    execute format('alter table cimento_core.%I enable row level security', tbl.tablename);
    execute format(
      'create trigger trg_%I_updated_at
       before update on cimento_core.%I
       for each row execute function cimento_core.touch_updated_at()',
      tbl.tablename,
      tbl.tablename
    );
  end loop;
end
$$;

revoke all on all tables in schema cimento_core from public, anon, authenticated;
revoke all on all sequences in schema cimento_core from public, anon, authenticated;
revoke all on all functions in schema cimento_core from public, anon, authenticated;
