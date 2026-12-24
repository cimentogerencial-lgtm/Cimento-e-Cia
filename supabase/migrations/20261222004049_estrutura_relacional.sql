create schema if not exists cimento_app;
revoke all on schema cimento_app from public, anon, authenticated;
create table if not exists cimento_app.workspace (
  id boolean primary key default true check(id),
  revision bigint not null default 1,
  key_revisions jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists cimento_app.members (
  auth_id uuid primary key references auth.users(id),
  user_key text not null unique,
  email text not null unique,
  name text not null,
  role text not null default 'Usuario',
  permissions jsonb not null default '{}'::jsonb,
  administrator boolean not null default false,
  active boolean not null default true
);
alter table cimento_app.workspace enable row level security;
alter table cimento_app.members enable row level security;

grant usage on schema cimento_app to authenticated;
insert into cimento_app.workspace(id) values(true) on conflict do nothing;
create table cimento_app.perfis_importados (
  usuario text primary key check (btrim(usuario) <> ''),
  nome text, email text, perfil text, permissoes jsonb not null,
  atualizado_em text
);
alter table cimento_app.perfis_importados enable row level security;
revoke all on cimento_app.perfis_importados from public,anon,authenticated,service_role;

-- Apenas durante a transição do banco de testes já existente.
do $transicao$
begin
  if to_regclass('cimento_migration.lotes') is not null then
    create table cimento_migration.partes_core (parte int primary key, dados bytea not null);
    alter table cimento_migration.partes_core enable row level security;
    revoke all on cimento_migration.partes_core from public,anon,authenticated,service_role;
  end if;
end $transicao$;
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

-- 32. Auditoria de execuções da importação relacional.
create table cimento_core.migracoes_relacionais_log (
  id bigint generated always as identity primary key,
  executado_em timestamptz not null default now(),
  origem text not null check (origem = 'firestore'),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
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

alter table cimento_core.pedidos
  add column ordem_legado bigint check (ordem_legado >= 0),
  add column cidade_relatorio text;

-- ============================================================================
-- 1. Colunas de ordenação e atributos auxiliares para projeção relacional sem perdas
-- ============================================================================

alter table cimento_core.configuracoes_operacionais
  add column core_revision bigint not null default 0,
  add column idempotency_cache jsonb not null default '{}'::jsonb
    check (jsonb_typeof(idempotency_cache) = 'object');

alter table cimento_core.vendedores
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column em_catalogo boolean not null default true;

alter table cimento_core.formas_pagamento
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column em_catalogo boolean not null default true;

alter table cimento_core.prazos_pagamento
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column em_catalogo boolean not null default true;

alter table cimento_core.motoristas
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0);

alter table cimento_core.vendedor_cidades
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0);

alter table cimento_core.regras_pagamento
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0);

alter table cimento_core.tabelas_frete
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0);

alter table cimento_core.pedidos_excluidos
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0);

alter table cimento_core.clientes
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.produtos
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.contas_financeiras
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.notas_fiscais
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.entradas_estoque
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column produto_codigo_legado text not null default '',
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.alocacoes_entrada
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.pedidos
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.pedido_itens
  add column produto_codigo_legado text not null default '',
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.movimentacoes_estoque
  add column produto_codigo_legado text not null default '',
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');

alter table cimento_core.recebiveis
  add column ordem_legado bigint check (ordem_legado is null or ordem_legado >= 0),
  add column atributos_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(atributos_extras) = 'object');
-- Etapa 2.2: Indexação estratégica (100% das FKs, filtros operacionais e agregações regionais)
-- e padronização de consultas SQL parametrizadas (sem N+1, preservando regras da main).

-- ============================================================================
-- 1. Índices de cobertura de chaves estrangeiras e filtros operacionais
-- ============================================================================

-- Territórios, cidades e vendedores
create index idx_cidades_regiao_preco_id
  on cimento_core.cidades (regiao_preco_id);
