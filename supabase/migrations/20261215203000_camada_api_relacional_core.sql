-- Etapa 4.1: Camada de API Relacional Segura conectando a interface modular ao schema cimento_core.
-- Preserva integralmente as 50 tabelas, as políticas RLS granulares da Etapa 3.2,
-- o RBAC da Etapa 3.3, o papel cimento_api (NOBYPASSRLS) e as regras de negócio da branch main.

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

-- ============================================================================
-- 2. Helpers privados controlados por RBAC para dicionários FK e configurações
-- ============================================================================

create function cimento_core.api_ensure_referencia_cidade(
  p_nome text,
  p_uf text default 'MG'
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (
    cimento_app.rls_allowed('write', 'clientes')
    or cimento_app.rls_allowed('write', 'operacional')
    or cimento_app.rls_allowed('write', 'fretes')
    or cimento_app.rls_allowed('write', 'configuracoes')
  ) then
    raise insufficient_privilege using message = 'Sem permissão para registrar cidade referenciada.';
  end if;
  return cimento_core.ensure_cidade(p_nome, p_uf);
end
$$;

create function cimento_core.api_ensure_referencia_vendedor(
  p_nome text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
begin
  if not (
    cimento_app.rls_allowed('write', 'clientes')
    or cimento_app.rls_allowed('write', 'operacional')
    or cimento_app.rls_allowed('write', 'configuracoes')
  ) then
    raise insufficient_privilege using message = 'Sem permissão para referenciar vendedor.';
  end if;
  if v_norm = '' or v_norm = 'nao informado' then
    return null;
  end if;
  insert into cimento_core.vendedores (nome, nome_normalizado, ativo, em_catalogo)
  values (v_nome, v_norm, true, false)
  on conflict (nome_normalizado) do update
    set ativo = true
  returning id into v_id;
  return v_id;
end
$$;

create function cimento_core.api_ensure_referencia_forma_pagamento(
  p_nome text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
begin
  if not (
    cimento_app.rls_allowed('write', 'clientes')
    or cimento_app.rls_allowed('write', 'operacional')
    or cimento_app.rls_allowed('write', 'configuracoes')
  ) then
    raise insufficient_privilege using message = 'Sem permissão para referenciar forma de pagamento.';
  end if;
  if v_norm = '' then
    return null;
  end if;
  insert into cimento_core.formas_pagamento (nome, nome_normalizado, ativo, em_catalogo)
  values (v_nome, v_norm, true, false)
  on conflict (nome_normalizado) do update
    set ativo = true
  returning id into v_id;
  return v_id;
end
$$;

create function cimento_core.api_ensure_referencia_prazo_pagamento(
  p_descricao text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_desc text := btrim(coalesce(p_descricao, ''));
  v_norm text := cimento_core.normalize_key(v_desc);
  v_id uuid;
begin
  if not (
    cimento_app.rls_allowed('write', 'clientes')
    or cimento_app.rls_allowed('write', 'operacional')
    or cimento_app.rls_allowed('write', 'configuracoes')
  ) then
    raise insufficient_privilege using message = 'Sem permissão para referenciar prazo de pagamento.';
  end if;
  if v_norm = '' then
    return null;
  end if;
  insert into cimento_core.prazos_pagamento (descricao, descricao_normalizada, ativo, em_catalogo)
  values (v_desc, v_norm, true, false)
  on conflict (descricao_normalizada) do update
    set ativo = true
  returning id into v_id;
  return v_id;
end
$$;

create function cimento_core.api_limpar_referencias_auxiliares_orfas()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (
    cimento_app.rls_allowed('write', 'clientes')
    or cimento_app.rls_allowed('write', 'operacional')
    or cimento_app.rls_allowed('write', 'configuracoes')
  ) then
    raise insufficient_privilege using message = 'Sem permissão para reconciliar referências auxiliares.';
  end if;

  delete from cimento_core.vendedores v
  where not v.em_catalogo
    and not exists (select 1 from cimento_core.clientes c where c.ativo and c.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.pedidos p where p.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.recebiveis r where r.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.vendedor_cidades vc where vc.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.vendedor_regioes vr where vr.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.regras_pagamento rp where rp.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.visitas_comerciais vc where vc.vendedor_id = v.id)
    and not exists (select 1 from cimento_core.pesquisas_preco pp where pp.vendedor_id = v.id);

  delete from cimento_core.formas_pagamento fp
  where not fp.em_catalogo
    and not exists (select 1 from cimento_core.clientes c where c.ativo and c.forma_pagamento_id = fp.id)
    and not exists (select 1 from cimento_core.pedidos p where p.forma_pagamento_id = fp.id)
    and not exists (select 1 from cimento_core.recebiveis r where r.forma_pagamento_id = fp.id)
    and not exists (select 1 from cimento_core.regras_pagamento rp where rp.forma_pagamento_id = fp.id);

  delete from cimento_core.prazos_pagamento pp
  where not pp.em_catalogo
    and not exists (
      select 1 from cimento_core.clientes c
      where c.ativo and cimento_core.normalize_key(c.prazo_pagamento) = pp.descricao_normalizada
    )
    and not exists (select 1 from cimento_core.regras_pagamento rp where rp.prazo_pagamento_id = pp.id);
end
$$;

create function cimento_core.api_atualizar_config_operacional(
  p_key text,
  p_value jsonb,
  p_core_revision bigint default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reusable text[];
begin
  insert into cimento_core.configuracoes_operacionais (id)
  values (true)
  on conflict (id) do nothing;

  if p_key = '__touch_revision__' then
    if not cimento_app.rls_allowed('read', '') then
      raise insufficient_privilege;
    end if;
    if p_core_revision is not null then
      update cimento_core.configuracoes_operacionais
      set core_revision = p_core_revision
      where id;
    end if;
    return;
  end if;

  if p_key in ('manualStockSequence', 'reusableOrderIds') then
    if not cimento_app.rls_allowed('write', 'operacional') then
      raise insufficient_privilege using message = 'Sem permissão para alterar parâmetros operacionais.';
    end if;
    if p_key = 'manualStockSequence' then
      update cimento_core.configuracoes_operacionais
      set sequencia_estoque_manual = greatest(0, coalesce(cimento_core.safe_numeric(p_value #>> '{}', 0)::integer, 0))
      where id;
    else
      select coalesce(array_agg(btrim(elem)), '{}'::text[])
      into v_reusable
      from jsonb_array_elements_text(
        case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end
      ) as elem
      where btrim(elem) <> '';
      update cimento_core.configuracoes_operacionais
      set ids_pedido_reutilizaveis = v_reusable
      where id;
    end if;
    return;
  end if;

  if p_key = 'freightTypes' then
    if not cimento_app.rls_allowed('write', 'fretes') then
      raise insufficient_privilege using message = 'Sem permissão para alterar tipos de frete.';
    end if;
    update cimento_core.configuracoes_operacionais
    set tipos_frete_meta = case when jsonb_typeof(p_value) = 'object' then p_value else '{}'::jsonb end
    where id;
    return;
  end if;

  if not cimento_app.rls_allowed('write', 'configuracoes') then
    raise insufficient_privilege using message = 'Sem permissão para alterar configurações.';
  end if;

  if p_key = 'stockLockDate' then
    update cimento_core.configuracoes_operacionais
    set data_trava_estoque = cimento_core.safe_date(p_value #>> '{}')
    where id;
  elsif p_key = 'dashboardLockOverrides' then
    update cimento_core.configuracoes_operacionais
    set travas_dashboard = case when jsonb_typeof(p_value) = 'object' then p_value else '{}'::jsonb end
    where id;
  else
    update cimento_core.configuracoes_operacionais
    set metadados_legado = coalesce(metadados_legado, '{}'::jsonb) || jsonb_build_object(p_key, p_value)
    where id;
  end if;
end
$$;

create function cimento_core.api_gerenciar_idempotencia(
  p_modo text,
  p_chave text,
  p_payload_hash text,
  p_revisao bigint default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := cimento_app.rls_uid();
  v_clean text := btrim(coalesce(p_chave, ''));
  v_scoped text;
  v_cache jsonb;
  v_entry jsonb;
begin
  if v_uid is null or not cimento_app.rls_allowed('read', '') then
    raise insufficient_privilege using message = 'Acesso não autorizado ao Cimento & Cia.';
  end if;
  if v_clean = '' then
    return jsonb_build_object('hit', false);
  end if;

  insert into cimento_core.configuracoes_operacionais (id)
  values (true)
  on conflict (id) do nothing;

  v_scoped := v_uid::text || ':' || v_clean;
  select idempotency_cache into v_cache
  from cimento_core.configuracoes_operacionais
  where id
  for update;

  if p_modo = 'check' then
    v_entry := v_cache -> v_scoped;
    if v_entry is null then
      return jsonb_build_object('hit', false);
    end if;
    if coalesce(v_entry ->> 'hash', '') is distinct from coalesce(p_payload_hash, '') then
      raise sqlstate '23505'
        using message = 'Chave de idempotência já utilizada para outra alteração.';
    end if;
    return jsonb_build_object(
      'hit', true,
      'revision', (v_entry ->> 'revision')::bigint
    );
  elsif p_modo = 'store' then
    with entries as (
      select key, value
      from jsonb_each(coalesce(v_cache, '{}'::jsonb) - v_scoped)
      order by coalesce(value ->> 'at', '') desc
      limit 199
    )
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    into v_cache
    from entries;

    update cimento_core.configuracoes_operacionais
    set idempotency_cache = v_cache || jsonb_build_object(
      v_scoped,
      jsonb_build_object(
        'hash', p_payload_hash,
        'revision', p_revisao,
        'at', to_jsonb(now())
      )
    )
    where id;
    return jsonb_build_object('stored', true);
  end if;

  raise exception 'Modo de idempotência inválido.';
end
$$;

-- ============================================================================
-- 3. Cálculo relacional de saldos de estoque e sincronização cimento_core
-- ============================================================================

create function cimento_core.recalcular_saldos_estoque_relacional()
returns void
language plpgsql
set search_path = ''
as $$
begin
  delete from cimento_core.estoque_saldos es
  using cimento_core.produtos p
  where p.id = es.produto_id and not p.ativo;

  insert into cimento_core.estoque_saldos (produto_id, unidade_estoque_id, quantidade)
  with active_products as (
    select
      p.id,
      p.codigo_legado as code,
      cimento_core.normalize_product_key(p.nome) as name_key
    from cimento_core.produtos p
    where p.ativo
  ),
  entry_rows as (
    select
      coalesce(pr.codigo_legado, nullif(ee.produto_codigo_legado, '')) as product_id,
      cimento_core.normalize_product_key(ee.produto_nome) as product_name,
      ua.codigo as location,
      ae.quantidade as qty
    from cimento_core.entradas_estoque ee
    left join cimento_core.produtos pr on pr.id = ee.produto_id
    join cimento_core.alocacoes_entrada ae on ae.entrada_estoque_id = ee.id
    join cimento_core.unidades_estoque ua on ua.id = ae.unidade_estoque_id
    where ae.tipo = 'stock'
      and not exists (
        select 1 from cimento_core.chaves_excluidas ce
        where ce.categoria = 'manual_stock_entry' and ce.chave = ee.codigo_legado
      )
    union all
    select
      coalesce(pr.codigo_legado, nullif(ee.produto_codigo_legado, '')),
      cimento_core.normalize_product_key(ee.produto_nome),
      ue.codigo,
      ee.quantidade
    from cimento_core.entradas_estoque ee
    left join cimento_core.produtos pr on pr.id = ee.produto_id
    join cimento_core.unidades_estoque ue on ue.id = ee.unidade_estoque_id
    where not ee.distribuicao_iniciada
      and not exists (select 1 from cimento_core.alocacoes_entrada ae where ae.entrada_estoque_id = ee.id)
      and ue.codigo in ('Divinopolis', 'Arcos')
      and not exists (
        select 1 from cimento_core.chaves_excluidas ce
        where ce.categoria = 'manual_stock_entry' and ce.chave = ee.codigo_legado
      )
  ),
  order_rows as (
    select
      coalesce(pr.codigo_legado, nullif(pi.produto_codigo_legado, '')) as product_id,
      cimento_core.normalize_product_key(pi.produto_nome) as product_name,
      case
        when lower(coalesce(ui.codigo, up.codigo, 'Divinopolis')) = 'arcos' then 'Arcos'
        else 'Divinopolis'
      end as location,
      -pi.quantidade as qty
    from cimento_core.pedidos p
    join cimento_core.pedido_itens pi on pi.pedido_id = p.id
    left join cimento_core.produtos pr on pr.id = pi.produto_id
    left join cimento_core.unidades_estoque ui on ui.id = pi.unidade_estoque_id
    left join cimento_core.unidades_estoque up on up.id = p.unidade_estoque_id
    where p.status_entrega = 'Entregue'
      and not p.carga_direta
      and p.entrada_origem_id is null
      and p.nota_origem = ''
  ),
  movements as (
    select * from entry_rows
    union all
    select * from order_rows
  )
  select
    ap.id,
    u.id,
    coalesce(sum(m.qty), 0)::numeric(14, 4)
  from active_products ap
  cross join cimento_core.unidades_estoque u
  left join movements m
    on (m.product_id = ap.code or (ap.name_key <> '' and m.product_name = ap.name_key))
   and lower(m.location) = lower(u.codigo)
  where u.codigo in ('Divinopolis', 'Arcos')
  group by ap.id, u.id
  on conflict (produto_id, unidade_estoque_id) do update
    set quantidade = excluded.quantidade;
end
$$;

-- Sincroniza os domínios alterados para o modelo relacional cimento_core sob RLS do executor.
create function cimento_core.aplicar_estado_relacional(
  p_raw_state jsonb,
  p_keys text[] default null,
  p_revision bigint default null
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_state jsonb := cimento_core.legacy_normalized_state(p_raw_state);
  v_all boolean := p_keys is null;
  v_touch_stock_balances boolean := false;
  v_unidade_div_id uuid := cimento_core.resolve_unidade_estoque('Divinopolis', true);
  v_unidade_arc_id uuid := cimento_core.resolve_unidade_estoque('Arcos', false);
  v_item jsonb;
  v_sub jsonb;
  v_ord bigint;
  v_sub_ord bigint;
  v_kv record;
  v_categoria text;
  v_chave_arr text;
  v_text text;
  v_doc text;
  v_chave text;
  v_tipo text;
  v_status text;
  v_cidade_id uuid;
  v_vendedor_id uuid;
  v_forma_id uuid;
  v_prazo_id uuid;
  v_marca_id uuid;
  v_produto_id uuid;
  v_unidade_id uuid;
  v_unidade_item_id uuid;
  v_nota_id uuid;
  v_entrada_id uuid;
  v_entrada_item_id uuid;
  v_pedido_id uuid;
  v_cliente_id uuid;
  v_conta_id uuid;
  v_id uuid;
  v_qty numeric;
  v_price numeric;
  v_val numeric;
  v_paid numeric;
  v_items_arr jsonb;
  v_extras jsonb;
  v_seen text[];
  v_seen_ids uuid[];
  v_key text;
begin
  -- 1. Tombstones (chaves_excluidas) somente das categorias tocadas
  for v_categoria, v_chave_arr in
    values
      ('product', 'deletedProductKeys'),
      ('manual_stock_entry', 'deletedManualStockEntryIds'),
      ('stock_movement', 'deletedStockMovementKeys'),
      ('customer', 'deletedCustomerKeys'),
      ('seller_city', 'deletedSellerCityKeys'),
      ('payment_rule', 'deletedPaymentRuleKeys')
  loop
    if v_all or v_chave_arr = any(p_keys) then
      delete from cimento_core.chaves_excluidas
      where categoria = v_categoria
        and chave not in (
          select btrim(elem)
          from jsonb_array_elements_text(
            case when jsonb_typeof(p_raw_state -> v_chave_arr) = 'array' then p_raw_state -> v_chave_arr else '[]'::jsonb end
          ) as elem
          where btrim(elem) <> ''
        );

      if jsonb_typeof(p_raw_state -> v_chave_arr) = 'array' then
        insert into cimento_core.chaves_excluidas (categoria, chave)
        select distinct v_categoria, btrim(elem)
        from jsonb_array_elements_text(p_raw_state -> v_chave_arr) as elem
        where btrim(elem) <> ''
        on conflict (categoria, chave) do nothing;
      end if;
    end if;
  end loop;

  -- 2. Configurações operacionais escalares/objetos tocados
  if v_all then
    perform cimento_core.api_atualizar_config_operacional('stockLockDate', to_jsonb(coalesce(p_raw_state ->> 'stockLockDate', '')));
    perform cimento_core.api_atualizar_config_operacional('manualStockSequence', coalesce(p_raw_state -> 'manualStockSequence', '0'::jsonb));
    perform cimento_core.api_atualizar_config_operacional('dashboardLockOverrides', coalesce(p_raw_state -> 'dashboardLockOverrides', '{}'::jsonb));
    perform cimento_core.api_atualizar_config_operacional('freightTypes', coalesce(p_raw_state -> 'freightTypes', '{}'::jsonb));
    perform cimento_core.api_atualizar_config_operacional('reusableOrderIds', coalesce(p_raw_state -> 'reusableOrderIds', '[]'::jsonb));
    for v_key in
      select key from jsonb_each(p_raw_state)
      where key not in (
        'usersConfig', 'customers', 'stock', 'orders', 'stockEntries', 'movements',
        'notes', 'receivables', 'financialAccounts', 'freightRates', 'drivers',
        'salespeople', 'sellerCities', 'paymentMethods', 'paymentTerms', 'paymentRules',
        'deletedOrders', 'deletedProductKeys', 'deletedManualStockEntryIds',
        'deletedStockMovementKeys', 'deletedCustomerKeys', 'deletedSellerCityKeys',
        'deletedPaymentRuleKeys', 'stockLockDate', 'manualStockSequence',
        'dashboardLockOverrides', 'freightTypes', 'reusableOrderIds'
      )
    loop
      perform cimento_core.api_atualizar_config_operacional(v_key, p_raw_state -> v_key);
    end loop;
  else
    foreach v_key in array p_keys loop
      if v_key not in (
        'usersConfig', 'customers', 'stock', 'orders', 'stockEntries', 'movements',
        'notes', 'receivables', 'financialAccounts', 'freightRates', 'drivers',
        'salespeople', 'sellerCities', 'paymentMethods', 'paymentTerms', 'paymentRules',
        'deletedOrders', 'deletedProductKeys', 'deletedManualStockEntryIds',
        'deletedStockMovementKeys', 'deletedCustomerKeys', 'deletedSellerCityKeys',
        'deletedPaymentRuleKeys'
      ) then
        perform cimento_core.api_atualizar_config_operacional(v_key, p_raw_state -> v_key);
      end if;
    end loop;
  end if;

  -- 3. Catálogo de vendedores (salespeople)
  if v_all or 'salespeople' = any(p_keys) then
    update cimento_core.vendedores set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(p_raw_state -> 'salespeople') = 'array' then
      for v_text, v_ord in
        select elem, ordinality - 1
        from jsonb_array_elements_text(p_raw_state -> 'salespeople') with ordinality as t(elem, ordinality)
      loop
        if cimento_core.normalize_key(v_text) not in ('', 'nao informado') then
          insert into cimento_core.vendedores (nome, nome_normalizado, ativo, em_catalogo, ordem_legado)
          values (btrim(v_text), cimento_core.normalize_key(v_text), true, true, v_ord)
          on conflict (nome_normalizado) do update set
            nome = excluded.nome,
            ativo = true,
            em_catalogo = true,
            ordem_legado = coalesce(cimento_core.vendedores.ordem_legado, excluded.ordem_legado);
        end if;
      end loop;
    end if;
  end if;

  -- 4. Motoristas (drivers)
  if v_all or 'drivers' = any(p_keys) then
    v_seen := '{}'::text[];
    if jsonb_typeof(p_raw_state -> 'drivers') = 'array' then
      for v_text, v_ord in
        select elem, ordinality - 1
        from jsonb_array_elements_text(p_raw_state -> 'drivers') with ordinality as t(elem, ordinality)
      loop
        v_chave := cimento_core.normalize_key(v_text);
        if v_chave <> '' then
          v_seen := array_append(v_seen, v_chave);
          insert into cimento_core.motoristas (nome, nome_normalizado, ativo, ordem_legado)
          values (btrim(v_text), v_chave, true, v_ord)
          on conflict (nome_normalizado) do update set
            nome = excluded.nome,
            ativo = true,
            ordem_legado = excluded.ordem_legado;
        end if;
      end loop;
    end if;
    delete from cimento_core.motoristas where not (nome_normalizado = any(v_seen));
  end if;

  -- 5. Formas de pagamento (paymentMethods)
  if v_all or 'paymentMethods' = any(p_keys) then
    update cimento_core.formas_pagamento set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(p_raw_state -> 'paymentMethods') = 'array' then
      for v_text, v_ord in
        select elem, ordinality - 1
        from jsonb_array_elements_text(p_raw_state -> 'paymentMethods') with ordinality as t(elem, ordinality)
      loop
        if cimento_core.normalize_key(v_text) <> '' then
          insert into cimento_core.formas_pagamento (nome, nome_normalizado, ativo, em_catalogo, ordem_legado)
          values (btrim(v_text), cimento_core.normalize_key(v_text), true, true, v_ord)
          on conflict (nome_normalizado) do update set
            nome = excluded.nome,
            ativo = true,
            em_catalogo = true,
            ordem_legado = coalesce(cimento_core.formas_pagamento.ordem_legado, excluded.ordem_legado);
        end if;
      end loop;
    end if;
  end if;

  -- 6. Prazos de pagamento (paymentTerms)
  if v_all or 'paymentTerms' = any(p_keys) then
    update cimento_core.prazos_pagamento set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(p_raw_state -> 'paymentTerms') = 'array' then
      for v_text, v_ord in
        select elem, ordinality - 1
        from jsonb_array_elements_text(p_raw_state -> 'paymentTerms') with ordinality as t(elem, ordinality)
      loop
        if cimento_core.normalize_key(v_text) <> '' then
          insert into cimento_core.prazos_pagamento (descricao, descricao_normalizada, ativo, em_catalogo, ordem_legado)
          values (btrim(v_text), cimento_core.normalize_key(v_text), true, true, v_ord)
          on conflict (descricao_normalizada) do update set
            descricao = excluded.descricao,
            ativo = true,
            em_catalogo = true,
            ordem_legado = coalesce(cimento_core.prazos_pagamento.ordem_legado, excluded.ordem_legado);
        end if;
      end loop;
    end if;
  end if;

  -- 7. Contas financeiras (financialAccounts)
  if v_all or 'financialAccounts' = any(p_keys) then
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'financialAccounts') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'financialAccounts') with ordinality
      loop
        v_chave := btrim(coalesce(v_item ->> 'id', ''));
        if v_chave = '' then
          v_chave := cimento_core.normalize_key(v_item ->> 'name');
        end if;
        if v_chave = '' then
          continue;
        end if;
        v_seen := array_append(v_seen, v_chave);
        v_extras := v_item - array['id', 'name', 'balance'];
        insert into cimento_core.contas_financeiras (codigo_legado, nome, saldo, ativo, ordem_legado, atributos_extras)
        values (
          v_chave,
          coalesce(nullif(btrim(v_item ->> 'name'), ''), v_chave),
          round(cimento_core.safe_numeric(v_item ->> 'balance', 0), 2),
          true,
          v_ord,
          v_extras
        )
        on conflict (codigo_legado) do update set
          nome = excluded.nome,
          saldo = excluded.saldo,
          ativo = true,
          ordem_legado = excluded.ordem_legado,
          atributos_extras = excluded.atributos_extras;
      end loop;
    end if;
    delete from cimento_core.contas_financeiras cf
    where not (cf.codigo_legado = any(v_seen))
      and not exists (select 1 from cimento_core.recebiveis r where r.conta_financeira_id = cf.id);
    update cimento_core.contas_financeiras cf
    set ativo = false, saldo = 0
    where not (cf.codigo_legado = any(v_seen));
  end if;

  -- 8. Carteira de cidades por vendedor (sellerCities)
  if v_all or 'sellerCities' = any(p_keys) then
    v_seen_ids := '{}'::uuid[];
    if jsonb_typeof(v_state -> 'sellerCities') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'sellerCities') with ordinality
      loop
        v_cidade_id := cimento_core.api_ensure_referencia_cidade(
          v_item ->> 'city',
          coalesce(nullif(btrim(v_item ->> 'uf'), ''), 'MG')
        );
        v_vendedor_id := cimento_core.api_ensure_referencia_vendedor(v_item ->> 'salesperson');
        if v_cidade_id is null or v_vendedor_id is null then
          continue;
        end if;
        insert into cimento_core.vendedor_cidades (codigo_legado, vendedor_id, cidade_id, principal, ordem_legado)
        values (nullif(btrim(v_item ->> 'id'), ''), v_vendedor_id, v_cidade_id, true, v_ord)
        on conflict (vendedor_id, cidade_id) do update set
          codigo_legado = coalesce(excluded.codigo_legado, cimento_core.vendedor_cidades.codigo_legado),
          principal = true,
          ordem_legado = excluded.ordem_legado
        returning id into v_id;
        v_seen_ids := array_append(v_seen_ids, v_id);
      end loop;
    end if;
    delete from cimento_core.vendedor_cidades where not (id = any(v_seen_ids));
  end if;

  -- 9. Regras de pagamento (paymentRules)
  if v_all or 'paymentRules' = any(p_keys) then
    v_seen_ids := '{}'::uuid[];
    if jsonb_typeof(v_state -> 'paymentRules') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'paymentRules') with ordinality
      loop
        v_tipo := lower(btrim(coalesce(v_item ->> 'type', 'city')));
        if v_tipo not in ('city', 'seller') then
          continue;
        end if;
        v_text := btrim(coalesce(v_item ->> 'reference', ''));
        v_forma_id := cimento_core.api_ensure_referencia_forma_pagamento(coalesce(v_item ->> 'payment', v_item ->> 'method'));
        v_prazo_id := cimento_core.api_ensure_referencia_prazo_pagamento(v_item ->> 'term');
        if v_text = '' or v_forma_id is null or v_prazo_id is null then
          continue;
        end if;
        v_cidade_id := case when v_tipo = 'city' then cimento_core.api_ensure_referencia_cidade(v_text, 'MG') else null end;
        v_vendedor_id := case when v_tipo = 'seller' then cimento_core.api_ensure_referencia_vendedor(v_text) else null end;
        insert into cimento_core.regras_pagamento (
          codigo_legado, tipo, referencia, referencia_normalizada,
          cidade_id, vendedor_id, forma_pagamento_id, prazo_pagamento_id, ordem_legado
        ) values (
          nullif(btrim(v_item ->> 'id'), ''),
          v_tipo,
          v_text,
          cimento_core.normalize_key(v_text),
          v_cidade_id,
          v_vendedor_id,
          v_forma_id,
          v_prazo_id,
          v_ord
        )
        on conflict (tipo, referencia_normalizada, forma_pagamento_id, prazo_pagamento_id) do update set
          codigo_legado = coalesce(excluded.codigo_legado, cimento_core.regras_pagamento.codigo_legado),
          cidade_id = coalesce(excluded.cidade_id, cimento_core.regras_pagamento.cidade_id),
          vendedor_id = coalesce(excluded.vendedor_id, cimento_core.regras_pagamento.vendedor_id),
          ordem_legado = excluded.ordem_legado
        returning id into v_id;
        v_seen_ids := array_append(v_seen_ids, v_id);
      end loop;
    end if;
    delete from cimento_core.regras_pagamento where not (id = any(v_seen_ids));
  end if;

  -- 10. Produtos (stock)
  if v_all or 'stock' = any(p_keys) or 'deletedProductKeys' = any(p_keys) then
    v_touch_stock_balances := true;
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'stock') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'stock') with ordinality
      loop
        v_text := btrim(regexp_replace(coalesce(v_item ->> 'product', ''), '\s*-\s*(divinopolis|arcos)\s*$', '', 'i'));
        if v_text = '' then
          continue;
        end if;
        v_chave := coalesce(nullif(btrim(v_item ->> 'id'), ''), 'prod-legado-' || v_ord::text);
        v_seen := array_append(v_seen, v_chave);
        v_marca_id := cimento_core.ensure_marca(v_item ->> 'factory');
        v_extras := v_item - array['id', 'product', 'factory', 'batch', 'min', 'qty', 'locations'];
        insert into cimento_core.produtos (
          codigo_legado, nome, nome_normalizado, fabrica, marca_id,
          lote, estoque_minimo, ativo, ordem_legado, atributos_extras
        ) values (
          v_chave,
          v_text,
          cimento_core.normalize_key(v_text),
          btrim(coalesce(v_item ->> 'factory', '')),
          v_marca_id,
          btrim(coalesce(v_item ->> 'batch', '')),
          greatest(0, cimento_core.safe_numeric(v_item ->> 'min', 100)),
          true,
          v_ord,
          v_extras
        )
        on conflict (codigo_legado) do update set
          nome = excluded.nome,
          nome_normalizado = excluded.nome_normalizado,
          fabrica = excluded.fabrica,
          marca_id = excluded.marca_id,
          lote = excluded.lote,
          estoque_minimo = excluded.estoque_minimo,
          ativo = true,
          ordem_legado = excluded.ordem_legado,
          atributos_extras = excluded.atributos_extras;
      end loop;
    end if;

    update cimento_core.produtos p
    set ativo = false
    where not (p.codigo_legado = any(v_seen));

    delete from cimento_core.estoque_saldos es
    using cimento_core.produtos p
    where p.id = es.produto_id and not p.ativo;

    delete from cimento_core.produtos p
    where not p.ativo
      and not coalesce(cimento_core.legacy_product_deleted(
        jsonb_build_object('id', p.codigo_legado, 'product', p.nome, 'factory', p.fabrica),
        p_raw_state
      ), false)
      and not exists (select 1 from cimento_core.pedido_itens pi where pi.produto_id = p.id)
      and not exists (select 1 from cimento_core.entradas_estoque ee where ee.produto_id = p.id)
      and not exists (select 1 from cimento_core.movimentacoes_estoque me where me.produto_id = p.id)
      and not exists (select 1 from cimento_core.cliente_ultimos_precos cp where cp.produto_id = p.id)
      and not exists (select 1 from cimento_core.pesquisas_preco pp where pp.produto_id = p.id);
  end if;

  -- 11. Clientes e últimos preços (customers)
  if v_all or 'customers' = any(p_keys) or 'deletedCustomerKeys' = any(p_keys)
     or (not v_all and 'paymentRules' = any(p_keys)) then
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'customers') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'customers') with ordinality
      loop
        v_doc := cimento_core.clean_digits(v_item ->> 'document');
        v_text := btrim(coalesce(v_item ->> 'name', ''));
        if v_text = '' and v_doc = '' then
          continue;
        end if;
        if v_text = '' then
          v_text := 'CLIENTE ' || v_doc;
        end if;
        v_chave := case
          when v_doc <> '' then 'doc:' || v_doc
          else 'nome:' || cimento_core.normalize_key(v_text)
        end;
        v_seen := array_append(v_seen, v_chave);
        v_cidade_id := cimento_core.api_ensure_referencia_cidade(
          v_item ->> 'city',
          coalesce(nullif(btrim(v_item ->> 'uf'), ''), 'MG')
        );
        v_vendedor_id := cimento_core.api_ensure_referencia_vendedor(v_item ->> 'salesperson');
        v_forma_id := cimento_core.api_ensure_referencia_forma_pagamento(v_item ->> 'payment');
        if btrim(coalesce(v_item ->> 'paymentTerm', '')) <> '' then
          perform cimento_core.api_ensure_referencia_prazo_pagamento(v_item ->> 'paymentTerm');
        end if;

        v_extras := v_item - array[
          'document', 'name', 'fantasy', 'address', 'street', 'number',
          'complement', 'neighborhood', 'zip', 'phone', 'city', 'uf',
          'salesperson', 'payment', 'paymentTerm', 'lastPrices'
        ];

        insert into cimento_core.clientes (
          chave_legado, documento, nome, nome_normalizado, nome_fantasia,
          endereco_completo, logradouro, numero, complemento, bairro, cep, telefone,
          cidade_id, cidade_nome, uf,
          vendedor_id, vendedor_nome,
          forma_pagamento_id, forma_pagamento_nome, prazo_pagamento,
          ativo, ordem_legado, atributos_extras
        ) values (
          v_chave,
          v_doc,
          v_text,
          cimento_core.normalize_key(v_text),
          btrim(coalesce(v_item ->> 'fantasy', '')),
          btrim(coalesce(v_item ->> 'address', '')),
          btrim(coalesce(v_item ->> 'street', '')),
          btrim(coalesce(v_item ->> 'number', '')),
          btrim(coalesce(v_item ->> 'complement', '')),
          btrim(coalesce(v_item ->> 'neighborhood', '')),
          btrim(coalesce(v_item ->> 'zip', '')),
          btrim(coalesce(v_item ->> 'phone', '')),
          v_cidade_id,
          btrim(coalesce(v_item ->> 'city', '')),
          upper(btrim(coalesce(v_item ->> 'uf', ''))),
          v_vendedor_id,
          btrim(coalesce(v_item ->> 'salesperson', '')),
          v_forma_id,
          btrim(coalesce(v_item ->> 'payment', '')),
          btrim(coalesce(v_item ->> 'paymentTerm', '')),
          true,
          v_ord,
          v_extras
        )
        on conflict (chave_legado) do update set
          documento = excluded.documento,
          nome = excluded.nome,
          nome_normalizado = excluded.nome_normalizado,
          nome_fantasia = excluded.nome_fantasia,
          endereco_completo = excluded.endereco_completo,
          logradouro = excluded.logradouro,
          numero = excluded.numero,
          complemento = excluded.complemento,
          bairro = excluded.bairro,
          cep = excluded.cep,
          telefone = excluded.telefone,
          cidade_id = excluded.cidade_id,
          cidade_nome = excluded.cidade_nome,
          uf = excluded.uf,
          vendedor_id = excluded.vendedor_id,
          vendedor_nome = excluded.vendedor_nome,
          forma_pagamento_id = excluded.forma_pagamento_id,
          forma_pagamento_nome = excluded.forma_pagamento_nome,
          prazo_pagamento = excluded.prazo_pagamento,
          ativo = true,
          ordem_legado = excluded.ordem_legado,
          atributos_extras = excluded.atributos_extras
        returning id into v_cliente_id;

        delete from cimento_core.cliente_ultimos_precos where cliente_id = v_cliente_id;
        if jsonb_typeof(v_item -> 'lastPrices') = 'object' then
          for v_kv in select key, value from jsonb_each_text(v_item -> 'lastPrices') loop
            v_price := cimento_core.safe_numeric(v_kv.value, -1);
            if btrim(v_kv.key) <> '' and v_price >= 0 then
              v_produto_id := cimento_core.resolve_produto(v_kv.key, v_kv.key);
              insert into cimento_core.cliente_ultimos_precos (
                cliente_id, produto_id, produto_chave, ultimo_preco
              ) values (
                v_cliente_id, v_produto_id, btrim(v_kv.key), round(v_price, 4)
              )
              on conflict (cliente_id, produto_chave) do update set
                produto_id = excluded.produto_id,
                ultimo_preco = excluded.ultimo_preco;
            end if;
          end loop;
        end if;
      end loop;
    end if;

    update cimento_core.clientes c
    set ativo = false
    where not (c.chave_legado = any(v_seen));

    delete from cimento_core.clientes c
    where not c.ativo
      and not cimento_core.legacy_customer_deleted(
        jsonb_build_object('document', c.documento, 'name', c.nome),
        p_raw_state
      )
      and not exists (select 1 from cimento_core.pedidos p where p.cliente_id = c.id)
      and not exists (select 1 from cimento_core.recebiveis r where r.cliente_id = c.id)
      and not exists (select 1 from cimento_core.visitas_comerciais vc where vc.cliente_id = c.id)
      and not exists (select 1 from cimento_core.pesquisas_preco pp where pp.cliente_id = c.id);
  end if;

  -- 12. Tabelas de frete (freightRates)
  if v_all or 'freightRates' = any(p_keys) then
    v_seen_ids := '{}'::uuid[];
    if jsonb_typeof(v_state -> 'freightRates') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'freightRates') with ordinality
      loop
        v_tipo := lower(btrim(coalesce(v_item ->> 'type', 'entrega')));
        if v_tipo not in ('entrega', 'retorno', 'galpao') then
          v_tipo := 'entrega';
        end if;
        v_text := btrim(split_part(coalesce(v_item ->> 'city', ''), '/', 1));
        if v_text = '' then
          continue;
        end if;
        v_cidade_id := cimento_core.api_ensure_referencia_cidade(v_text, 'MG');
        insert into cimento_core.tabelas_frete (
          codigo_legado, tipo, cidade_id, cidade_nome, cidade_normalizada, valor, ordem_legado
        ) values (
          nullif(btrim(v_item ->> 'id'), ''),
          v_tipo,
          v_cidade_id,
          v_text,
          cimento_core.normalize_key(v_text),
          round(greatest(0, cimento_core.safe_numeric(v_item ->> 'value', 0)), 2),
          v_ord
        )
        on conflict (tipo, cidade_normalizada) do update set
          codigo_legado = coalesce(excluded.codigo_legado, cimento_core.tabelas_frete.codigo_legado),
          cidade_id = excluded.cidade_id,
          cidade_nome = excluded.cidade_nome,
          valor = excluded.valor,
          ordem_legado = excluded.ordem_legado
        returning id into v_id;
        v_seen_ids := array_append(v_seen_ids, v_id);
      end loop;
    end if;
    delete from cimento_core.tabelas_frete where not (id = any(v_seen_ids));
  end if;

  -- 13. Notas fiscais (notes) — fase 1 (cabeçalhos)
  if v_all or 'notes' = any(p_keys) then
    v_seen_ids := '{}'::uuid[];
    if jsonb_typeof(v_state -> 'notes') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'notes') with ordinality
      loop
        v_chave := btrim(coalesce(v_item ->> 'number', v_item ->> 'invoice', v_item ->> 'nf', v_item ->> 'nota', ''));
        v_text := coalesce(nullif(btrim(v_item ->> 'supplier'), ''), 'Fornecedor nao informado');
        if v_chave = '' then
          continue;
        end if;
        v_unidade_id := cimento_core.resolve_unidade_estoque(v_item ->> 'location', false);
        v_extras := v_item - array[
          'number', 'invoice', 'nf', 'nota', 'supplier', 'issue', 'date',
          'emissionDate', 'ovNumber', 'factoryOrder', 'loadedBy', 'location',
          'items', 'status', 'observation'
        ];
        insert into cimento_core.notas_fiscais (
          numero, fornecedor, fornecedor_normalizado, data_emissao,
          numero_ov, pedido_fabrica, motorista_nome, unidade_destino_id,
          quantidade_itens, status, observacao, ordem_legado, atributos_extras
        ) values (
          v_chave,
          v_text,
          cimento_core.normalize_key(v_text),
          cimento_core.safe_date(coalesce(v_item ->> 'issue', v_item ->> 'date', v_item ->> 'emissionDate')),
          btrim(coalesce(v_item ->> 'ovNumber', '')),
          btrim(coalesce(v_item ->> 'factoryOrder', '')),
          btrim(coalesce(v_item ->> 'loadedBy', '')),
          v_unidade_id,
          greatest(0, coalesce(cimento_core.safe_numeric(v_item ->> 'items', 1)::integer, 1)),
          coalesce(nullif(btrim(v_item ->> 'status'), ''), 'Importada'),
          btrim(coalesce(v_item ->> 'observation', '')),
          v_ord,
          v_extras
        )
        on conflict (numero, fornecedor_normalizado) do update set
          data_emissao = coalesce(excluded.data_emissao, cimento_core.notas_fiscais.data_emissao),
          numero_ov = excluded.numero_ov,
          pedido_fabrica = excluded.pedido_fabrica,
          motorista_nome = excluded.motorista_nome,
          unidade_destino_id = excluded.unidade_destino_id,
          quantidade_itens = excluded.quantidade_itens,
          status = excluded.status,
          observacao = excluded.observacao,
          ordem_legado = excluded.ordem_legado,
          atributos_extras = excluded.atributos_extras
        returning id into v_id;
        v_seen_ids := array_append(v_seen_ids, v_id);
      end loop;
    end if;
    delete from cimento_core.notas_fiscais where not (id = any(v_seen_ids));
  end if;

  -- 14. Entradas de estoque (stockEntries) — fase 1 (cabeçalhos)
  if v_all or 'stockEntries' = any(p_keys) or 'deletedManualStockEntryIds' = any(p_keys) then
    v_touch_stock_balances := true;
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'stockEntries') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'stockEntries') with ordinality
      loop
        v_chave := coalesce(nullif(btrim(v_item ->> 'id'), ''), 'ENT-LEGADO-' || v_ord::text);
        if coalesce(p_raw_state -> 'deletedManualStockEntryIds', '[]'::jsonb) ? v_chave then
          continue;
        end if;
        v_seen := array_append(v_seen, v_chave);
        v_produto_id := cimento_core.resolve_produto(v_item ->> 'productId', v_item ->> 'product');
        v_unidade_id := cimento_core.resolve_unidade_estoque(coalesce(v_item ->> 'location', v_item ->> 'unit'), false);

        v_nota_id := null;
        if btrim(coalesce(v_item ->> 'invoice', '')) <> '' then
          select id into v_nota_id
          from cimento_core.notas_fiscais
          where numero = btrim(v_item ->> 'invoice')
            and fornecedor_normalizado = cimento_core.normalize_key(
              coalesce(nullif(btrim(v_item ->> 'supplier'), ''), 'Fornecedor nao informado')
            )
          limit 1;
        end if;

        v_tipo := nullif(lower(btrim(coalesce(v_item ->> 'movementType', ''))), '');
        if v_tipo is not null and v_tipo not in ('entrada', 'saida', 'ajuste') then
          v_tipo := null;
        end if;

        v_extras := v_item - array[
          'id', 'productId', 'product', 'location', 'unit', 'date', 'issue',
          'quantity', 'requestedQuantity', 'movementType', 'supplier', 'invoice',
          'ovNumber', 'factoryOrder', 'loadedBy', 'distributionStarted',
          'observation', 'manualToken', 'generatedOrderId', 'linkedOrderId', 'allocations'
        ];

        insert into cimento_core.entradas_estoque (
          codigo_legado, ordem_legado, nota_fiscal_id, produto_id, produto_codigo_legado, produto_nome,
          unidade_estoque_id, data_entrada, quantidade, quantidade_solicitada, tipo_movimento,
          fornecedor, numero_nota, numero_ov, pedido_fabrica, motorista_nome,
          distribuicao_iniciada, observacao, manual_token,
          pedido_gerado_codigo, pedido_vinculado_codigo, atributos_extras
        ) values (
          v_chave,
          v_ord,
          v_nota_id,
          v_produto_id,
          btrim(coalesce(v_item ->> 'productId', '')),
          btrim(coalesce(v_item ->> 'product', '')),
          v_unidade_id,
          cimento_core.safe_date(coalesce(v_item ->> 'date', v_item ->> 'issue')),
          cimento_core.safe_numeric(v_item ->> 'quantity', 0),
          case
            when v_item ? 'requestedQuantity' then cimento_core.safe_numeric(v_item ->> 'requestedQuantity', null)
            else null
          end,
          v_tipo,
          btrim(coalesce(v_item ->> 'supplier', '')),
          btrim(coalesce(v_item ->> 'invoice', '')),
          btrim(coalesce(v_item ->> 'ovNumber', '')),
          btrim(coalesce(v_item ->> 'factoryOrder', '')),
          btrim(coalesce(v_item ->> 'loadedBy', '')),
          coalesce((v_item ->> 'distributionStarted')::boolean, false)
            or (case when jsonb_typeof(v_item -> 'allocations') = 'array' then jsonb_array_length(v_item -> 'allocations') else 0 end) > 0,
          btrim(coalesce(v_item ->> 'observation', '')),
          btrim(coalesce(v_item ->> 'manualToken', '')),
          btrim(coalesce(v_item ->> 'generatedOrderId', '')),
          btrim(coalesce(v_item ->> 'linkedOrderId', '')),
          v_extras
        )
        on conflict (codigo_legado) do update set
          ordem_legado = excluded.ordem_legado,
          nota_fiscal_id = excluded.nota_fiscal_id,
          produto_id = excluded.produto_id,
          produto_codigo_legado = excluded.produto_codigo_legado,
          produto_nome = excluded.produto_nome,
          unidade_estoque_id = excluded.unidade_estoque_id,
          data_entrada = excluded.data_entrada,
          quantidade = excluded.quantidade,
          quantidade_solicitada = excluded.quantidade_solicitada,
          tipo_movimento = excluded.tipo_movimento,
          fornecedor = excluded.fornecedor,
          numero_nota = excluded.numero_nota,
          numero_ov = excluded.numero_ov,
          pedido_fabrica = excluded.pedido_fabrica,
          motorista_nome = excluded.motorista_nome,
          distribuicao_iniciada = excluded.distribuicao_iniciada,
          observacao = excluded.observacao,
          manual_token = excluded.manual_token,
          pedido_gerado_codigo = excluded.pedido_gerado_codigo,
          pedido_vinculado_codigo = excluded.pedido_vinculado_codigo,
          atributos_extras = excluded.atributos_extras;
      end loop;
    end if;
    delete from cimento_core.entradas_estoque where not (codigo_legado = any(v_seen));
  end if;

  -- 15. Pedidos e itens (orders)
  if v_all or 'orders' = any(p_keys) then
    v_touch_stock_balances := true;
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'orders') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'orders') with ordinality
      loop
        v_chave := btrim(coalesce(v_item ->> 'id', ''));
        if v_chave = '' then
          continue;
        end if;
        v_seen := array_append(v_seen, v_chave);

        v_cliente_id := cimento_core.resolve_cliente(
          coalesce(v_item ->> 'customerDoc', v_item ->> 'document'),
          v_item ->> 'customer'
        );
        v_cidade_id := null;
        v_text := 'MG';
        if v_cliente_id is not null then
          select cidade_id, coalesce(nullif(uf, ''), 'MG') into v_cidade_id, v_text
          from cimento_core.clientes where id = v_cliente_id;
        end if;
        if v_cidade_id is null then
          v_cidade_id := cimento_core.api_ensure_referencia_cidade(
            cimento_core.legacy_order_city(v_state, v_item),
            v_text
          );
        end if;
        v_vendedor_id := cimento_core.api_ensure_referencia_vendedor(v_item ->> 'salesperson');
        v_unidade_id := cimento_core.resolve_unidade_estoque(v_item ->> 'stockLocation', true);
        v_forma_id := cimento_core.api_ensure_referencia_forma_pagamento(v_item ->> 'payment');

        v_entrada_id := null;
        if btrim(coalesce(v_item ->> 'sourceEntryId', '')) <> '' then
          select id into v_entrada_id
          from cimento_core.entradas_estoque
          where codigo_legado = btrim(v_item ->> 'sourceEntryId')
          limit 1;
        end if;

        v_status := btrim(coalesce(v_item ->> 'deliveryStatus', ''));
        if v_status = '' then
          v_status := 'Entregue';
        elsif v_status in ('Em carregamento', 'Saiu para entrega') then
          v_status := 'Pedido';
        elsif v_status not in ('Pedido', 'Nao entregue', 'Entregue') then
          v_status := 'Pedido';
        end if;

        v_tipo := case when lower(btrim(coalesce(v_item ->> 'freightType', ''))) = 'retorno' then 'retorno' else 'entrega' end;

        v_extras := v_item - array[
          'id', 'customerDoc', 'document', 'customer', 'address', 'phone',
          'product', 'qty', 'price', 'value', 'date', 'payment', 'paymentTerm',
          'salesperson', 'freightType', 'pickupOrder', 'observation', 'status',
          'deliveryStatus', 'stockPosted', 'driver', 'deliveryForecast',
          'deliveryNote', 'panelDate', 'dailyLoadSlot', 'stockLocation',
          'directLoad', 'distributionPending', 'distributionComplete',
          'sourceInvoice', 'sourceFactoryOrder', 'sellerUser', 'sellerName',
          'sellerRole', 'items'
        ];

        insert into cimento_core.pedidos (
          codigo, ordem_legado, cidade_relatorio, cliente_id, cliente_documento, cliente_nome,
          endereco_entrega, telefone, cidade_id, vendedor_id, vendedor_nome,
          usuario_emissor, usuario_emissor_nome, usuario_emissor_perfil,
          unidade_estoque_id, forma_pagamento_id, forma_pagamento_nome, prazo_pagamento,
          tipo_frete, pedido_retira, carga_direta,
          data_pedido, previsao_entrega, data_painel, slot_carga_diaria, motorista_nome,
          status_financeiro, status_entrega, estoque_baixado,
          distribuicao_pendente, distribuicao_concluida,
          entrada_origem_id, nota_origem, pedido_fabrica_origem,
          produto_resumo, quantidade_total, preco_unitario_medio, valor_total,
          observacao, observacao_entrega, emitido_em, atributos_extras
        ) values (
          v_chave,
          v_ord,
          cimento_core.legacy_order_city(v_state, v_item),
          v_cliente_id,
          cimento_core.clean_digits(coalesce(v_item ->> 'customerDoc', v_item ->> 'document')),
          btrim(coalesce(v_item ->> 'customer', '')),
          btrim(coalesce(v_item ->> 'address', '')),
          btrim(coalesce(v_item ->> 'phone', '')),
          v_cidade_id,
          v_vendedor_id,
          coalesce(nullif(btrim(v_item ->> 'salesperson'), ''), 'Nao informado'),
          coalesce(nullif(btrim(v_item ->> 'sellerUser'), ''), 'nao-informado'),
          coalesce(nullif(btrim(v_item ->> 'sellerName'), ''), 'Nao informado'),
          coalesce(nullif(btrim(v_item ->> 'sellerRole'), ''), 'Responsavel nao informado'),
          v_unidade_id,
          v_forma_id,
          btrim(coalesce(v_item ->> 'payment', '')),
          btrim(coalesce(v_item ->> 'paymentTerm', '')),
          v_tipo,
          coalesce((v_item ->> 'pickupOrder')::boolean, false),
          coalesce((v_item ->> 'directLoad')::boolean, false)
            or btrim(coalesce(v_item ->> 'sourceEntryId', '')) <> ''
            or btrim(coalesce(v_item ->> 'sourceInvoice', '')) <> '',
          coalesce(cimento_core.safe_date(v_item ->> 'date'), current_date),
          cimento_core.safe_date(v_item ->> 'deliveryForecast'),
          cimento_core.safe_date(v_item ->> 'panelDate'),
          btrim(coalesce(v_item ->> 'dailyLoadSlot', '')),
          btrim(coalesce(v_item ->> 'driver', '')),
          case
            when coalesce(v_item ->> 'status', '') in ('Aberto', 'Parcial', 'Recebido', 'Cancelado')
              then v_item ->> 'status'
            else 'Aberto'
          end,
          v_status,
          case
            when btrim(coalesce(v_item ->> 'deliveryStatus', '')) = '' or v_status = 'Entregue' then true
            else coalesce((v_item ->> 'stockPosted')::boolean, false)
          end,
          coalesce((v_item ->> 'distributionPending')::boolean, false),
          coalesce((v_item ->> 'distributionComplete')::boolean, false),
          v_entrada_id,
          btrim(coalesce(v_item ->> 'sourceInvoice', '')),
          btrim(coalesce(v_item ->> 'sourceFactoryOrder', '')),
          btrim(coalesce(v_item ->> 'product', '')),
          greatest(0, cimento_core.safe_numeric(v_item ->> 'qty', 0)),
          greatest(0, cimento_core.safe_numeric(v_item ->> 'price', 0)),
          round(greatest(0, cimento_core.safe_numeric(v_item ->> 'value', 0)), 2),
          btrim(coalesce(v_item ->> 'observation', '')),
          btrim(coalesce(v_item ->> 'deliveryNote', '')),
          cimento_core.safe_timestamptz(v_item ->> 'issuedAt'),
          v_extras
        )
        on conflict (codigo) do update set
          ordem_legado = excluded.ordem_legado,
          cidade_relatorio = excluded.cidade_relatorio,
          cliente_id = excluded.cliente_id,
          cliente_documento = excluded.cliente_documento,
          cliente_nome = excluded.cliente_nome,
          endereco_entrega = excluded.endereco_entrega,
          telefone = excluded.telefone,
          cidade_id = excluded.cidade_id,
          vendedor_id = excluded.vendedor_id,
          vendedor_nome = excluded.vendedor_nome,
          usuario_emissor = excluded.usuario_emissor,
          usuario_emissor_nome = excluded.usuario_emissor_nome,
          usuario_emissor_perfil = excluded.usuario_emissor_perfil,
          unidade_estoque_id = excluded.unidade_estoque_id,
          forma_pagamento_id = excluded.forma_pagamento_id,
          forma_pagamento_nome = excluded.forma_pagamento_nome,
          prazo_pagamento = excluded.prazo_pagamento,
          tipo_frete = excluded.tipo_frete,
          pedido_retira = excluded.pedido_retira,
          carga_direta = excluded.carga_direta,
          data_pedido = excluded.data_pedido,
          previsao_entrega = excluded.previsao_entrega,
          data_painel = excluded.data_painel,
          slot_carga_diaria = excluded.slot_carga_diaria,
          motorista_nome = excluded.motorista_nome,
          status_financeiro = excluded.status_financeiro,
          status_entrega = excluded.status_entrega,
          estoque_baixado = excluded.estoque_baixado,
          distribuicao_pendente = excluded.distribuicao_pendente,
          distribuicao_concluida = excluded.distribuicao_concluida,
          entrada_origem_id = excluded.entrada_origem_id,
          nota_origem = excluded.nota_origem,
          pedido_fabrica_origem = excluded.pedido_fabrica_origem,
          produto_resumo = excluded.produto_resumo,
          quantidade_total = excluded.quantidade_total,
          preco_unitario_medio = excluded.preco_unitario_medio,
          valor_total = excluded.valor_total,
          observacao = excluded.observacao,
          observacao_entrega = excluded.observacao_entrega,
          emitido_em = excluded.emitido_em,
          atributos_extras = excluded.atributos_extras
        returning id into v_pedido_id;

        delete from cimento_core.pedido_itens where pedido_id = v_pedido_id;

        if (case when jsonb_typeof(v_item -> 'items') = 'array' then jsonb_array_length(v_item -> 'items') else 0 end) > 0 then
          v_items_arr := v_item -> 'items';
        elsif (case when jsonb_typeof(v_item -> 'directLoadItems') = 'array' then jsonb_array_length(v_item -> 'directLoadItems') else 0 end) > 0 then
          v_items_arr := v_item -> 'directLoadItems';
        else
          v_items_arr := jsonb_build_array(jsonb_build_object(
            'productId', coalesce(v_item ->> 'productId', ''),
            'product', coalesce(v_item ->> 'product', ''),
            'qty', coalesce(v_item -> 'qty', '0'::jsonb),
            'price', coalesce(v_item -> 'price', '0'::jsonb),
            'value', coalesce(v_item -> 'value', '0'::jsonb),
            'stockLocation', coalesce(v_item ->> 'stockLocation', ''),
            'sourceEntryId', coalesce(v_item ->> 'sourceEntryId', ''),
            'sourceInvoice', coalesce(v_item ->> 'sourceInvoice', ''),
            'sourceFactoryOrder', coalesce(v_item ->> 'sourceFactoryOrder', '')
          ));
        end if;

        for v_sub, v_sub_ord in
          select value, ordinality - 1
          from jsonb_array_elements(v_items_arr) with ordinality
        loop
          v_produto_id := cimento_core.resolve_produto(v_sub ->> 'productId', v_sub ->> 'product');
          v_unidade_item_id := cimento_core.resolve_unidade_estoque(
            coalesce(nullif(btrim(v_sub ->> 'stockLocation'), ''), v_item ->> 'stockLocation'),
            true
          );
          v_entrada_item_id := null;
          if btrim(coalesce(v_sub ->> 'sourceEntryId', '')) <> '' then
            select id into v_entrada_item_id
            from cimento_core.entradas_estoque
            where codigo_legado = btrim(v_sub ->> 'sourceEntryId')
            limit 1;
          end if;
          v_qty := greatest(0, cimento_core.safe_numeric(v_sub ->> 'qty', 0));
          v_price := greatest(0, cimento_core.safe_numeric(v_sub ->> 'price', 0));
          v_val := round(
            greatest(0, cimento_core.safe_numeric(v_sub ->> 'value', v_qty * v_price)),
            2
          );
          insert into cimento_core.pedido_itens (
            pedido_id, ordem, produto_id, produto_codigo_legado, produto_nome, unidade_estoque_id,
            entrada_origem_id, nota_origem, pedido_fabrica_origem,
            quantidade, preco_unitario, valor_total, origem_carga_direta,
            atributos_extras
          ) values (
            v_pedido_id,
            v_sub_ord::integer,
            v_produto_id,
            btrim(coalesce(v_sub ->> 'productId', '')),
            btrim(coalesce(v_sub ->> 'product', v_item ->> 'product', '')),
            v_unidade_item_id,
            coalesce(v_entrada_item_id, v_entrada_id),
            btrim(coalesce(v_sub ->> 'sourceInvoice', v_item ->> 'sourceInvoice', '')),
            btrim(coalesce(v_sub ->> 'sourceFactoryOrder', v_item ->> 'sourceFactoryOrder', '')),
            v_qty,
            v_price,
            v_val,
            coalesce((v_item ->> 'directLoad')::boolean, false) or coalesce(v_sub ? 'sourceEntryId', false),
            v_sub - array['productId', 'product', 'qty', 'price', 'value', 'stockLocation']
          );
        end loop;
      end loop;
    end if;

    -- Desanexa recebíveis órfãos caso apenas orders tenha sido enviado na alteração parcial
    if not v_all and not ('receivables' = any(p_keys)) then
      update cimento_core.recebiveis r
      set pedido_id = null
      from cimento_core.pedidos p
      where r.pedido_id = p.id and not (p.codigo = any(v_seen));
    end if;

    delete from cimento_core.pedidos where not (codigo = any(v_seen));
  end if;

  -- 16. Alocações de entradas de estoque (fase 2, após entradas e pedidos)
  if v_all or 'stockEntries' = any(p_keys) or 'orders' = any(p_keys) or 'deletedManualStockEntryIds' = any(p_keys) then
    v_touch_stock_balances := true;
    if jsonb_typeof(v_state -> 'stockEntries') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'stockEntries') with ordinality
      loop
        v_chave := coalesce(nullif(btrim(v_item ->> 'id'), ''), 'ENT-LEGADO-' || v_ord::text);
        select id into v_entrada_id from cimento_core.entradas_estoque where codigo_legado = v_chave;
        if v_entrada_id is null then
          continue;
        end if;
        delete from cimento_core.alocacoes_entrada where entrada_estoque_id = v_entrada_id;
        if (case when jsonb_typeof(v_item -> 'allocations') = 'array' then jsonb_array_length(v_item -> 'allocations') else 0 end) = 0 then
          continue;
        end if;

        for v_sub, v_sub_ord in
          select value, ordinality - 1
          from jsonb_array_elements(v_item -> 'allocations') with ordinality
        loop
          v_tipo := lower(btrim(coalesce(v_sub ->> 'type', 'order')));
          if v_tipo not in ('order', 'stock') then
            continue;
          end if;
          v_qty := cimento_core.safe_numeric(v_sub ->> 'qty', 0);
          if v_qty <= 0 then
            continue;
          end if;
          v_unidade_id := case
            when v_tipo = 'stock' then cimento_core.resolve_unidade_estoque(v_sub ->> 'location', true)
            else cimento_core.resolve_unidade_estoque(v_sub ->> 'location', false)
          end;
          v_pedido_id := null;
          if btrim(coalesce(v_sub ->> 'orderId', '')) <> '' then
            select id into v_pedido_id from cimento_core.pedidos where codigo = btrim(v_sub ->> 'orderId') limit 1;
          end if;

          v_extras := v_sub - array[
            'id', 'type', 'orderId', 'location', 'qty', 'customer', 'customerDoc', 'product'
          ];

          insert into cimento_core.alocacoes_entrada (
            codigo_legado, ordem_legado, entrada_estoque_id, tipo, pedido_id, pedido_codigo,
            unidade_estoque_id, quantidade, cliente_nome, cliente_documento, produto_nome, atributos_extras
          ) values (
            coalesce(nullif(btrim(v_sub ->> 'id'), ''), v_chave || '-ALOC-' || v_sub_ord::text),
            v_sub_ord,
            v_entrada_id,
            v_tipo,
            v_pedido_id,
            btrim(coalesce(v_sub ->> 'orderId', '')),
            v_unidade_id,
            v_qty,
            btrim(coalesce(v_sub ->> 'customer', '')),
            cimento_core.clean_digits(v_sub ->> 'customerDoc'),
            btrim(coalesce(v_sub ->> 'product', v_item ->> 'product', '')),
            v_extras
          )
          on conflict (codigo_legado) do update set
            ordem_legado = excluded.ordem_legado,
            entrada_estoque_id = excluded.entrada_estoque_id,
            tipo = excluded.tipo,
            pedido_id = excluded.pedido_id,
            pedido_codigo = excluded.pedido_codigo,
            unidade_estoque_id = excluded.unidade_estoque_id,
            quantidade = excluded.quantidade,
            cliente_nome = excluded.cliente_nome,
            cliente_documento = excluded.cliente_documento,
            produto_nome = excluded.produto_nome,
            atributos_extras = excluded.atributos_extras;
        end loop;
      end loop;
    end if;
  end if;

  -- 17. Vínculos N:M Nota Fiscal <-> Pedido (fase 2, após notas e pedidos)
  if v_all or 'notes' = any(p_keys) or 'orders' = any(p_keys) then
    delete from cimento_core.nota_fiscal_pedidos;
    if jsonb_typeof(v_state -> 'notes') = 'array' then
      for v_item in select value from jsonb_array_elements(v_state -> 'notes') loop
        v_chave := btrim(coalesce(v_item ->> 'number', v_item ->> 'invoice', v_item ->> 'nf', v_item ->> 'nota', ''));
        v_text := coalesce(nullif(btrim(v_item ->> 'supplier'), ''), 'Fornecedor nao informado');
        if v_chave = '' then
          continue;
        end if;
        select id into v_nota_id
        from cimento_core.notas_fiscais
        where numero = v_chave
          and fornecedor_normalizado = cimento_core.normalize_key(v_text)
        limit 1;
        if v_nota_id is null then
          continue;
        end if;

        if jsonb_typeof(v_item -> 'linkedOrderIds') = 'array' then
          insert into cimento_core.nota_fiscal_pedidos (nota_fiscal_id, pedido_id)
          select distinct v_nota_id, p.id
          from jsonb_array_elements_text(v_item -> 'linkedOrderIds') as ord_code
          join cimento_core.pedidos p on p.codigo = btrim(ord_code)
          on conflict (nota_fiscal_id, pedido_id) do nothing;
        end if;

        if btrim(coalesce(v_item ->> 'linkedOrderId', '')) <> '' then
          insert into cimento_core.nota_fiscal_pedidos (nota_fiscal_id, pedido_id)
          select v_nota_id, p.id
          from cimento_core.pedidos p
          where p.codigo = btrim(v_item ->> 'linkedOrderId')
          on conflict (nota_fiscal_id, pedido_id) do nothing;
        end if;
      end loop;
    end if;
  end if;

  -- 18. Movimentações de estoque (movements)
  if v_all or 'movements' = any(p_keys) then
    delete from cimento_core.movimentacoes_estoque;
    if jsonb_typeof(v_state -> 'movements') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'movements') with ordinality
      loop
        v_produto_id := cimento_core.resolve_produto(v_item ->> 'productId', v_item ->> 'product');
        v_unidade_id := null;
        if cimento_core.normalize_key(v_item ->> 'op') like '%divinopolis%' then
          v_unidade_id := v_unidade_div_id;
        elsif cimento_core.normalize_key(v_item ->> 'op') like '%arcos%' then
          v_unidade_id := v_unidade_arc_id;
        end if;
        v_extras := v_item - array['date', 'op', 'product', 'productId', 'qty'];
        insert into cimento_core.movimentacoes_estoque (
          ordem_legado, data_movimento, operacao, produto_id, produto_codigo_legado,
          produto_nome, unidade_estoque_id, quantidade, atributos_extras
        ) values (
          v_ord,
          coalesce(cimento_core.safe_date(v_item ->> 'date'), current_date),
          coalesce(nullif(btrim(v_item ->> 'op'), ''), 'Movimentacao legada'),
          v_produto_id,
          btrim(coalesce(v_item ->> 'productId', '')),
          btrim(coalesce(v_item ->> 'product', '')),
          v_unidade_id,
          cimento_core.safe_numeric(v_item ->> 'qty', 0),
          v_extras
        );
      end loop;
    end if;
  end if;

  -- 19. Recebíveis (receivables)
  if v_all or 'receivables' = any(p_keys) then
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'receivables') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'receivables') with ordinality
      loop
        v_chave := coalesce(
          nullif(btrim(v_item ->> 'id'), ''),
          coalesce(nullif(btrim(v_item ->> 'origin'), ''), 'REC') || '-P' || (v_ord + 1)::text
        );
        v_seen := array_append(v_seen, v_chave);
        v_pedido_id := null;
        if btrim(coalesce(v_item ->> 'origin', '')) <> '' then
          select id into v_pedido_id from cimento_core.pedidos where codigo = btrim(v_item ->> 'origin') limit 1;
        end if;
        v_cliente_id := cimento_core.resolve_cliente(null, v_item ->> 'customer');
        if v_cliente_id is null and v_pedido_id is not null then
          select cliente_id into v_cliente_id from cimento_core.pedidos where id = v_pedido_id;
        end if;
        v_vendedor_id := cimento_core.api_ensure_referencia_vendedor(v_item ->> 'salesperson');
        v_forma_id := cimento_core.api_ensure_referencia_forma_pagamento(v_item ->> 'payment');
        v_conta_id := null;
        if btrim(coalesce(v_item ->> 'accountId', '')) <> '' then
          select id into v_conta_id
          from cimento_core.contas_financeiras
          where codigo_legado = btrim(v_item ->> 'accountId')
          limit 1;
        end if;

        v_val := round(greatest(0, cimento_core.safe_numeric(v_item ->> 'value', 0)), 2);
        v_paid := least(v_val, cimento_core.legacy_receivable_paid(v_item));

        v_status := btrim(coalesce(v_item ->> 'status', 'Aberto'));
        if v_status not in ('Aberto', 'Parcial', 'Recebido', 'Cancelado') then
          v_status := case
            when v_val > 0 and v_paid >= v_val then 'Recebido'
            when v_paid > 0 then 'Parcial'
            else 'Aberto'
          end;
        end if;

        v_extras := v_item - array[
          'id', 'origin', 'customer', 'salesperson', 'payment',
          'installment', 'due', 'value', 'paidValue', 'status',
          'billingStatus', 'paymentDate', 'receivedBy', 'cancelledBy'
        ];

        insert into cimento_core.recebiveis (
          codigo_legado, ordem_legado, pedido_id, pedido_codigo, cliente_id, cliente_nome,
          vendedor_id, vendedor_nome, forma_pagamento_id, forma_pagamento_nome,
          conta_financeira_id, parcela, data_vencimento, valor, valor_pago,
          status, status_faturamento, data_pagamento,
          recebido_por, cancelado_por, cancelado_em, atributos_extras
        ) values (
          v_chave,
          v_ord,
          v_pedido_id,
          btrim(coalesce(v_item ->> 'origin', '')),
          v_cliente_id,
          btrim(coalesce(v_item ->> 'customer', '')),
          v_vendedor_id,
          coalesce(nullif(btrim(v_item ->> 'salesperson'), ''), 'Nao informado'),
          v_forma_id,
          btrim(coalesce(v_item ->> 'payment', '')),
          v_conta_id,
          coalesce(nullif(btrim(v_item ->> 'installment'), ''), '1/1'),
          cimento_core.safe_date(v_item ->> 'due'),
          v_val,
          v_paid,
          v_status,
          coalesce(nullif(btrim(v_item ->> 'billingStatus'), ''), 'Nao faturado'),
          cimento_core.safe_date(v_item ->> 'paymentDate'),
          btrim(coalesce(v_item ->> 'receivedBy', '')),
          btrim(coalesce(v_item ->> 'cancelledBy', '')),
          cimento_core.safe_timestamptz(v_item ->> 'cancelledAt'),
          v_extras
        )
        on conflict (codigo_legado) do update set
          ordem_legado = excluded.ordem_legado,
          pedido_id = excluded.pedido_id,
          pedido_codigo = excluded.pedido_codigo,
          cliente_id = excluded.cliente_id,
          cliente_nome = excluded.cliente_nome,
          vendedor_id = excluded.vendedor_id,
          vendedor_nome = excluded.vendedor_nome,
          forma_pagamento_id = excluded.forma_pagamento_id,
          forma_pagamento_nome = excluded.forma_pagamento_nome,
          conta_financeira_id = excluded.conta_financeira_id,
          parcela = excluded.parcela,
          data_vencimento = excluded.data_vencimento,
          valor = excluded.valor,
          valor_pago = excluded.valor_pago,
          status = excluded.status,
          status_faturamento = excluded.status_faturamento,
          data_pagamento = excluded.data_pagamento,
          recebido_por = excluded.recebido_por,
          cancelado_por = excluded.cancelado_por,
          cancelado_em = excluded.cancelado_em,
          atributos_extras = excluded.atributos_extras;
      end loop;
    end if;
    delete from cimento_core.recebiveis where not (codigo_legado = any(v_seen));
  end if;

  -- 20. Pedidos excluídos (deletedOrders)
  if v_all or 'deletedOrders' = any(p_keys) then
    v_seen := '{}'::text[];
    if jsonb_typeof(v_state -> 'deletedOrders') = 'array' then
      for v_item, v_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_state -> 'deletedOrders') with ordinality
      loop
        v_chave := btrim(coalesce(v_item ->> 'orderId', v_item ->> 'id', ''));
        if v_chave = '' then
          continue;
        end if;
        v_seen := array_append(v_seen, v_chave);
        insert into cimento_core.pedidos_excluidos (
          codigo_pedido, ordem_legado, motivo, excluido_por, excluido_em, payload_legado
        ) values (
          v_chave,
          v_ord,
          btrim(coalesce(v_item ->> 'reason', '')),
          btrim(coalesce(v_item ->> 'deletedBy', '')),
          cimento_core.safe_timestamptz(v_item ->> 'deletedAt'),
          case when jsonb_typeof(v_item) = 'object' then v_item else '{}'::jsonb end
        )
        on conflict (codigo_pedido) do update set
          ordem_legado = excluded.ordem_legado,
          motivo = excluded.motivo,
          excluido_por = excluded.excluido_por,
          excluido_em = excluded.excluido_em,
          payload_legado = excluded.payload_legado;
      end loop;
    end if;
    delete from cimento_core.pedidos_excluidos where not (codigo_pedido = any(v_seen));
  end if;

  -- 21. Reconciliação transacional de saldos de estoque e referências órfãs
  if v_touch_stock_balances then
    perform cimento_core.recalcular_saldos_estoque_relacional();
  end if;

  if v_all
     or 'customers' = any(p_keys)
     or 'orders' = any(p_keys)
     or 'receivables' = any(p_keys)
     or 'salespeople' = any(p_keys)
     or 'paymentMethods' = any(p_keys)
     or 'paymentTerms' = any(p_keys)
     or 'sellerCities' = any(p_keys)
     or 'paymentRules' = any(p_keys) then
    perform cimento_core.api_limpar_referencias_auxiliares_orfas();
  end if;

  if p_revision is not null then
    perform cimento_core.api_atualizar_config_operacional('__touch_revision__', 'null'::jsonb, p_revision);
  end if;