create index idx_cidades_uf_nome
  on cimento_core.cidades (uf, nome);

create index idx_vendedor_cidades_cidade_id
  on cimento_core.vendedor_cidades (cidade_id);
create index idx_vendedor_regioes_regiao_preco_id
  on cimento_core.vendedor_regioes (regiao_preco_id);

-- Regras de pagamento
create index idx_regras_pagamento_cidade_id
  on cimento_core.regras_pagamento (cidade_id);
create index idx_regras_pagamento_vendedor_id
  on cimento_core.regras_pagamento (vendedor_id);
create index idx_regras_pagamento_forma_pagamento_id
  on cimento_core.regras_pagamento (forma_pagamento_id);
create index idx_regras_pagamento_prazo_pagamento_id
  on cimento_core.regras_pagamento (prazo_pagamento_id);

-- Produtos e saldos
create index idx_produtos_marca_id
  on cimento_core.produtos (marca_id);
create index idx_produtos_nome_normalizado
  on cimento_core.produtos (nome_normalizado);

create index idx_estoque_saldos_unidade_estoque_id
  on cimento_core.estoque_saldos (unidade_estoque_id);

-- Clientes e últimos preços
create index idx_clientes_documento
  on cimento_core.clientes (documento)
  where documento <> '';
create index idx_clientes_nome_normalizado
  on cimento_core.clientes (nome_normalizado);
create index idx_clientes_cidade_id
  on cimento_core.clientes (cidade_id);
create index idx_clientes_vendedor_id
  on cimento_core.clientes (vendedor_id);
create index idx_clientes_forma_pagamento_id
  on cimento_core.clientes (forma_pagamento_id);

create index idx_cliente_ultimos_precos_produto_id
  on cimento_core.cliente_ultimos_precos (produto_id);

-- Fretes e notas fiscais
create index idx_tabelas_frete_cidade_id
  on cimento_core.tabelas_frete (cidade_id);

create index idx_notas_fiscais_unidade_destino_id
  on cimento_core.notas_fiscais (unidade_destino_id);
create index idx_notas_fiscais_data_emissao_numero
  on cimento_core.notas_fiscais (data_emissao desc, numero desc);

-- Entradas de estoque e alocações
create index idx_entradas_estoque_nota_fiscal_id
  on cimento_core.entradas_estoque (nota_fiscal_id);
create index idx_entradas_estoque_produto_data
  on cimento_core.entradas_estoque (produto_id, data_entrada desc);
create index idx_entradas_estoque_unidade_data
  on cimento_core.entradas_estoque (unidade_estoque_id, data_entrada desc);
create index idx_entradas_estoque_distribuicao_data
  on cimento_core.entradas_estoque (distribuicao_iniciada, data_entrada desc);

create index idx_alocacoes_entrada_entrada_tipo
  on cimento_core.alocacoes_entrada (entrada_estoque_id, tipo);
create index idx_alocacoes_entrada_pedido_id
  on cimento_core.alocacoes_entrada (pedido_id);
create index idx_alocacoes_entrada_unidade_estoque_id
  on cimento_core.alocacoes_entrada (unidade_estoque_id);

-- Pedidos e itens
create index idx_pedidos_data_status_entrega
  on cimento_core.pedidos (data_pedido desc, status_entrega);
create index idx_pedidos_cliente_data
  on cimento_core.pedidos (cliente_id, data_pedido desc);
create index idx_pedidos_cidade_data
  on cimento_core.pedidos (cidade_id, data_pedido desc);
create index idx_pedidos_vendedor_data
  on cimento_core.pedidos (vendedor_id, data_pedido desc);
create index idx_pedidos_unidade_status
  on cimento_core.pedidos (unidade_estoque_id, status_entrega);
create index idx_pedidos_forma_pagamento_id
  on cimento_core.pedidos (forma_pagamento_id);