end
$$;

-- ============================================================================
-- 4. Projeção relacional cimento_core -> Contrato JSON da Interface
-- ============================================================================

create function cimento_core.projetar_dominio_relacional(p_key text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_cfg cimento_core.configuracoes_operacionais;
  v_result jsonb;
begin
  case p_key
    when 'stockLockDate' then
      select to_jsonb(coalesce(to_char(data_trava_estoque, 'YYYY-MM-DD'), ''))
      into v_result from cimento_core.configuracoes_operacionais where id;
      return coalesce(v_result, '""'::jsonb);

    when 'manualStockSequence' then
      select to_jsonb(coalesce(sequencia_estoque_manual, 0))
      into v_result from cimento_core.configuracoes_operacionais where id;
      return coalesce(v_result, '0'::jsonb);

    when 'dashboardLockOverrides' then
      select coalesce(travas_dashboard, '{}'::jsonb)
      into v_result from cimento_core.configuracoes_operacionais where id;
      return coalesce(v_result, '{}'::jsonb);

    when 'freightTypes' then
      select coalesce(tipos_frete_meta, '{}'::jsonb)
      into v_result from cimento_core.configuracoes_operacionais where id;
      return coalesce(v_result, '{}'::jsonb);

    when 'reusableOrderIds' then
      select coalesce(to_jsonb(ids_pedido_reutilizaveis), '[]'::jsonb)
      into v_result from cimento_core.configuracoes_operacionais where id;
      return coalesce(v_result, '[]'::jsonb);

    when 'deletedProductKeys' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'product';
      return v_result;

    when 'deletedManualStockEntryIds' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'manual_stock_entry';
      return v_result;

    when 'deletedStockMovementKeys' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'stock_movement';
      return v_result;

    when 'deletedCustomerKeys' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'customer';
      return v_result;

    when 'deletedSellerCityKeys' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'seller_city';
      return v_result;

    when 'deletedPaymentRuleKeys' then
      select coalesce(jsonb_agg(chave order by created_at asc, chave asc), '[]'::jsonb)
      into v_result from cimento_core.chaves_excluidas where categoria = 'payment_rule';
      return v_result;

    when 'deletedOrders' then
      select coalesce(
        jsonb_agg(
          pe.payload_legado || jsonb_build_object(
            'orderId', pe.codigo_pedido,
            'reason', pe.motivo,
            'deletedBy', pe.excluido_por
          )
          order by pe.ordem_legado asc nulls last, pe.created_at desc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.pedidos_excluidos pe;
      return v_result;

    when 'salespeople' then
      select coalesce(jsonb_agg(v.nome order by v.ordem_legado asc nulls last, v.created_at asc), '[]'::jsonb)
      into v_result
      from cimento_core.vendedores v
      where v.ativo and v.em_catalogo;
      return v_result;

    when 'drivers' then
      select coalesce(jsonb_agg(m.nome order by m.ordem_legado asc nulls last, m.created_at asc), '[]'::jsonb)
      into v_result
      from cimento_core.motoristas m
      where m.ativo;
      return v_result;

    when 'paymentMethods' then
      select coalesce(jsonb_agg(fp.nome order by fp.ordem_legado asc nulls last, fp.created_at asc), '[]'::jsonb)
      into v_result
      from cimento_core.formas_pagamento fp
      where fp.ativo and fp.em_catalogo;
      return v_result;

    when 'paymentTerms' then
      select coalesce(jsonb_agg(pp.descricao order by pp.ordem_legado asc nulls last, pp.created_at asc), '[]'::jsonb)
      into v_result
      from cimento_core.prazos_pagamento pp
      where pp.ativo and pp.em_catalogo;
      return v_result;

    when 'sellerCities' then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', coalesce(vc.codigo_legado, vc.id::text),
            'city', c.nome,
            'uf', btrim(c.uf::text),
            'salesperson', v.nome
          )
          order by vc.ordem_legado asc nulls last, vc.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.vendedor_cidades vc
      join cimento_core.vendedores v on v.id = vc.vendedor_id
      join cimento_core.cidades c on c.id = vc.cidade_id;
      return v_result;

    when 'paymentRules' then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', coalesce(rp.codigo_legado, rp.id::text),
            'type', rp.tipo,
            'reference', rp.referencia,
            'payment', fp.nome,
            'term', pp.descricao
          )
          order by rp.ordem_legado asc nulls last, rp.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.regras_pagamento rp
      join cimento_core.formas_pagamento fp on fp.id = rp.forma_pagamento_id
      join cimento_core.prazos_pagamento pp on pp.id = rp.prazo_pagamento_id;
      return v_result;

    when 'financialAccounts' then
      select coalesce(
        jsonb_agg(
          coalesce(cf.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'id', cf.codigo_legado,
            'name', cf.nome,
            'balance', trim_scale(cf.saldo)
          )
          order by cf.ordem_legado asc nulls last, cf.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.contas_financeiras cf
      where cf.ativo;
      return v_result;

    when 'freightRates' then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', coalesce(tf.codigo_legado, 'frete-' || tf.id::text),
            'type', tf.tipo,
            'city', tf.cidade_nome,
            'value', trim_scale(tf.valor)
          )
          order by tf.ordem_legado asc nulls last, tf.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.tabelas_frete tf;
      return v_result;

    when 'stock' then
      select coalesce(
        jsonb_agg(
          coalesce(p.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'id', p.codigo_legado,
            'product', p.nome,
            'factory', p.fabrica,
            'batch', p.lote,
            'min', trim_scale(p.estoque_minimo),
            'locations', jsonb_build_object(
              'Divinopolis', trim_scale(coalesce(es_div.quantidade, 0)),
              'Arcos', trim_scale(coalesce(es_arc.quantidade, 0))
            ),
            'qty', trim_scale(coalesce(es_div.quantidade, 0) + coalesce(es_arc.quantidade, 0))
          )
          order by p.ordem_legado asc nulls last, p.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.produtos p
      left join cimento_core.unidades_estoque u_div on u_div.codigo = 'Divinopolis'
      left join cimento_core.estoque_saldos es_div
        on es_div.produto_id = p.id and es_div.unidade_estoque_id = u_div.id
      left join cimento_core.unidades_estoque u_arc on u_arc.codigo = 'Arcos'
      left join cimento_core.estoque_saldos es_arc
        on es_arc.produto_id = p.id and es_arc.unidade_estoque_id = u_arc.id
      where p.ativo;
      return v_result;

    when 'customers' then
      select coalesce(
        jsonb_agg(
          coalesce(c.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'document', c.documento,
            'name', c.nome,
            'fantasy', c.nome_fantasia,
            'address', c.endereco_completo,
            'street', c.logradouro,
            'number', c.numero,
            'complement', c.complemento,
            'neighborhood', c.bairro,
            'zip', c.cep,
            'phone', c.telefone,
            'city', c.cidade_nome,
            'uf', c.uf,
            'salesperson', c.vendedor_nome,
            'payment', c.forma_pagamento_nome,
            'paymentTerm', c.prazo_pagamento,
            'lastPrices', coalesce((
              select jsonb_object_agg(cp.produto_chave, trim_scale(cp.ultimo_preco))
              from cimento_core.cliente_ultimos_precos cp
              where cp.cliente_id = c.id
            ), '{}'::jsonb)
          )
          order by c.ordem_legado asc nulls last, c.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.clientes c
      where c.ativo;
      return v_result;

    when 'orders' then
      select coalesce(
        jsonb_agg(
          coalesce(p.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'id', p.codigo,
            'customerDoc', p.cliente_documento,
            'customer', p.cliente_nome,
            'address', p.endereco_entrega,
            'phone', p.telefone,
            'productId', coalesce(
              nullif(p.atributos_extras ->> 'productId', ''),
              (
                select coalesce(pr1.codigo_legado, nullif(pi1.produto_codigo_legado, ''), '')
                from cimento_core.pedido_itens pi1
                left join cimento_core.produtos pr1 on pr1.id = pi1.produto_id
                where pi1.pedido_id = p.id
                order by pi1.ordem asc
                limit 1
              ),
              ''
            ),
            'product', p.produto_resumo,
            'qty', trim_scale(p.quantidade_total),
            'price', trim_scale(p.preco_unitario_medio),
            'value', trim_scale(p.valor_total),
            'date', to_char(p.data_pedido, 'YYYY-MM-DD'),
            'payment', p.forma_pagamento_nome,
            'paymentTerm', p.prazo_pagamento,
            'salesperson', p.vendedor_nome,
            'freightType', p.tipo_frete,
            'pickupOrder', p.pedido_retira,
            'observation', p.observacao,
            'status', p.status_financeiro,
            'deliveryStatus', p.status_entrega,
            'stockPosted', p.estoque_baixado,
            'driver', p.motorista_nome,
            'deliveryForecast', coalesce(to_char(p.previsao_entrega, 'YYYY-MM-DD'), ''),
            'deliveryNote', p.observacao_entrega,
            'panelDate', coalesce(to_char(p.data_painel, 'YYYY-MM-DD'), ''),
            'dailyLoadSlot', p.slot_carga_diaria,
            'stockLocation', coalesce(u.codigo, 'Divinopolis'),
            'directLoad', p.carga_direta,
            'distributionPending', p.distribuicao_pendente,
            'distributionComplete', p.distribuicao_concluida,
            'sourceEntryId', coalesce(ee.codigo_legado, nullif(p.atributos_extras ->> 'sourceEntryId', ''), ''),
            'sourceInvoice', p.nota_origem,
            'sourceFactoryOrder', p.pedido_fabrica_origem,
            'issuedAt', coalesce(
              p.atributos_extras ->> 'issuedAt',
              case when p.emitido_em is not null then to_jsonb(p.emitido_em) #>> '{}' else '' end
            ),
            'sellerUser', p.usuario_emissor,
            'sellerName', p.usuario_emissor_nome,
            'sellerRole', p.usuario_emissor_perfil,
            'items', coalesce((
              select jsonb_agg(
                coalesce(pi.atributos_extras, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
                  'productId', coalesce(pr.codigo_legado, nullif(pi.produto_codigo_legado, ''), ''),
                  'product', pi.produto_nome,
                  'qty', trim_scale(pi.quantidade),
                  'price', trim_scale(pi.preco_unitario),
                  'value', trim_scale(pi.valor_total),
                  'stockLocation', coalesce(ui.codigo, u.codigo, 'Divinopolis'),
                  'sourceEntryId', nullif(coalesce(eei.codigo_legado, pi.atributos_extras ->> 'sourceEntryId', ''), ''),
                  'sourceInvoice', nullif(pi.nota_origem, ''),
                  'sourceFactoryOrder', nullif(pi.pedido_fabrica_origem, '')
                ))
                order by pi.ordem asc
              )
              from cimento_core.pedido_itens pi
              left join cimento_core.produtos pr on pr.id = pi.produto_id
              left join cimento_core.unidades_estoque ui on ui.id = pi.unidade_estoque_id
              left join cimento_core.entradas_estoque eei on eei.id = pi.entrada_origem_id
              where pi.pedido_id = p.id
            ), '[]'::jsonb)
          )
          order by p.ordem_legado asc nulls last, p.data_pedido desc, p.codigo desc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.pedidos p
      left join cimento_core.unidades_estoque u on u.id = p.unidade_estoque_id
      left join cimento_core.entradas_estoque ee on ee.id = p.entrada_origem_id;
      return v_result;

    when 'stockEntries' then
      select coalesce(
        jsonb_agg(
          coalesce(ee.atributos_extras, '{}'::jsonb)
          || jsonb_build_object(
            'id', ee.codigo_legado,
            'productId', coalesce(pr.codigo_legado, nullif(ee.produto_codigo_legado, ''), ''),
            'product', ee.produto_nome,
            'location', coalesce(u.codigo, ''),
            'date', coalesce(to_char(ee.data_entrada, 'YYYY-MM-DD'), ''),
            'quantity', trim_scale(ee.quantidade),
            'supplier', ee.fornecedor,
            'invoice', ee.numero_nota,
            'ovNumber', ee.numero_ov,
            'factoryOrder', ee.pedido_fabrica,
            'loadedBy', ee.motorista_nome,
            'distributionStarted', ee.distribuicao_iniciada,
            'observation', ee.observacao,
            'manualToken', ee.manual_token,
            'generatedOrderId', ee.pedido_gerado_codigo,
            'linkedOrderId', ee.pedido_vinculado_codigo,
            'allocations', coalesce((
              select jsonb_agg(
                coalesce(ae.atributos_extras, '{}'::jsonb) || jsonb_build_object(
                  'id', ae.codigo_legado,
                  'type', ae.tipo,
                  'orderId', ae.pedido_codigo,
                  'location', coalesce(ua.codigo, ''),
                  'qty', trim_scale(ae.quantidade),
                  'customer', ae.cliente_nome,
                  'customerDoc', ae.cliente_documento,
                  'product', ae.produto_nome,
                  'sourceEntryId', ee.codigo_legado
                )
                order by ae.ordem_legado asc nulls last, ae.created_at asc
              )
              from cimento_core.alocacoes_entrada ae
              left join cimento_core.unidades_estoque ua on ua.id = ae.unidade_estoque_id
              where ae.entrada_estoque_id = ee.id
            ), '[]'::jsonb)
          )
          || case
            when ee.quantidade_solicitada is not null
              then jsonb_build_object('requestedQuantity', trim_scale(ee.quantidade_solicitada))
            else '{}'::jsonb
          end
          || case
            when ee.tipo_movimento is not null
              then jsonb_build_object('movementType', ee.tipo_movimento)
            else '{}'::jsonb
          end
          order by ee.ordem_legado asc nulls last, ee.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.entradas_estoque ee
      left join cimento_core.produtos pr on pr.id = ee.produto_id
      left join cimento_core.unidades_estoque u on u.id = ee.unidade_estoque_id;
      return v_result;

    when 'notes' then
      select coalesce(
        jsonb_agg(
          coalesce(nf.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'number', nf.numero,
            'supplier', nf.fornecedor,
            'issue', coalesce(to_char(nf.data_emissao, 'YYYY-MM-DD'), ''),
            'ovNumber', nf.numero_ov,
            'factoryOrder', nf.pedido_fabrica,
            'loadedBy', nf.motorista_nome,
            'location', coalesce(u.codigo, 'Divinopolis'),
            'items', nf.quantidade_itens,
            'status', nf.status,
            'observation', nf.observacao,
            'linkedOrderIds', coalesce((
              select jsonb_agg(p.codigo order by p.ordem_legado asc nulls last, p.codigo asc)
              from cimento_core.nota_fiscal_pedidos nfp
              join cimento_core.pedidos p on p.id = nfp.pedido_id
              where nfp.nota_fiscal_id = nf.id
            ), coalesce(nf.atributos_extras -> 'linkedOrderIds', '[]'::jsonb)),
            'linkedOrderId', coalesce(
              nullif(nf.atributos_extras ->> 'linkedOrderId', ''),
              (
                select p.codigo
                from cimento_core.nota_fiscal_pedidos nfp
                join cimento_core.pedidos p on p.id = nfp.pedido_id
                where nfp.nota_fiscal_id = nf.id
                order by p.ordem_legado asc nulls last, p.codigo asc
                limit 1
              ),
              ''
            )
          )
          order by nf.ordem_legado asc nulls last, nf.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.notas_fiscais nf
      left join cimento_core.unidades_estoque u on u.id = nf.unidade_destino_id;
      return v_result;

    when 'movements' then
      select coalesce(
        jsonb_agg(
          coalesce(me.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'date', to_char(me.data_movimento, 'YYYY-MM-DD'),
            'op', me.operacao,
            'product', me.produto_nome,
            'productId', coalesce(pr.codigo_legado, nullif(me.produto_codigo_legado, ''), ''),
            'qty', trim_scale(me.quantidade)
          )
          order by me.ordem_legado asc nulls last, me.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.movimentacoes_estoque me
      left join cimento_core.produtos pr on pr.id = me.produto_id;
      return v_result;

    when 'receivables' then
      select coalesce(
        jsonb_agg(
          coalesce(r.atributos_extras, '{}'::jsonb) || jsonb_build_object(
            'id', r.codigo_legado,
            'origin', r.pedido_codigo,
            'customer', r.cliente_nome,
            'salesperson', r.vendedor_nome,
            'payment', r.forma_pagamento_nome,
            'accountId', coalesce(cf.codigo_legado, nullif(r.atributos_extras ->> 'accountId', ''), ''),
            'installment', r.parcela,
            'due', coalesce(to_char(r.data_vencimento, 'YYYY-MM-DD'), ''),
            'value', trim_scale(r.valor),
            'paidValue', trim_scale(r.valor_pago),
            'status', r.status,
            'billingStatus', r.status_faturamento,
            'paymentDate', coalesce(to_char(r.data_pagamento, 'YYYY-MM-DD'), ''),
            'receivedBy', r.recebido_por,
            'cancelledBy', r.cancelado_por,
            'cancelledAt', coalesce(
              r.atributos_extras ->> 'cancelledAt',
              case when r.cancelado_em is not null then to_jsonb(r.cancelado_em) #>> '{}' else '' end
            )
          )
          order by r.ordem_legado asc nulls last, r.created_at asc
        ),
        '[]'::jsonb
      )
      into v_result
      from cimento_core.recebiveis r
      left join cimento_core.contas_financeiras cf on cf.id = r.conta_financeira_id;
      return v_result;

    else
      select * into v_cfg from cimento_core.configuracoes_operacionais where id;
      if found and v_cfg.metadados_legado ? p_key then
        return v_cfg.metadados_legado -> p_key;
      end if;
      return null;
  end case;
end
$$;

-- ============================================================================
-- 5. Funções Gateway da API (executadas como cimento_api com NOBYPASSRLS)
-- ============================================================================

create function cimento_app.cimento_api_health()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member cimento_app.members;
  v_workspace cimento_app.workspace;
  v_core_rev bigint;
begin
  v_member := cimento_app.require_member();
  select * into strict v_workspace from cimento_app.workspace where id for share;
  select core_revision into v_core_rev from cimento_core.configuracoes_operacionais where id;
  return jsonb_build_object(
    'status', 'ok',
    'schema', 'cimento_core',
    'revision', v_workspace.revision,
    'coreRevision', coalesce(v_core_rev, v_workspace.revision),
    'profile', cimento_app.profile_json(v_member)
  );
end
$$;

create function cimento_app.cimento_api_load(p_known_revision bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member cimento_app.members;
  v_workspace cimento_app.workspace;
  v_cfg cimento_core.configuracoes_operacionais;
  v_result jsonb := '{}'::jsonb;
  v_items jsonb;
  v_key text;
  v_meta record;
  v_core_keys constant text[] := array[
    'customers', 'stock', 'orders', 'stockEntries', 'movements', 'notes',
    'receivables', 'financialAccounts', 'freightRates', 'drivers',
    'salespeople', 'sellerCities', 'paymentMethods', 'paymentTerms',
    'paymentRules', 'deletedOrders', 'deletedProductKeys',
    'deletedManualStockEntryIds', 'deletedStockMovementKeys',
    'deletedCustomerKeys', 'deletedSellerCityKeys', 'deletedPaymentRuleKeys',
    'stockLockDate', 'manualStockSequence', 'dashboardLockOverrides',
    'freightTypes', 'reusableOrderIds'
  ];
begin
  v_member := cimento_app.require_member();
  select * into strict v_workspace from cimento_app.workspace where id for share;

  if p_known_revision = v_workspace.revision then
    return jsonb_build_object(
      'revision', v_workspace.revision,
      'unchanged', true,
      'schema', 'cimento_core',
      'profile', cimento_app.profile_json(v_member)
    );
  end if;

  if p_known_revision > v_workspace.revision then
    p_known_revision := null;
  end if;

  foreach v_key in array v_core_keys loop
    if p_known_revision is null
       or coalesce((v_workspace.key_revisions ->> v_key)::bigint, v_workspace.revision) > p_known_revision then
      v_result := v_result || jsonb_build_object(v_key, cimento_core.projetar_dominio_relacional(v_key));
    end if;
  end loop;

  select * into v_cfg from cimento_core.configuracoes_operacionais where id;
  if found and jsonb_typeof(v_cfg.metadados_legado) = 'object' then
    for v_meta in select * from jsonb_each(v_cfg.metadados_legado) loop
      if p_known_revision is null
         or coalesce((v_workspace.key_revisions ->> v_meta.key)::bigint, v_workspace.revision) > p_known_revision then
        v_result := v_result || jsonb_build_object(v_meta.key, v_meta.value);
      end if;
    end loop;
  end if;

  if v_member.administrator then
    select coalesce(jsonb_agg(cimento_app.profile_json(x) order by x.user_key), '[]'::jsonb)
    into v_items
    from cimento_app.members x
    where x.active;
  else
    v_items := jsonb_build_array(cimento_app.profile_json(v_member));
  end if;
  v_result := v_result || jsonb_build_object('usersConfig', v_items);

  return jsonb_build_object(
    'revision', v_workspace.revision,
    'state', v_result,
    'partial', p_known_revision is not null,
    'schema', 'cimento_core',
    'profile', cimento_app.profile_json(v_member)
  );
end
$$;

create function cimento_app.cimento_api_save(
  p_expected_revision bigint,
  p_changes jsonb,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member cimento_app.members;
  v_workspace cimento_app.workspace;
  v_change record;
  v_domain record;
  v_target text;
  v_allowed boolean;
  v_collection_length integer;
  v_changed_rows jsonb;
  v_row_count bigint;
  v_first_ordinal bigint;
  v_last_ordinal bigint;
  v_idemp_check jsonb;
  v_payload_hash text;
  v_changed_keys text[] := '{}'::text[];
  v_full_state jsonb := '{}'::jsonb;
  v_items jsonb;
begin
  v_member := cimento_app.require_member();

  if p_expected_revision is null or p_expected_revision < 0 then
    raise sqlstate '22023'
      using message = 'Revisão esperada obrigatória para gravação.';
  end if;

  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes ? 'usersConfig' then
    raise sqlstate '22023'
      using message = 'Alterações inválidas. Acessos devem ser alterados pelo endpoint de perfis.';
  end if;

  select * into strict v_workspace from cimento_app.workspace where id for update;

  if btrim(coalesce(p_idempotency_key, '')) <> '' then
    v_payload_hash := md5(p_changes::text);
    v_idemp_check := cimento_core.api_gerenciar_idempotencia(
      'check',
      p_idempotency_key,
      v_payload_hash
    );
    if (v_idemp_check ->> 'hit')::boolean is true then
      return jsonb_build_object(
        'revision', (v_idemp_check ->> 'revision')::bigint,
        'idempotentReplay', true,
        'schema', 'cimento_core'
      );
    end if;
  end if;

  if v_workspace.revision is distinct from p_expected_revision then
    raise sqlstate '40001'
      using message = 'Os dados foram alterados em outra sessão. Recarregue antes de salvar.';
  end if;

  for v_change in select * from jsonb_each(p_changes) loop
    v_allowed := v_member.administrator or case
      when v_change.key in ('customers', 'deletedCustomerKeys') then
        coalesce((v_member.permissions ->> 'clientes')::boolean, false)
        or coalesce((v_member.permissions ->> 'pedidos')::boolean, false)
      when v_change.key in (
        'orders', 'deletedOrders', 'reusableOrderIds', 'receivables', 'stock',
        'stockEntries', 'movements', 'deletedProductKeys',
        'deletedManualStockEntryIds', 'deletedStockMovementKeys',
        'manualStockSequence', 'notes'
      ) then
        coalesce((v_member.permissions ->> 'pedidos')::boolean, false)
        or coalesce((v_member.permissions ->> 'estoque')::boolean, false)
        or coalesce((v_member.permissions ->> 'notas')::boolean, false)
        or coalesce((v_member.permissions ->> 'logistica')::boolean, false)
        or coalesce((v_member.permissions ->> 'financeiro')::boolean, false)
        or coalesce((v_member.permissions ->> 'produtos')::boolean, false)
      when v_change.key = 'financialAccounts' then
        coalesce((v_member.permissions ->> 'financeiro')::boolean, false)
        or coalesce((v_member.permissions ->> 'configuracoes')::boolean, false)
      when v_change.key in ('freightRates', 'freightTypes') then
        coalesce((v_member.permissions ->> 'fretes')::boolean, false)
      else
        coalesce((v_member.permissions ->> 'configuracoes')::boolean, false)
    end;

    if not v_allowed then
      raise insufficient_privilege
        using message = 'Sem permissão para alterar este conjunto de dados.';
    end if;

    v_changed_keys := array_append(v_changed_keys, v_change.key);

    select table_name into v_target
    from cimento_migration.snapshot_domains()
    where state_key = v_change.key and state_key <> 'usersConfig';

    if v_target is not null then
      if jsonb_typeof(v_change.value) = 'array' then
        v_collection_length := jsonb_array_length(v_change.value);
        select coalesce(
          jsonb_agg(jsonb_build_object('ordinal', ordinal - 1, 'payload', payload)),
          '[]'::jsonb
        )
        into v_changed_rows
        from jsonb_array_elements(v_change.value) with ordinality as input(payload, ordinal);
      elsif jsonb_typeof(v_change.value) = 'object'
        and jsonb_typeof(v_change.value -> 'length') = 'number'
        and (v_change.value ->> 'length') ~ '^[0-9]+$'
        and jsonb_typeof(v_change.value -> 'items') = 'array' then
        v_collection_length := (v_change.value ->> 'length')::integer;
        v_changed_rows := v_change.value -> 'items';
      else
        raise sqlstate '22023'
          using message = 'Formato de alteração da coleção inválido.';
      end if;

      if exists (
        select 1 from jsonb_array_elements(v_changed_rows) as entry(value)
        where jsonb_typeof(value) is distinct from 'object'
          or jsonb_typeof(value -> 'ordinal') is distinct from 'number'
          or (value ->> 'ordinal') !~ '^[0-9]+$'
          or not (value ? 'payload')
          or (value ->> 'ordinal')::bigint >= v_collection_length
      ) or (
        select count(*) <> count(distinct (value ->> 'ordinal')::bigint)
        from jsonb_array_elements(v_changed_rows)
      ) then
        raise sqlstate '22023'
          using message = 'Posições da coleção inválidas ou duplicadas.';
      end if;

      execute format('delete from cimento_app.%I where ordinal >= $1', v_target)
      using v_collection_length;

      execute format(
        'insert into cimento_app.%I as current_row (ordinal, payload)
         select (value ->> ''ordinal'')::bigint, value -> ''payload''
         from jsonb_array_elements($1)
         on conflict (ordinal) do update set payload = excluded.payload
         where current_row.payload is distinct from excluded.payload',
        v_target
      ) using v_changed_rows;

      execute format('select count(*), min(ordinal), max(ordinal) from cimento_app.%I', v_target)
      into v_row_count, v_first_ordinal, v_last_ordinal;
      if v_row_count <> v_collection_length or
        (v_collection_length > 0 and (v_first_ordinal <> 0 or v_last_ordinal <> v_collection_length - 1)) then
        raise sqlstate '22023'
          using message = 'A alteração deixaria a coleção incompleta.';
      end if;
    else
      update cimento_app.workspace
      set extra = extra || jsonb_build_object(v_change.key, v_change.value)
      where id
      returning * into v_workspace;
    end if;
  end loop;

  if p_changes <> '{}'::jsonb then
    update cimento_app.workspace
    set revision = revision + 1,
        updated_at = now(),
        key_revisions = key_revisions || (
          select jsonb_object_agg(key, v_workspace.revision + 1)
          from jsonb_each(p_changes)
        )
    where id
    returning * into v_workspace;

    -- Reconstrói o snapshot transacional consistente e persiste em cimento_core sob RLS
    v_full_state := v_workspace.extra;
    for v_domain in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
      execute format(
        'select coalesce(jsonb_agg(payload order by ordinal), ''[]''::jsonb) from cimento_app.%I',
        v_domain.table_name
      ) into v_items;
      v_full_state := v_full_state || jsonb_build_object(v_domain.state_key, v_items);
    end loop;

    perform cimento_core.aplicar_estado_relacional(v_full_state, v_changed_keys, v_workspace.revision);
  end if;

  if btrim(coalesce(p_idempotency_key, '')) <> '' then
    perform cimento_core.api_gerenciar_idempotencia(
      'store',
      p_idempotency_key,
      v_payload_hash,
      v_workspace.revision
    );
  end if;

  return jsonb_build_object(
    'revision', v_workspace.revision,
    'idempotentReplay', false,
    'changedKeys', to_jsonb(v_changed_keys),
    'schema', 'cimento_core'
  );
end
$$;

create function cimento_app.cimento_api_query(
  p_resource text,
  p_filters jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_rows jsonb;
  v_produtos text[];
begin
  perform cimento_app.require_member();

  if jsonb_typeof(v_filters) is distinct from 'object' then
    raise sqlstate '22023' using message = 'Filtros de consulta inválidos.';
  end if;

  case p_resource
    when 'pedidos_relatorio' then
      select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
      into v_rows
      from cimento_core.consultar_pedidos_relatorio(
        nullif(btrim(v_filters ->> 'produto'), ''),
        cimento_core.safe_date(v_filters ->> 'dataInicio'),
        cimento_core.safe_date(v_filters ->> 'dataFim'),
        case when nullif(btrim(v_filters ->> 'vendedorId'), '') is not null then (v_filters ->> 'vendedorId')::uuid else null end,
        nullif(btrim(v_filters ->> 'statusEntrega'), ''),
        coalesce((v_filters ->> 'limite')::integer, 500),
        coalesce((v_filters ->> 'offset')::integer, 0)
      ) r;
      return jsonb_build_object('items', v_rows);

    when 'media_ponderada_vendas' then
      if jsonb_typeof(v_filters -> 'produtos') = 'array' then
        select coalesce(array_agg(btrim(elem)), '{}'::text[])
        into v_produtos
        from jsonb_array_elements_text(v_filters -> 'produtos') as elem
        where btrim(elem) <> '';
      end if;
      select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
      into v_rows
      from cimento_core.consultar_media_ponderada_vendas(
        nullif(btrim(v_filters ->> 'cidade'), ''),
        v_produtos,
        cimento_core.safe_date(v_filters ->> 'dataInicio'),
        cimento_core.safe_date(v_filters ->> 'dataFim')
      ) r;
      return jsonb_build_object('items', v_rows);

    when 'saldos_estoque' then
      select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
      into v_rows
      from cimento_core.consultar_saldos_estoque(
        nullif(btrim(v_filters ->> 'unidade'), ''),
        case when nullif(btrim(v_filters ->> 'produtoId'), '') is not null then (v_filters ->> 'produtoId')::uuid else null end
      ) r;
      return jsonb_build_object('items', v_rows);

    when 'recebiveis_resumo' then
      select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
      into v_rows
      from cimento_core.consultar_recebiveis_resumo(
        nullif(btrim(v_filters ->> 'status'), ''),
        case when nullif(btrim(v_filters ->> 'vendedorId'), '') is not null then (v_filters ->> 'vendedorId')::uuid else null end,
        cimento_core.safe_date(v_filters ->> 'vencimentoInicio'),
        cimento_core.safe_date(v_filters ->> 'vencimentoFim'),
        coalesce((v_filters ->> 'limite')::integer, 500),
        coalesce((v_filters ->> 'offset')::integer, 0)
      ) r;
      return jsonb_build_object('items', v_rows);

    else
      raise sqlstate '22023' using message = 'Recurso de consulta desconhecido.';
  end case;
end
$$;

-- Wrappers públicos finos (SECURITY INVOKER) seguindo a convenção da Etapa 3.2
create function public.cimento_api_health()
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select cimento_app.cimento_api_health()
$$;

create function public.cimento_api_load(p_known_revision bigint default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select cimento_app.cimento_api_load(p_known_revision)
$$;

create function public.cimento_api_save(
  p_expected_revision bigint,
  p_changes jsonb,
  p_idempotency_key text default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select cimento_app.cimento_api_save(p_expected_revision, p_changes, p_idempotency_key)
$$;

create function public.cimento_api_query(
  p_resource text,
  p_filters jsonb default '{}'::jsonb
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select cimento_app.cimento_api_query(p_resource, p_filters)
$$;

-- ============================================================================
-- 6. Privilégios estritos e isolamento RLS sob cimento_api (NOBYPASSRLS)
-- ============================================================================

grant usage on schema cimento_core to cimento_api;

do $$
declare
  tbl record;
begin
  for tbl in
    select tablename
    from pg_tables
    where schemaname = 'cimento_core'
      and tablename <> 'migracoes_relacionais_log'
  loop
    execute format(
      'grant select, insert, update, delete on table cimento_core.%I to cimento_api',
      tbl.tablename
    );
  end loop;
end
$$;

-- Mantém todos os objetos de cimento_core privados aos clientes
revoke all on schema cimento_core from public, anon, authenticated;
revoke all on all tables in schema cimento_core from public, anon, authenticated;
revoke all on all sequences in schema cimento_core from public, anon, authenticated, cimento_api;
revoke all on all functions in schema cimento_core from public, anon, authenticated, service_role, cimento_api;

-- Concede ao papel cimento_api exclusivamente as funções determinísticas/consultas necessárias
grant execute on function
  cimento_core.normalize_key(text),
  cimento_core.normalize_product_key(text),
  cimento_core.clean_digits(text),
  cimento_core.safe_date(text),
  cimento_core.safe_timestamptz(text),
  cimento_core.safe_numeric(text, numeric),
  cimento_core.touch_updated_at(),
  cimento_core.legacy_receivable_paid(jsonb),
  cimento_core.legacy_search_text(text),
  cimento_core.legacy_city_candidate(text),
  cimento_core.legacy_order_city(jsonb, jsonb),
  cimento_core.legacy_product_deleted(jsonb, jsonb),
  cimento_core.legacy_customer_deleted(jsonb, jsonb),
  cimento_core.legacy_customer_payment(jsonb, jsonb),
  cimento_core.legacy_normalized_state(jsonb),
  cimento_core.legacy_stock_balances(jsonb),
  cimento_core.resolve_unidade_estoque(text, boolean),
  cimento_core.ensure_marca(text),
  cimento_core.resolve_produto(text, text),
  cimento_core.resolve_cliente(text, text),
  cimento_core.api_ensure_referencia_cidade(text, text),
  cimento_core.api_ensure_referencia_vendedor(text),
  cimento_core.api_ensure_referencia_forma_pagamento(text),
  cimento_core.api_ensure_referencia_prazo_pagamento(text),
  cimento_core.api_limpar_referencias_auxiliares_orfas(),
  cimento_core.api_atualizar_config_operacional(text, jsonb, bigint),
  cimento_core.api_gerenciar_idempotencia(text, text, text, bigint),
  cimento_core.recalcular_saldos_estoque_relacional(),
  cimento_core.aplicar_estado_relacional(jsonb, text[], bigint),
  cimento_core.projetar_dominio_relacional(text),
  cimento_core.consultar_pedidos_relatorio(text, date, date, uuid, text, integer, integer),
  cimento_core.consultar_media_ponderada_vendas(text, text[], date, date),
  cimento_core.consultar_saldos_estoque(text, uuid),
  cimento_core.consultar_recebiveis_resumo(text, uuid, date, date, integer, integer),
  cimento_core.consultar_historico_comercial_cliente(uuid, date, date),
  cimento_core.consultar_medias_pesquisa_preco_regional(date, date, uuid, uuid, uuid, uuid, uuid)
to cimento_api;

-- Transfere ownership dos gateways privados para cimento_api (NOBYPASSRLS)
grant create on schema cimento_app to cimento_api;
alter function cimento_app.cimento_api_health() owner to cimento_api;
alter function cimento_app.cimento_api_load(bigint) owner to cimento_api;
alter function cimento_app.cimento_api_save(bigint, jsonb, text) owner to cimento_api;
alter function cimento_app.cimento_api_query(text, jsonb) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;

revoke all on function
  cimento_app.cimento_api_health(),
  cimento_app.cimento_api_load(bigint),
  cimento_app.cimento_api_save(bigint, jsonb, text),
  cimento_app.cimento_api_query(text, jsonb),
  public.cimento_api_health(),
  public.cimento_api_load(bigint),
  public.cimento_api_save(bigint, jsonb, text),
  public.cimento_api_query(text, jsonb)
from public, anon, service_role;

grant execute on function
  cimento_app.cimento_api_health(),
  cimento_app.cimento_api_load(bigint),
  cimento_app.cimento_api_save(bigint, jsonb, text),
  cimento_app.cimento_api_query(text, jsonb),
  public.cimento_api_health(),
  public.cimento_api_load(bigint),
  public.cimento_api_save(bigint, jsonb, text),
  public.cimento_api_query(text, jsonb)
to authenticated;

-- ============================================================================
-- 7. Sincronização inicial de ordem_legado, em_catalogo e atributos em cimento_core
-- ============================================================================

do $$
declare
  v_workspace cimento_app.workspace;
  v_domain record;
  v_items jsonb;
  v_state jsonb;
  v_report jsonb;
begin
  select * into v_workspace from cimento_app.workspace where id;
  if found then
    v_state := v_workspace.extra;
    for v_domain in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
      execute format(
        'select coalesce(jsonb_agg(payload order by ordinal), ''[]''::jsonb) from cimento_app.%I',
        v_domain.table_name
      ) into v_items;
      v_state := v_state || jsonb_build_object(v_domain.state_key, v_items);
    end loop;

    -- Contexto administrativo técnico da migration: sincroniza diretamente e valida integridade
    update cimento_core.vendedores set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(v_state -> 'salespeople') = 'array' then
      insert into cimento_core.vendedores (nome, nome_normalizado, ativo, em_catalogo, ordem_legado)
      select distinct on (cimento_core.normalize_key(elem))
        btrim(elem), cimento_core.normalize_key(elem), true, true, ord - 1
      from jsonb_array_elements_text(v_state -> 'salespeople') with ordinality as t(elem, ord)
      where cimento_core.normalize_key(elem) not in ('', 'nao informado')
      order by cimento_core.normalize_key(elem), ord asc
      on conflict (nome_normalizado) do update set
        em_catalogo = true,
        ordem_legado = excluded.ordem_legado;
    end if;

    update cimento_core.formas_pagamento set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(v_state -> 'paymentMethods') = 'array' then
      insert into cimento_core.formas_pagamento (nome, nome_normalizado, ativo, em_catalogo, ordem_legado)
      select distinct on (cimento_core.normalize_key(elem))
        btrim(elem), cimento_core.normalize_key(elem), true, true, ord - 1
      from jsonb_array_elements_text(v_state -> 'paymentMethods') with ordinality as t(elem, ord)
      where cimento_core.normalize_key(elem) <> ''
      order by cimento_core.normalize_key(elem), ord asc
      on conflict (nome_normalizado) do update set
        em_catalogo = true,
        ordem_legado = excluded.ordem_legado;
    end if;

    update cimento_core.prazos_pagamento set em_catalogo = false, ordem_legado = null;
    if jsonb_typeof(v_state -> 'paymentTerms') = 'array' then
      insert into cimento_core.prazos_pagamento (descricao, descricao_normalizada, ativo, em_catalogo, ordem_legado)
      select distinct on (cimento_core.normalize_key(elem))
        btrim(elem), cimento_core.normalize_key(elem), true, true, ord - 1
      from jsonb_array_elements_text(v_state -> 'paymentTerms') with ordinality as t(elem, ord)
      where cimento_core.normalize_key(elem) <> ''
      order by cimento_core.normalize_key(elem), ord asc
      on conflict (descricao_normalizada) do update set
        em_catalogo = true,
        ordem_legado = excluded.ordem_legado;
    end if;

    if jsonb_typeof(v_state -> 'drivers') = 'array' then
      update cimento_core.motoristas m
      set ordem_legado = src.ord - 1
      from (
        select distinct on (cimento_core.normalize_key(elem))
          cimento_core.normalize_key(elem) as norm, ord
        from jsonb_array_elements_text(v_state -> 'drivers') with ordinality as t(elem, ord)
        where cimento_core.normalize_key(elem) <> ''
        order by cimento_core.normalize_key(elem), ord asc
      ) src
      where m.nome_normalizado = src.norm;
    end if;

    update cimento_core.configuracoes_operacionais
    set core_revision = v_workspace.revision
    where id;

    v_report := cimento_core.validar_integridade_migracao('cimento_app', null);
    if (v_report ->> 'integridade_ok')::boolean is not true then
      raise exception 'Falha de integridade relacional ao ativar camada de API: %', v_report;
    end if;
  end if;
end
$$;