create index idx_pedidos_entrada_origem_id
  on cimento_core.pedidos (entrada_origem_id);
create index idx_pedidos_carga_direta_data
  on cimento_core.pedidos (carga_direta, data_pedido desc);
create index idx_pedidos_data_painel_slot
  on cimento_core.pedidos (data_painel, slot_carga_diaria)
  where data_painel is not null;

create index idx_pedido_itens_produto_pedido
  on cimento_core.pedido_itens (produto_id, pedido_id);
create index idx_pedido_itens_unidade_estoque_id
  on cimento_core.pedido_itens (unidade_estoque_id);
create index idx_pedido_itens_entrada_origem_id
  on cimento_core.pedido_itens (entrada_origem_id);

-- Notas x Pedidos e Movimentações
create index idx_nota_fiscal_pedidos_pedido_id
  on cimento_core.nota_fiscal_pedidos (pedido_id);

create index idx_movimentacoes_estoque_produto_data
  on cimento_core.movimentacoes_estoque (produto_id, data_movimento desc);
create index idx_movimentacoes_estoque_unidade_data
  on cimento_core.movimentacoes_estoque (unidade_estoque_id, data_movimento desc);
create index idx_movimentacoes_estoque_pedido_id
  on cimento_core.movimentacoes_estoque (pedido_id);
create index idx_movimentacoes_estoque_entrada_id
  on cimento_core.movimentacoes_estoque (entrada_estoque_id);

-- Recebíveis
create index idx_recebiveis_pedido_id
  on cimento_core.recebiveis (pedido_id);
create index idx_recebiveis_status_vencimento
  on cimento_core.recebiveis (status, data_vencimento);
create index idx_recebiveis_cliente_status
  on cimento_core.recebiveis (cliente_id, status);
create index idx_recebiveis_vendedor_vencimento
  on cimento_core.recebiveis (vendedor_id, data_vencimento);
create index idx_recebiveis_forma_pagamento_id
  on cimento_core.recebiveis (forma_pagamento_id);
create index idx_recebiveis_conta_financeira_id
  on cimento_core.recebiveis (conta_financeira_id);

-- ============================================================================
-- 2. Índices estratégicos do Aditivo Comercial (Visitas & Pesquisas de Preço)
-- ============================================================================

create index idx_concorrentes_criado_por_auth_id
  on cimento_core.concorrentes (criado_por_auth_id);

create index idx_visitas_comerciais_cliente_data
  on cimento_core.visitas_comerciais (cliente_id, data_visita desc);
create index idx_visitas_comerciais_vendedor_data
  on cimento_core.visitas_comerciais (vendedor_id, data_visita desc);
create index idx_visitas_comerciais_cidade_data
  on cimento_core.visitas_comerciais (cidade_id, data_visita desc);
create index idx_visitas_comerciais_criado_por_auth_id
  on cimento_core.visitas_comerciais (criado_por_auth_id);

create index idx_pesquisas_preco_visita_id
  on cimento_core.pesquisas_preco (visita_id);
create index idx_pesquisas_preco_cliente_data
  on cimento_core.pesquisas_preco (cliente_id, data_pesquisa desc);
create index idx_pesquisas_preco_vendedor_data
  on cimento_core.pesquisas_preco (vendedor_id, data_pesquisa desc);
create index idx_pesquisas_preco_cidade_produto_marca_data
  on cimento_core.pesquisas_preco (cidade_id, produto_id, marca_id, data_pesquisa desc);
create index idx_pesquisas_preco_produto_data
  on cimento_core.pesquisas_preco (produto_id, data_pesquisa desc);
create index idx_pesquisas_preco_marca_data
  on cimento_core.pesquisas_preco (marca_id, data_pesquisa desc);
create index idx_pesquisas_preco_concorrente_data
  on cimento_core.pesquisas_preco (concorrente_id, data_pesquisa desc);
create index idx_pesquisas_preco_criado_por_auth_id
  on cimento_core.pesquisas_preco (criado_por_auth_id);

-- Índice parcial voltado à agregação analítica regional (apenas cotações válidas).
create index idx_pesquisas_preco_validas_agregacao
  on cimento_core.pesquisas_preco (data_pesquisa, cidade_id, marca_id, produto_id)
  include (preco_coletado, volume_amostral, vendedor_id)
  where status_validacao = 'valida';

create unique index ux_importacao_sha256 on cimento_core.migracoes_relacionais_log(sha256);

-- ============================================================================
-- 3. Consultas SQL parametrizadas padronizadas (zero N+1, paridade com a main)
-- ============================================================================

-- 3.1 Relatório de pedidos (equivalente relacional de projectReportOrders em relatorios/consultas.js).
create function cimento_core.consultar_saldos_estoque(
  p_unidade_codigo text default null,
  p_produto_id uuid default null
)
returns table (
  produto_id uuid,
  codigo_legado text,
  produto_nome text,
  fabrica text,
  unidade_codigo text,
  unidade_nome text,
  quantidade numeric(14, 4),
  estoque_minimo numeric(14, 4),
  abaixo_minimo boolean
)
language sql
stable
set search_path = ''
as $$
  select
    pr.id as produto_id,
    pr.codigo_legado,
    pr.nome as produto_nome,
    pr.fabrica,
    u.codigo as unidade_codigo,
    u.nome as unidade_nome,
    es.quantidade,
    pr.estoque_minimo,
    (es.quantidade < pr.estoque_minimo) as abaixo_minimo
  from cimento_core.estoque_saldos es
  join cimento_core.produtos pr on pr.id = es.produto_id
  join cimento_core.unidades_estoque u on u.id = es.unidade_estoque_id
  where pr.ativo is true
    and (p_unidade_codigo is null or u.codigo = p_unidade_codigo)
    and (p_produto_id is null or pr.id = p_produto_id)
  order by pr.nome, u.codigo
$$;

-- 3.4 Resumo parametrizado de recebíveis com saldo em aberto exato.
create function cimento_core.consultar_recebiveis_resumo(
  p_status text default null,
  p_vendedor_id uuid default null,
  p_vencimento_inicio date default null,
  p_vencimento_fim date default null,
  p_limite integer default 500,
  p_offset integer default 0
)
returns table (
  recebivel_id uuid,
  codigo_legado text,
  pedido_codigo text,
  cliente_nome text,
  vendedor_nome text,
  forma_pagamento text,
  conta_financeira text,
  parcela text,
  data_vencimento date,
  valor numeric(12, 2),
  valor_pago numeric(12, 2),
  saldo_aberto numeric(12, 2),
  status text,
  status_faturamento text,
  data_pagamento date
)
language sql
stable
set search_path = ''
as $$
  select
    r.id as recebivel_id,
    r.codigo_legado,
    r.pedido_codigo,
    r.cliente_nome,
    r.vendedor_nome,
    coalesce(fp.nome, r.forma_pagamento_nome) as forma_pagamento,
    coalesce(cf.nome, '') as conta_financeira,
    r.parcela,
    r.data_vencimento,
    r.valor,
    r.valor_pago,
    greatest(0, r.valor - r.valor_pago)::numeric(12, 2) as saldo_aberto,
    r.status,
    r.status_faturamento,
    r.data_pagamento
  from cimento_core.recebiveis r
  left join cimento_core.formas_pagamento fp on fp.id = r.forma_pagamento_id
  left join cimento_core.contas_financeiras cf on cf.id = r.conta_financeira_id
  where (p_status is null or r.status = p_status)
    and (p_vendedor_id is null or r.vendedor_id = p_vendedor_id)
    and (p_vencimento_inicio is null or r.data_vencimento >= p_vencimento_inicio)
    and (p_vencimento_fim is null or r.data_vencimento <= p_vencimento_fim)
  order by r.data_vencimento asc nulls last, r.codigo_legado asc
  limit greatest(coalesce(p_limite, 500), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- 3.5 Histórico cronológico unificado por cliente (Aditivo E.1 + E.2: visitas + pesquisas).
create function cimento_core.consultar_historico_comercial_cliente(
  p_cliente_id uuid,
  p_data_inicio date default null,
  p_data_fim date default null
)
returns table (
  evento_tipo text,
  evento_id uuid,
  visita_id uuid,
  data_evento date,
  vendedor_nome text,
  cidade_nome text,
  resumo text,
  marca_nome text,
  concorrente_nome text,
  preco_coletado numeric(14, 4),
  volume_amostral numeric(14, 4),
  modalidade_compra text,
  status text,
  observacoes text
)
language sql
stable
set search_path = ''
as $$
  select
    'visita'::text as evento_tipo,
    v.id as evento_id,
    v.id as visita_id,
    v.data_visita as data_evento,
    coalesce(vd.nome, '') as vendedor_nome,
    coalesce(c.nome, '') as cidade_nome,
    ('Visita (' || v.tipo_contato || ')')::text as resumo,
    null::text as marca_nome,
    null::text as concorrente_nome,
    null::numeric(14, 4) as preco_coletado,
    null::numeric(14, 4) as volume_amostral,
    null::text as modalidade_compra,
    v.status,
    v.observacoes
  from cimento_core.visitas_comerciais v
  left join cimento_core.vendedores vd on vd.id = v.vendedor_id
  left join cimento_core.cidades c on c.id = v.cidade_id
  where v.cliente_id = p_cliente_id
    and (p_data_inicio is null or v.data_visita >= p_data_inicio)
    and (p_data_fim is null or v.data_visita <= p_data_fim)

  union all

  select
    'pesquisa_preco'::text as evento_tipo,
    pp.id as evento_id,
    pp.visita_id,
    pp.data_pesquisa as data_evento,
    coalesce(vd.nome, '') as vendedor_nome,
    coalesce(c.nome, pp.praca, '') as cidade_nome,
    coalesce(pr.nome, m.nome) as resumo,
    m.nome as marca_nome,
    co.nome as concorrente_nome,
    pp.preco_coletado,
    pp.volume_amostral,
    pp.modalidade_compra,
    pp.status_validacao as status,
    pp.observacoes
  from cimento_core.pesquisas_preco pp
  join cimento_core.marcas m on m.id = pp.marca_id
  join cimento_core.concorrentes co on co.id = pp.concorrente_id
  left join cimento_core.produtos pr on pr.id = pp.produto_id
  left join cimento_core.vendedores vd on vd.id = pp.vendedor_id
  left join cimento_core.cidades c on c.id = pp.cidade_id
  where pp.cliente_id = p_cliente_id
    and (p_data_inicio is null or pp.data_pesquisa >= p_data_inicio)
    and (p_data_fim is null or pp.data_pesquisa <= p_data_fim)

  order by data_evento desc, evento_tipo asc, evento_id asc
$$;

-- 3.6 Inteligência territorial e médias ponderadas regionais (Aditivo E.3 + E.4 + base Fábrica E.5).
-- Considera EXCLUSIVAMENTE cotações válidas (status_validacao = 'valida') e não expõe PII de clientes.
create function cimento_core.consultar_medias_pesquisa_preco_regional(
  p_data_inicio date default null,
  p_data_fim date default null,
  p_vendedor_id uuid default null,
  p_regiao_preco_id uuid default null,
  p_cidade_id uuid default null,
  p_marca_id uuid default null,
  p_produto_id uuid default null
)
returns table (
  regiao_preco_id uuid,
  regiao_nome text,
  cidade_id uuid,
  cidade_nome text,
  uf text,
  marca_id uuid,
  marca_nome text,
  produto_id uuid,
  produto_nome text,
  total_coletas bigint,
  volume_amostral_cidade numeric(14, 4),
  preco_medio_simples_cidade numeric(14, 4),
  preco_medio_ponderado_cidade numeric(14, 4),
  volume_amostral_regional numeric(14, 4),
  preco_medio_ponderado_regional numeric(14, 4)
)
language sql
stable
set search_path = ''
as $$
  with amostras_validas as (
    select
      rp.id as regiao_preco_id,
      coalesce(rp.nome, 'Sem região') as regiao_nome,
      c.id as cidade_id,
      coalesce(c.nome, nullif(btrim(pp.praca), ''), 'Nao informada') as cidade_nome,
      coalesce(c.uf::text, '') as uf,
      m.id as marca_id,
      m.nome as marca_nome,
      pr.id as produto_id,
      coalesce(pr.nome, '') as produto_nome,
      pp.preco_coletado,
      pp.volume_amostral
    from cimento_core.pesquisas_preco pp
    join cimento_core.marcas m on m.id = pp.marca_id
    left join cimento_core.produtos pr on pr.id = pp.produto_id
    left join cimento_core.cidades c on c.id = pp.cidade_id
    left join cimento_core.regioes_preco rp on rp.id = c.regiao_preco_id
    where pp.status_validacao = 'valida'
      and (p_data_inicio is null or pp.data_pesquisa >= p_data_inicio)
      and (p_data_fim is null or pp.data_pesquisa <= p_data_fim)
      and (p_vendedor_id is null or pp.vendedor_id = p_vendedor_id)
      and (p_regiao_preco_id is null or rp.id = p_regiao_preco_id)
      and (p_cidade_id is null or c.id = p_cidade_id)
      and (p_marca_id is null or m.id = p_marca_id)
      and (p_produto_id is null or pr.id = p_produto_id)
  ),
  por_cidade as (
    select
      regiao_preco_id,
      regiao_nome,
      cidade_id,
      cidade_nome,
      uf,
      marca_id,
      marca_nome,
      produto_id,
      produto_nome,
      count(*) as total_coletas,
      sum(volume_amostral)::numeric(14, 4) as volume_amostral_cidade,
      round(avg(preco_coletado)::numeric, 4)::numeric(14, 4) as preco_medio_simples_cidade,
      round(
        (sum(preco_coletado * volume_amostral) / nullif(sum(volume_amostral), 0))::numeric,
        4
      )::numeric(14, 4) as preco_medio_ponderado_cidade,
      sum(preco_coletado * volume_amostral) as soma_ponderada_cidade
    from amostras_validas
    group by
      regiao_preco_id,
      regiao_nome,
      cidade_id,
      cidade_nome,
      uf,
      marca_id,
      marca_nome,
      produto_id,
      produto_nome
  )
  select
    pc.regiao_preco_id,
    pc.regiao_nome,
    pc.cidade_id,
    pc.cidade_nome,
    pc.uf,
    pc.marca_id,
    pc.marca_nome,
    pc.produto_id,
    pc.produto_nome,
    pc.total_coletas,
    pc.volume_amostral_cidade,
    pc.preco_medio_simples_cidade,
    pc.preco_medio_ponderado_cidade,
    sum(pc.volume_amostral_cidade) over (
      partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
    )::numeric(14, 4) as volume_amostral_regional,
    round(
      (
        sum(pc.soma_ponderada_cidade) over (
          partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
        )
        / nullif(
          sum(pc.volume_amostral_cidade) over (
            partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
          ),
          0
        )
      )::numeric,
      4
    )::numeric(14, 4) as preco_medio_ponderado_regional
  from por_cidade pc
  order by pc.regiao_nome, pc.cidade_nome, pc.marca_nome, pc.produto_nome
$$;

revoke all on all functions in schema cimento_core from public, anon, authenticated;
