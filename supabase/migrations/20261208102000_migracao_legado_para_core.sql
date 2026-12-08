-- Etapa 2.3: Motor idempotente e transacional de migração e saneamento
-- dos dados legados (cimento_app / cimento_migration) para o schema relacional cimento_core,
-- com relatório de conferência (lidos vs. migrados vs. rejeitados) e validação de integridade.

create function cimento_core.ensure_cidade(p_nome text, p_uf text default 'MG')
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_nome text := btrim(split_part(coalesce(p_nome, ''), '/', 1));
  v_uf_raw text := upper(btrim(coalesce(p_uf, '')));
  v_uf char(2);
  v_chave text;
  v_id uuid;
begin
  if v_nome = '' or v_nome = '-' or cimento_core.normalize_key(v_nome) = 'nao informado' then
    return null;
  end if;

  if v_uf_raw !~ '^[A-Z]{2}$' then
    v_uf := 'MG';
  else
    v_uf := v_uf_raw::char(2);
  end if;

  v_chave := cimento_core.normalize_key(v_nome) || '|' || lower(v_uf);

  insert into cimento_core.cidades (nome, uf, chave_normalizada)
  values (v_nome, v_uf, v_chave)
  on conflict (chave_normalizada) do update
    set nome = excluded.nome
  returning id into v_id;

  return v_id;
end
$$;

create function cimento_core.ensure_vendedor(p_nome text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
begin
  if v_norm = '' or v_norm = 'nao informado' then
    return null;
  end if;

  insert into cimento_core.vendedores (nome, nome_normalizado)
  values (v_nome, v_norm)
  on conflict (nome_normalizado) do update
    set ativo = true
  returning id into v_id;

  return v_id;
end
$$;

create function cimento_core.ensure_forma_pagamento(p_nome text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
begin
  if v_norm = '' then
    return null;
  end if;

  insert into cimento_core.formas_pagamento (nome, nome_normalizado)
  values (v_nome, v_norm)
  on conflict (nome_normalizado) do update
    set ativo = true
  returning id into v_id;

  return v_id;
end
$$;

create function cimento_core.ensure_prazo_pagamento(p_descricao text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_desc text := btrim(coalesce(p_descricao, ''));
  v_norm text := cimento_core.normalize_key(v_desc);
  v_id uuid;
begin
  if v_norm = '' then
    return null;
  end if;

  insert into cimento_core.prazos_pagamento (descricao, descricao_normalizada)
  values (v_desc, v_norm)
  on conflict (descricao_normalizada) do update
    set ativo = true
  returning id into v_id;

  return v_id;
end
$$;

create function cimento_core.ensure_marca(p_nome text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
begin
  if v_norm = '' then
    return null;
  end if;

  insert into cimento_core.marcas (nome, nome_normalizado)
  values (v_nome, v_norm)
  on conflict (nome_normalizado) do update
    set ativo = true
  returning id into v_id;

  return v_id;
end
$$;

create function cimento_core.resolve_unidade_estoque(p_nome text, p_fallback_divinopolis boolean default false)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_norm text := cimento_core.normalize_key(p_nome);
  v_id uuid;
begin
  if v_norm <> '' then
    select id into v_id
    from cimento_core.unidades_estoque
    where nome_normalizado = v_norm
       or cimento_core.normalize_key(codigo) = v_norm
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if p_fallback_divinopolis then
    select id into v_id
    from cimento_core.unidades_estoque
    where codigo = 'Divinopolis'
    limit 1;
    return v_id;
  end if;

  return null;
end
$$;

create function cimento_core.resolve_produto(p_codigo text, p_nome text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_codigo text := btrim(coalesce(p_codigo, ''));
  v_key text := cimento_core.normalize_product_key(p_nome);
  v_norm text := cimento_core.normalize_key(p_nome);
  v_id uuid;
begin
  if v_codigo <> '' then
    select id into v_id
    from cimento_core.produtos
    where codigo_legado = v_codigo
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_key <> '' then
    select id into v_id
    from cimento_core.produtos
    where cimento_core.normalize_product_key(nome) = v_key
    order by created_at asc
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_norm <> '' then
    select id into v_id
    from cimento_core.produtos
    where nome_normalizado = v_norm
    order by created_at asc
    limit 1;
    return v_id;
  end if;

  return null;
end
$$;

create function cimento_core.resolve_cliente(p_documento text, p_nome text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_doc text := cimento_core.clean_digits(p_documento);
  v_norm text := cimento_core.normalize_key(p_nome);
  v_id uuid;
begin
  if v_doc <> '' then
    select id into v_id
    from cimento_core.clientes
    where documento = v_doc
    order by created_at asc
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_norm <> '' then
    select id into v_id
    from cimento_core.clientes
    where nome_normalizado = v_norm
    order by created_at asc
    limit 1;
    return v_id;
  end if;

  return null;
end
$$;

create function cimento_core.carregar_estado_origem(
  p_origem text default 'cimento_app',
  p_batch_id bigint default null
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_workspace cimento_app.workspace%rowtype;
  v_batch cimento_migration.lotes%rowtype;
  v_domain record;
  v_items jsonb;
  v_state jsonb := '{}'::jsonb;
begin
  if p_origem = 'cimento_app' then
    select * into v_workspace from cimento_app.workspace where id;
    if not found then
      raise exception using errcode = '22023', message = 'Workspace operacional cimento_app não encontrado.';
    end if;
    v_state := coalesce(v_workspace.extra, '{}'::jsonb);
    for v_domain in
      select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig'
    loop
      execute format(
        'select coalesce(jsonb_agg(payload order by ordinal), ''[]''::jsonb) from cimento_app.%I',
        v_domain.table_name
      ) into v_items;
      v_state := v_state || jsonb_build_object(v_domain.state_key, v_items);
    end loop;
    return jsonb_build_object(
      'origem', 'cimento_app',
      'workspace_revision', v_workspace.revision,
      'lote_origem_id', v_workspace.source_batch,
      'state', v_state
    );
  elsif p_origem = 'cimento_migration' then
    if p_batch_id is not null then
      select * into v_batch from cimento_migration.lotes where id = p_batch_id;
    else
      select * into v_batch from cimento_migration.lotes order by imported_at desc, id desc limit 1;
    end if;
    if not found then
      raise exception using errcode = '22023', message = 'Lote de migração não encontrado em cimento_migration.lotes.';
    end if;
    if (cimento_migration.verify_firestore_snapshot(v_batch.id)->>'verified')::boolean is not true then
      raise exception using errcode = '22023', message = 'Lote de migração inconsistente. Migração relacional cancelada.';
    end if;
    return jsonb_build_object(
      'origem', 'cimento_migration',
      'workspace_revision', null,
      'lote_origem_id', v_batch.id,
      'state', v_batch.raw_state::jsonb
    );
  else
    raise exception using errcode = '22023', message = 'Origem inválida. Utilize cimento_app ou cimento_migration.';
  end if;
end
$$;

-- Validação pós-carga de contagens, integridade referencial e somas monetárias/físicas.
create function cimento_core.validar_integridade_migracao(
  p_origem text default 'cimento_app',
  p_batch_id bigint default null
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_loaded jsonb;
  v_state jsonb;
  v_soma_pedidos_origem numeric(14, 2);
  v_soma_pedidos_core numeric(14, 2);
  v_soma_rec_valor_origem numeric(14, 2);
  v_soma_rec_valor_core numeric(14, 2);
  v_soma_rec_pago_origem numeric(14, 2);
  v_soma_rec_pago_core numeric(14, 2);
  v_soma_contas_origem numeric(14, 2);
  v_soma_contas_core numeric(14, 2);
  v_soma_estoque_origem numeric(14, 4);
  v_soma_estoque_core numeric(14, 4);
  v_pedidos_sem_itens bigint;
  v_contagens jsonb;
  v_totais jsonb;
  v_ok boolean;
begin
  v_loaded := cimento_core.carregar_estado_origem(p_origem, p_batch_id);
  v_state := v_loaded->'state';

  select coalesce(sum(round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2)), 0)
  into v_soma_pedidos_origem
  from jsonb_array_elements(coalesce(v_state->'orders', '[]'::jsonb)) as x
  where btrim(coalesce(x->>'id', '')) <> '';

  select coalesce(sum(valor_total), 0) into v_soma_pedidos_core from cimento_core.pedidos;

  select
    coalesce(sum(round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2)), 0),
    coalesce(sum(least(
      round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2),
      round(greatest(0, cimento_core.safe_numeric(x->>'paidValue', 0)), 2)
    )), 0)
  into v_soma_rec_valor_origem, v_soma_rec_pago_origem
  from jsonb_array_elements(coalesce(v_state->'receivables', '[]'::jsonb)) as x;

  select coalesce(sum(valor), 0), coalesce(sum(valor_pago), 0)
  into v_soma_rec_valor_core, v_soma_rec_pago_core
  from cimento_core.recebiveis;

  select coalesce(sum(round(cimento_core.safe_numeric(x->>'balance', 0), 2)), 0)
  into v_soma_contas_origem
  from jsonb_array_elements(coalesce(v_state->'financialAccounts', '[]'::jsonb)) as x
  where btrim(coalesce(x->>'id', x->>'name', '')) <> '';

  select coalesce(sum(saldo), 0) into v_soma_contas_core from cimento_core.contas_financeiras;

  select coalesce(sum(
    case
      when jsonb_typeof(x->'locations') = 'object' then
        cimento_core.safe_numeric(x->'locations'->>'Divinopolis', 0)
        + cimento_core.safe_numeric(x->'locations'->>'Arcos', 0)
      else cimento_core.safe_numeric(x->>'qty', 0)
    end
  ), 0)
  into v_soma_estoque_origem
  from jsonb_array_elements(coalesce(v_state->'stock', '[]'::jsonb)) as x
  where btrim(coalesce(x->>'product', '')) <> '';

  select coalesce(sum(quantidade), 0) into v_soma_estoque_core from cimento_core.estoque_saldos;

  select count(*) into v_pedidos_sem_itens
  from cimento_core.pedidos p
  where not exists (select 1 from cimento_core.pedido_itens pi where pi.pedido_id = p.id);

  v_contagens := jsonb_build_object(
    'clientes', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'customers'), 0),
      'core', (select count(*) from cimento_core.clientes)
    ),
    'produtos', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'stock'), 0),
      'core', (select count(*) from cimento_core.produtos)
    ),
    'pedidos', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'orders'), 0),
      'core', (select count(*) from cimento_core.pedidos),
      'itens_core', (select count(*) from cimento_core.pedido_itens),
      'pedidos_sem_itens', v_pedidos_sem_itens
    ),
    'entradas_estoque', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'stockEntries'), 0),
      'core', (select count(*) from cimento_core.entradas_estoque),
      'alocacoes_core', (select count(*) from cimento_core.alocacoes_entrada)
    ),
    'movimentacoes_estoque', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'movements'), 0),
      'core', (select count(*) from cimento_core.movimentacoes_estoque)
    ),
    'notas_fiscais', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'notes'), 0),
      'core', (select count(*) from cimento_core.notas_fiscais)
    ),
    'recebiveis', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'receivables'), 0),
      'core', (select count(*) from cimento_core.recebiveis)
    ),
    'contas_financeiras', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'financialAccounts'), 0),
      'core', (select count(*) from cimento_core.contas_financeiras)
    ),
    'tabelas_frete', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'freightRates'), 0),
      'core', (select count(*) from cimento_core.tabelas_frete)
    ),
    'vendedores', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'salespeople'), 0),
      'core', (select count(*) from cimento_core.vendedores)
    ),
    'vendedor_cidades', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'sellerCities'), 0),
      'core', (select count(*) from cimento_core.vendedor_cidades)
    ),
    'motoristas', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'drivers'), 0),
      'core', (select count(*) from cimento_core.motoristas)
    ),
    'formas_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'paymentMethods'), 0),
      'core', (select count(*) from cimento_core.formas_pagamento)
    ),
    'prazos_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'paymentTerms'), 0),
      'core', (select count(*) from cimento_core.prazos_pagamento)
    ),
    'regras_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_state->'paymentRules'), 0),
      'core', (select count(*) from cimento_core.regras_pagamento)
    )
  );

  v_totais := jsonb_build_object(
    'pedidos_valor', jsonb_build_object('origem', v_soma_pedidos_origem, 'core', v_soma_pedidos_core, 'bate', v_soma_pedidos_origem = v_soma_pedidos_core),
    'recebiveis_valor', jsonb_build_object('origem', v_soma_rec_valor_origem, 'core', v_soma_rec_valor_core, 'bate', v_soma_rec_valor_origem = v_soma_rec_valor_core),
    'recebiveis_pago', jsonb_build_object('origem', v_soma_rec_pago_origem, 'core', v_soma_rec_pago_core, 'bate', v_soma_rec_pago_origem = v_soma_rec_pago_core),
    'contas_saldo', jsonb_build_object('origem', v_soma_contas_origem, 'core', v_soma_contas_core, 'bate', v_soma_contas_origem = v_soma_contas_core),
    'estoque_quantidade', jsonb_build_object('origem', v_soma_estoque_origem, 'core', v_soma_estoque_core, 'bate', v_soma_estoque_origem = v_soma_estoque_core)
  );

  v_ok := v_soma_pedidos_origem = v_soma_pedidos_core
    and v_soma_rec_valor_origem = v_soma_rec_valor_core
    and v_soma_rec_pago_origem = v_soma_rec_pago_core
    and v_soma_contas_origem = v_soma_contas_core
    and v_soma_estoque_origem = v_soma_estoque_core
    and v_pedidos_sem_itens = 0;

  return jsonb_build_object(
    'origem', v_loaded->>'origem',
    'workspace_revision', v_loaded->'workspace_revision',
    'lote_origem_id', v_loaded->'lote_origem_id',
    'integridade_ok', v_ok,
    'contagens', v_contagens,
    'totais', v_totais
  );
end
$$;

-- Motor principal de migração legado -> relacional (100% idempotente e transacional).
create function cimento_core.migrar_legado_para_core(
  p_origem text default 'cimento_app',
  p_batch_id bigint default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_loaded jsonb;
  v_state jsonb;
  v_rejeitados jsonb := '[]'::jsonb;
  v_item jsonb;
  v_sub jsonb;
  v_ord bigint;
  v_sub_ord bigint;
  v_kv record;
  v_id uuid;
  v_id2 uuid;
  v_cidade_id uuid;
  v_vendedor_id uuid;
  v_forma_id uuid;
  v_prazo_id uuid;
  v_marca_id uuid;
  v_produto_id uuid;
  v_unidade_id uuid;
  v_unidade_div_id uuid;
  v_unidade_arc_id uuid;
  v_nota_id uuid;
  v_entrada_id uuid;
  v_pedido_id uuid;
  v_cliente_id uuid;
  v_conta_id uuid;
  v_text text;
  v_doc text;
  v_chave text;
  v_status text;
  v_tipo text;
  v_val numeric;
  v_paid numeric;
  v_qty numeric;
  v_price numeric;
  v_items_arr jsonb;
  v_validacao jsonb;
  v_status_migracao text;
  v_log_id bigint;
  v_reusable text[];
  v_categoria text;
  v_chave_arr text;
begin
  v_loaded := cimento_core.carregar_estado_origem(p_origem, p_batch_id);
  v_state := v_loaded->'state';

  v_unidade_div_id := cimento_core.resolve_unidade_estoque('Divinopolis', true);
  v_unidade_arc_id := cimento_core.resolve_unidade_estoque('Arcos', false);

  -- A. Configurações operacionais
  select coalesce(array_agg(btrim(elem)), '{}'::text[])
  into v_reusable
  from jsonb_array_elements_text(coalesce(v_state->'reusableOrderIds', '[]'::jsonb)) as elem
  where btrim(elem) <> '';

  insert into cimento_core.configuracoes_operacionais (
    id,
    data_trava_estoque,
    sequencia_estoque_manual,
    travas_dashboard,
    tipos_frete_meta,
    ids_pedido_reutilizaveis,
    metadados_legado
  ) values (
    true,
    cimento_core.safe_date(v_state->>'stockLockDate'),
    greatest(0, coalesce(cimento_core.safe_numeric(v_state->>'manualStockSequence', 0)::integer, 0)),
    case when jsonb_typeof(v_state->'dashboardLockOverrides') = 'object' then v_state->'dashboardLockOverrides' else '{}'::jsonb end,
    case when jsonb_typeof(v_state->'freightTypes') = 'object' then v_state->'freightTypes' else '{}'::jsonb end,
    v_reusable,
    jsonb_strip_nulls(jsonb_build_object(
      'defaultSellerCitiesVersion', v_state->'defaultSellerCitiesVersion',
      'douglasSellerCitiesVersion', v_state->'douglasSellerCitiesVersion',
      'defaultPaymentRulesVersion', v_state->'defaultPaymentRulesVersion',
      'initialFreightRatesVersion', v_state->'initialFreightRatesVersion'
    ))
  )
  on conflict (id) do update set
    data_trava_estoque = excluded.data_trava_estoque,
    sequencia_estoque_manual = excluded.sequencia_estoque_manual,
    travas_dashboard = excluded.travas_dashboard,
    tipos_frete_meta = excluded.tipos_frete_meta,
    ids_pedido_reutilizaveis = excluded.ids_pedido_reutilizaveis,
    metadados_legado = excluded.metadados_legado;

  -- B. Chaves excluídas (tombstones legados)
  for v_categoria, v_chave_arr in
    values
      ('product', 'deletedProductKeys'),
      ('manual_stock_entry', 'deletedManualStockEntryIds'),
      ('stock_movement', 'deletedStockMovementKeys'),
      ('customer', 'deletedCustomerKeys'),
      ('seller_city', 'deletedSellerCityKeys'),
      ('payment_rule', 'deletedPaymentRuleKeys')
  loop
    if jsonb_typeof(v_state->v_chave_arr) = 'array' then
      insert into cimento_core.chaves_excluidas (categoria, chave)
      select distinct v_categoria, btrim(elem)
      from jsonb_array_elements_text(v_state->v_chave_arr) as elem
      where btrim(elem) <> ''
      on conflict (categoria, chave) do nothing;
    end if;
  end loop;

  -- C. Vendedores
  if jsonb_typeof(v_state->'salespeople') = 'array' then
    for v_text in select elem from jsonb_array_elements_text(v_state->'salespeople') as elem loop
      perform cimento_core.ensure_vendedor(v_text);
    end loop;
  end if;

  -- D. Motoristas
  if jsonb_typeof(v_state->'drivers') = 'array' then
    for v_text in select elem from jsonb_array_elements_text(v_state->'drivers') as elem loop
      if cimento_core.normalize_key(v_text) <> '' then
        insert into cimento_core.motoristas (nome, nome_normalizado)
        values (btrim(v_text), cimento_core.normalize_key(v_text))
        on conflict (nome_normalizado) do update set ativo = true;
      end if;
    end loop;
  end if;

  -- E. Formas de pagamento
  if jsonb_typeof(v_state->'paymentMethods') = 'array' then
    for v_text in select elem from jsonb_array_elements_text(v_state->'paymentMethods') as elem loop
      perform cimento_core.ensure_forma_pagamento(v_text);
    end loop;
  end if;

  -- F. Prazos de pagamento
  if jsonb_typeof(v_state->'paymentTerms') = 'array' then
    for v_text in select elem from jsonb_array_elements_text(v_state->'paymentTerms') as elem loop
      perform cimento_core.ensure_prazo_pagamento(v_text);
    end loop;
  end if;

  -- G. Contas financeiras
  if jsonb_typeof(v_state->'financialAccounts') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'financialAccounts') with ordinality
    loop
      v_chave := btrim(coalesce(v_item->>'id', ''));
      if v_chave = '' then
        v_chave := cimento_core.normalize_key(v_item->>'name');
      end if;
      if v_chave = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'financialAccounts', 'ordinal', v_ord, 'motivo', 'Conta financeira sem identificador'
        ));
        continue;
      end if;
      insert into cimento_core.contas_financeiras (codigo_legado, nome, saldo)
      values (
        v_chave,
        coalesce(nullif(btrim(v_item->>'name'), ''), v_chave),
        round(cimento_core.safe_numeric(v_item->>'balance', 0), 2)
      )
      on conflict (codigo_legado) do update set
        nome = excluded.nome,
        saldo = excluded.saldo,
        ativo = true;
    end loop;
  end if;

  -- H & I. Cidades e carteira de vendedores (sellerCities)
  if jsonb_typeof(v_state->'sellerCities') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'sellerCities') with ordinality
    loop
      v_cidade_id := cimento_core.ensure_cidade(v_item->>'city', coalesce(nullif(btrim(v_item->>'uf'), ''), 'MG'));
      v_vendedor_id := cimento_core.ensure_vendedor(v_item->>'salesperson');
      if v_cidade_id is null or v_vendedor_id is null then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'sellerCities', 'ordinal', v_ord, 'motivo', 'Cidade ou vendedor ausente'
        ));
        continue;
      end if;
      insert into cimento_core.vendedor_cidades (codigo_legado, vendedor_id, cidade_id, principal)
      values (nullif(btrim(v_item->>'id'), ''), v_vendedor_id, v_cidade_id, true)
      on conflict (vendedor_id, cidade_id) do update set
        codigo_legado = coalesce(excluded.codigo_legado, cimento_core.vendedor_cidades.codigo_legado),
        principal = true;
    end loop;
  end if;

  -- J. Regras de pagamento
  if jsonb_typeof(v_state->'paymentRules') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'paymentRules') with ordinality
    loop
      v_tipo := lower(btrim(coalesce(v_item->>'type', 'city')));
      if v_tipo not in ('city', 'seller') then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'paymentRules', 'ordinal', v_ord, 'motivo', 'Regra do tipo customer consolidada no cadastro de clientes'
        ));
        continue;
      end if;
      v_text := btrim(coalesce(v_item->>'reference', ''));
      v_forma_id := cimento_core.ensure_forma_pagamento(coalesce(v_item->>'payment', v_item->>'method'));
      v_prazo_id := cimento_core.ensure_prazo_pagamento(v_item->>'term');
      if v_text = '' or v_forma_id is null or v_prazo_id is null then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'paymentRules', 'ordinal', v_ord, 'motivo', 'Referência, forma ou prazo ausente'
        ));
        continue;
      end if;
      v_cidade_id := case when v_tipo = 'city' then cimento_core.ensure_cidade(v_text, 'MG') else null end;
      v_vendedor_id := case when v_tipo = 'seller' then cimento_core.ensure_vendedor(v_text) else null end;
      insert into cimento_core.regras_pagamento (
        codigo_legado, tipo, referencia, referencia_normalizada,
        cidade_id, vendedor_id, forma_pagamento_id, prazo_pagamento_id
      ) values (
        nullif(btrim(v_item->>'id'), ''),
        v_tipo,
        v_text,
        cimento_core.normalize_key(v_text),
        v_cidade_id,
        v_vendedor_id,
        v_forma_id,
        v_prazo_id
      )
      on conflict (tipo, referencia_normalizada, forma_pagamento_id, prazo_pagamento_id) do update set
        cidade_id = coalesce(excluded.cidade_id, cimento_core.regras_pagamento.cidade_id),
        vendedor_id = coalesce(excluded.vendedor_id, cimento_core.regras_pagamento.vendedor_id);
    end loop;
  end if;

  -- K & L. Marcas, Produtos e Saldos por Unidade
  if jsonb_typeof(v_state->'stock') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'stock') with ordinality
    loop
      v_text := btrim(regexp_replace(coalesce(v_item->>'product', ''), '\s*-\s*(divinopolis|arcos)\s*$', '', 'i'));
      if v_text = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'stock', 'ordinal', v_ord, 'motivo', 'Produto sem nome'
        ));
        continue;
      end if;
      v_chave := coalesce(nullif(btrim(v_item->>'id'), ''), 'prod-legado-' || v_ord::text);
      v_marca_id := cimento_core.ensure_marca(v_item->>'factory');
      insert into cimento_core.produtos (
        codigo_legado, nome, nome_normalizado, fabrica, marca_id, lote, estoque_minimo, ativo
      ) values (
        v_chave,
        v_text,
        cimento_core.normalize_key(v_text),
        btrim(coalesce(v_item->>'factory', '')),
        v_marca_id,
        btrim(coalesce(v_item->>'batch', '')),
        greatest(0, cimento_core.safe_numeric(v_item->>'min', 100)),
        true
      )
      on conflict (codigo_legado) do update set
        nome = excluded.nome,
        nome_normalizado = excluded.nome_normalizado,
        fabrica = excluded.fabrica,
        marca_id = excluded.marca_id,
        lote = excluded.lote,
        estoque_minimo = excluded.estoque_minimo,
        ativo = true
      returning id into v_produto_id;

      if jsonb_typeof(v_item->'locations') = 'object' then
        insert into cimento_core.estoque_saldos (produto_id, unidade_estoque_id, quantidade)
        values (
          v_produto_id,
          v_unidade_div_id,
          cimento_core.safe_numeric(v_item->'locations'->>'Divinopolis', 0)
        )
        on conflict (produto_id, unidade_estoque_id) do update set quantidade = excluded.quantidade;

        if v_unidade_arc_id is not null then
          insert into cimento_core.estoque_saldos (produto_id, unidade_estoque_id, quantidade)
          values (
            v_produto_id,
            v_unidade_arc_id,
            cimento_core.safe_numeric(v_item->'locations'->>'Arcos', 0)
          )
          on conflict (produto_id, unidade_estoque_id) do update set quantidade = excluded.quantidade;
        end if;
      else
        insert into cimento_core.estoque_saldos (produto_id, unidade_estoque_id, quantidade)
        values (
          v_produto_id,
          v_unidade_div_id,
          cimento_core.safe_numeric(v_item->>'qty', 0)
        )
        on conflict (produto_id, unidade_estoque_id) do update set quantidade = excluded.quantidade;

        if v_unidade_arc_id is not null then
          insert into cimento_core.estoque_saldos (produto_id, unidade_estoque_id, quantidade)
          values (v_produto_id, v_unidade_arc_id, 0)
          on conflict (produto_id, unidade_estoque_id) do update set quantidade = excluded.quantidade;
        end if;
      end if;
    end loop;
  end if;

  -- M. Clientes e Últimos Preços
  if jsonb_typeof(v_state->'customers') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'customers') with ordinality
    loop
      v_doc := cimento_core.clean_digits(v_item->>'document');
      v_text := btrim(coalesce(v_item->>'name', ''));
      if v_text = '' and v_doc = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'customers', 'ordinal', v_ord, 'motivo', 'Cliente sem nome e sem documento'
        ));
        continue;
      end if;
      if v_text = '' then
        v_text := 'CLIENTE ' || v_doc;
      end if;
      v_chave := case
        when v_doc <> '' then 'doc:' || v_doc
        else 'nome:' || cimento_core.normalize_key(v_text)
      end;
      v_cidade_id := cimento_core.ensure_cidade(v_item->>'city', coalesce(nullif(btrim(v_item->>'uf'), ''), 'MG'));
      v_vendedor_id := cimento_core.ensure_vendedor(v_item->>'salesperson');
      v_forma_id := cimento_core.ensure_forma_pagamento(v_item->>'payment');
      if btrim(coalesce(v_item->>'paymentTerm', '')) <> '' then
        perform cimento_core.ensure_prazo_pagamento(v_item->>'paymentTerm');
      end if;

      insert into cimento_core.clientes (
        chave_legado, documento, nome, nome_normalizado, nome_fantasia,
        endereco_completo, logradouro, numero, complemento, bairro, cep, telefone,
        cidade_id, cidade_nome, uf,
        vendedor_id, vendedor_nome,
        forma_pagamento_id, forma_pagamento_nome, prazo_pagamento, ativo
      ) values (
        v_chave,
        v_doc,
        v_text,
        cimento_core.normalize_key(v_text),
        btrim(coalesce(v_item->>'fantasy', '')),
        btrim(coalesce(v_item->>'address', '')),
        btrim(coalesce(v_item->>'street', '')),
        btrim(coalesce(v_item->>'number', '')),
        btrim(coalesce(v_item->>'complement', '')),
        btrim(coalesce(v_item->>'neighborhood', '')),
        btrim(coalesce(v_item->>'zip', '')),
        btrim(coalesce(v_item->>'phone', '')),
        v_cidade_id,
        btrim(coalesce(v_item->>'city', '')),
        upper(btrim(coalesce(v_item->>'uf', ''))),
        v_vendedor_id,
        btrim(coalesce(v_item->>'salesperson', '')),
        v_forma_id,
        btrim(coalesce(v_item->>'payment', '')),
        btrim(coalesce(v_item->>'paymentTerm', '')),
        true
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
        ativo = true
      returning id into v_cliente_id;

      if jsonb_typeof(v_item->'lastPrices') = 'object' then
        for v_kv in select key, value from jsonb_each_text(v_item->'lastPrices') loop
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

  -- N. Tabelas de frete
  if jsonb_typeof(v_state->'freightRates') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'freightRates') with ordinality
    loop
      v_tipo := lower(btrim(coalesce(v_item->>'type', 'entrega')));
      if v_tipo not in ('entrega', 'retorno', 'galpao') then
        v_tipo := 'entrega';
      end if;
      v_text := btrim(split_part(coalesce(v_item->>'city', ''), '/', 1));
      if v_text = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'freightRates', 'ordinal', v_ord, 'motivo', 'Frete sem cidade informada'
        ));
        continue;
      end if;
      v_cidade_id := cimento_core.ensure_cidade(v_text, 'MG');
      insert into cimento_core.tabelas_frete (
        codigo_legado, tipo, cidade_id, cidade_nome, cidade_normalizada, valor
      ) values (
        nullif(btrim(v_item->>'id'), ''),
        v_tipo,
        v_cidade_id,
        v_text,
        cimento_core.normalize_key(v_text),
        round(greatest(0, cimento_core.safe_numeric(v_item->>'value', 0)), 2)
      )
      on conflict (tipo, cidade_normalizada) do update set
        cidade_id = excluded.cidade_id,
        cidade_nome = excluded.cidade_nome,
        valor = excluded.valor;
    end loop;
  end if;

  -- O. Notas fiscais
  if jsonb_typeof(v_state->'notes') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'notes') with ordinality
    loop
      v_chave := btrim(coalesce(v_item->>'number', v_item->>'invoice', v_item->>'nf', v_item->>'nota', ''));
      v_text := coalesce(nullif(btrim(v_item->>'supplier'), ''), 'Fornecedor nao informado');
      if v_chave = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'notes', 'ordinal', v_ord, 'motivo', 'Nota fiscal sem número'
        ));
        continue;
      end if;
      v_unidade_id := cimento_core.resolve_unidade_estoque(v_item->>'location', false);
      insert into cimento_core.notas_fiscais (
        numero, fornecedor, fornecedor_normalizado, data_emissao,
        numero_ov, pedido_fabrica, motorista_nome, unidade_destino_id,
        quantidade_itens, status, observacao
      ) values (
        v_chave,
        v_text,
        cimento_core.normalize_key(v_text),
        cimento_core.safe_date(coalesce(v_item->>'issue', v_item->>'date', v_item->>'emissionDate')),
        btrim(coalesce(v_item->>'ovNumber', '')),
        btrim(coalesce(v_item->>'factoryOrder', '')),
        btrim(coalesce(v_item->>'loadedBy', '')),
        v_unidade_id,
        greatest(0, coalesce(cimento_core.safe_numeric(v_item->>'items', 1)::integer, 1)),
        coalesce(nullif(btrim(v_item->>'status'), ''), 'Importada'),
        btrim(coalesce(v_item->>'observation', ''))
      )
      on conflict (numero, fornecedor_normalizado) do update set
        data_emissao = coalesce(excluded.data_emissao, cimento_core.notas_fiscais.data_emissao),
        numero_ov = excluded.numero_ov,
        pedido_fabrica = excluded.pedido_fabrica,
        motorista_nome = excluded.motorista_nome,
        unidade_destino_id = excluded.unidade_destino_id,
        quantidade_itens = excluded.quantidade_itens,
        status = excluded.status,
        observacao = excluded.observacao;
    end loop;
  end if;

  -- P. Entradas de estoque
  if jsonb_typeof(v_state->'stockEntries') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'stockEntries') with ordinality
    loop
      v_chave := coalesce(nullif(btrim(v_item->>'id'), ''), 'ENT-LEGADO-' || v_ord::text);
      v_produto_id := cimento_core.resolve_produto(v_item->>'productId', v_item->>'product');
      v_unidade_id := cimento_core.resolve_unidade_estoque(coalesce(v_item->>'location', v_item->>'unit'), false);

      v_nota_id := null;
      if btrim(coalesce(v_item->>'invoice', '')) <> '' then
        select id into v_nota_id
        from cimento_core.notas_fiscais
        where numero = btrim(v_item->>'invoice')
          and fornecedor_normalizado = cimento_core.normalize_key(coalesce(nullif(btrim(v_item->>'supplier'), ''), 'Fornecedor nao informado'))
        limit 1;
      end if;

      v_tipo := nullif(lower(btrim(coalesce(v_item->>'movementType', ''))), '');
      if v_tipo is not null and v_tipo not in ('entrada', 'saida', 'ajuste') then
        v_tipo := null;
      end if;

      insert into cimento_core.entradas_estoque (
        codigo_legado, nota_fiscal_id, produto_id, produto_nome, unidade_estoque_id,
        data_entrada, quantidade, quantidade_solicitada, tipo_movimento,
        fornecedor, numero_nota, numero_ov, pedido_fabrica, motorista_nome,
        distribuicao_iniciada, observacao, manual_token,
        pedido_gerado_codigo, pedido_vinculado_codigo
      ) values (
        v_chave,
        v_nota_id,
        v_produto_id,
        btrim(coalesce(v_item->>'product', '')),
        v_unidade_id,
        cimento_core.safe_date(coalesce(v_item->>'date', v_item->>'issue')),
        cimento_core.safe_numeric(v_item->>'quantity', 0),
        case
          when v_item ? 'requestedQuantity' then cimento_core.safe_numeric(v_item->>'requestedQuantity', null)
          else null
        end,
        v_tipo,
        btrim(coalesce(v_item->>'supplier', '')),
        btrim(coalesce(v_item->>'invoice', '')),
        btrim(coalesce(v_item->>'ovNumber', '')),
        btrim(coalesce(v_item->>'factoryOrder', '')),
        btrim(coalesce(v_item->>'loadedBy', '')),
        coalesce((v_item->>'distributionStarted')::boolean, false)
          or (case when jsonb_typeof(v_item->'allocations') = 'array' then jsonb_array_length(v_item->'allocations') else 0 end) > 0,
        btrim(coalesce(v_item->>'observation', '')),
        btrim(coalesce(v_item->>'manualToken', '')),
        btrim(coalesce(v_item->>'generatedOrderId', '')),
        btrim(coalesce(v_item->>'linkedOrderId', ''))
      )
      on conflict (codigo_legado) do update set
        nota_fiscal_id = excluded.nota_fiscal_id,
        produto_id = excluded.produto_id,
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
        pedido_vinculado_codigo = excluded.pedido_vinculado_codigo;
    end loop;
  end if;

  -- Q. Pedidos e Itens do Pedido (1:N)
  if jsonb_typeof(v_state->'orders') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'orders') with ordinality
    loop
      v_chave := btrim(coalesce(v_item->>'id', ''));
      if v_chave = '' then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'orders', 'ordinal', v_ord, 'motivo', 'Pedido sem código/id'
        ));
        continue;
      end if;

      v_cliente_id := cimento_core.resolve_cliente(
        coalesce(v_item->>'customerDoc', v_item->>'document'),
        v_item->>'customer'
      );
      v_cidade_id := null;
      if v_cliente_id is not null then
        select cidade_id into v_cidade_id from cimento_core.clientes where id = v_cliente_id;
      end if;
      v_vendedor_id := cimento_core.ensure_vendedor(v_item->>'salesperson');
      v_unidade_id := cimento_core.resolve_unidade_estoque(v_item->>'stockLocation', true);
      v_forma_id := cimento_core.ensure_forma_pagamento(v_item->>'payment');

      v_entrada_id := null;
      if btrim(coalesce(v_item->>'sourceEntryId', '')) <> '' then
        select id into v_entrada_id
        from cimento_core.entradas_estoque
        where codigo_legado = btrim(v_item->>'sourceEntryId')
        limit 1;
      end if;

      -- Preserva regra exata de normalização de deliveryStatus de shared/state.js
      v_status := btrim(coalesce(v_item->>'deliveryStatus', ''));
      if v_status = '' then
        v_status := 'Entregue';
      elsif v_status in ('Em carregamento', 'Saiu para entrega') then
        v_status := 'Pedido';
      elsif v_status not in ('Pedido', 'Nao entregue', 'Entregue') then
        v_status := 'Pedido';
      end if;

      v_tipo := case when lower(btrim(coalesce(v_item->>'freightType', ''))) = 'retorno' then 'retorno' else 'entrega' end;

      insert into cimento_core.pedidos (
        codigo, cliente_id, cliente_documento, cliente_nome, endereco_entrega, telefone,
        cidade_id, vendedor_id, vendedor_nome,
        usuario_emissor, usuario_emissor_nome, usuario_emissor_perfil,
        unidade_estoque_id, forma_pagamento_id, forma_pagamento_nome, prazo_pagamento,
        tipo_frete, pedido_retira, carga_direta,
        data_pedido, previsao_entrega, data_painel, slot_carga_diaria, motorista_nome,
        status_financeiro, status_entrega, estoque_baixado,
        distribuicao_pendente, distribuicao_concluida,
        entrada_origem_id, nota_origem, pedido_fabrica_origem,
        produto_resumo, quantidade_total, preco_unitario_medio, valor_total,
        observacao, observacao_entrega, emitido_em
      ) values (
        v_chave,
        v_cliente_id,
        cimento_core.clean_digits(coalesce(v_item->>'customerDoc', v_item->>'document')),
        btrim(coalesce(v_item->>'customer', '')),
        btrim(coalesce(v_item->>'address', '')),
        btrim(coalesce(v_item->>'phone', '')),
        v_cidade_id,
        v_vendedor_id,
        coalesce(nullif(btrim(v_item->>'salesperson'), ''), 'Nao informado'),
        coalesce(nullif(btrim(v_item->>'sellerUser'), ''), 'nao-informado'),
        coalesce(nullif(btrim(v_item->>'sellerName'), ''), 'Nao informado'),
        coalesce(nullif(btrim(v_item->>'sellerRole'), ''), 'Responsavel nao informado'),
        v_unidade_id,
        v_forma_id,
        btrim(coalesce(v_item->>'payment', '')),
        btrim(coalesce(v_item->>'paymentTerm', '')),
        v_tipo,
        coalesce((v_item->>'pickupOrder')::boolean, false),
        coalesce((v_item->>'directLoad')::boolean, false)
          or btrim(coalesce(v_item->>'sourceEntryId', '')) <> ''
          or btrim(coalesce(v_item->>'sourceInvoice', '')) <> '',
        coalesce(cimento_core.safe_date(v_item->>'date'), current_date),
        cimento_core.safe_date(v_item->>'deliveryForecast'),
        cimento_core.safe_date(v_item->>'panelDate'),
        btrim(coalesce(v_item->>'dailyLoadSlot', '')),
        btrim(coalesce(v_item->>'driver', '')),
        case
          when coalesce(v_item->>'status', '') in ('Aberto', 'Parcial', 'Recebido', 'Cancelado')
            then v_item->>'status'
          else 'Aberto'
        end,
        v_status,
        case
          when btrim(coalesce(v_item->>'deliveryStatus', '')) = '' or v_status = 'Entregue' then true
          else coalesce((v_item->>'stockPosted')::boolean, false)
        end,
        coalesce((v_item->>'distributionPending')::boolean, false),
        coalesce((v_item->>'distributionComplete')::boolean, false),
        v_entrada_id,
        btrim(coalesce(v_item->>'sourceInvoice', '')),
        btrim(coalesce(v_item->>'sourceFactoryOrder', '')),
        btrim(coalesce(v_item->>'product', '')),
        greatest(0, cimento_core.safe_numeric(v_item->>'qty', 0)),
        greatest(0, cimento_core.safe_numeric(v_item->>'price', 0)),
        round(greatest(0, cimento_core.safe_numeric(v_item->>'value', 0)), 2),
        btrim(coalesce(v_item->>'observation', '')),
        btrim(coalesce(v_item->>'deliveryNote', '')),
        cimento_core.safe_timestamptz(v_item->>'issuedAt')
      )
      on conflict (codigo) do update set
        cliente_id = excluded.cliente_id,
        cliente_documento = excluded.cliente_documento,
        cliente_nome = excluded.cliente_nome,
        endereco_entrega = excluded.endereco_entrega,
        telefone = excluded.telefone,
        cidade_id = excluded.cidade_id,
        vendedor_id = excluded.vendedor_id,
        vendedor_nome = excluded.vendedor_nome,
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
        emitido_em = excluded.emitido_em
      returning id into v_pedido_id;

      -- Reconcilia itens do pedido de forma idempotente (preservando regra orderItems de pedidos/regras.js)
      delete from cimento_core.pedido_itens where pedido_id = v_pedido_id;

      if (case when jsonb_typeof(v_item->'items') = 'array' then jsonb_array_length(v_item->'items') else 0 end) > 0 then
        v_items_arr := v_item->'items';
      elsif (case when jsonb_typeof(v_item->'directLoadItems') = 'array' then jsonb_array_length(v_item->'directLoadItems') else 0 end) > 0 then
        v_items_arr := v_item->'directLoadItems';
      else
        v_items_arr := jsonb_build_array(jsonb_build_object(
          'productId', coalesce(v_item->>'productId', ''),
          'product', coalesce(v_item->>'product', ''),
          'qty', coalesce(v_item->'qty', '0'::jsonb),
          'price', coalesce(v_item->'price', '0'::jsonb),
          'value', coalesce(v_item->'value', '0'::jsonb),
          'stockLocation', coalesce(v_item->>'stockLocation', ''),
          'sourceEntryId', coalesce(v_item->>'sourceEntryId', ''),
          'sourceInvoice', coalesce(v_item->>'sourceInvoice', ''),
          'sourceFactoryOrder', coalesce(v_item->>'sourceFactoryOrder', '')
        ));
      end if;

      for v_sub, v_sub_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_items_arr) with ordinality
      loop
        v_produto_id := cimento_core.resolve_produto(v_sub->>'productId', v_sub->>'product');
        v_id2 := cimento_core.resolve_unidade_estoque(
          coalesce(nullif(btrim(v_sub->>'stockLocation'), ''), v_item->>'stockLocation'),
          true
        );
        v_id := null;
        if btrim(coalesce(v_sub->>'sourceEntryId', '')) <> '' then
          select id into v_id
          from cimento_core.entradas_estoque
          where codigo_legado = btrim(v_sub->>'sourceEntryId')
          limit 1;
        end if;
        v_qty := greatest(0, cimento_core.safe_numeric(v_sub->>'qty', 0));
        v_price := greatest(0, cimento_core.safe_numeric(v_sub->>'price', 0));
        v_val := round(
          greatest(0, cimento_core.safe_numeric(v_sub->>'value', v_qty * v_price)),
          2
        );
        insert into cimento_core.pedido_itens (
          pedido_id, ordem, produto_id, produto_nome, unidade_estoque_id,
          entrada_origem_id, nota_origem, pedido_fabrica_origem,
          quantidade, preco_unitario, valor_total, origem_carga_direta
        ) values (
          v_pedido_id,
          v_sub_ord::integer,
          v_produto_id,
          btrim(coalesce(v_sub->>'product', v_item->>'product', '')),
          v_id2,
          coalesce(v_id, v_entrada_id),
          btrim(coalesce(v_sub->>'sourceInvoice', v_item->>'sourceInvoice', '')),
          btrim(coalesce(v_sub->>'sourceFactoryOrder', v_item->>'sourceFactoryOrder', '')),
          v_qty,
          v_price,
          v_val,
          coalesce((v_item->>'directLoad')::boolean, false) or coalesce(v_sub ? 'sourceEntryId', false)
        );
      end loop;
    end loop;
  end if;

  -- R. Alocações de entradas de estoque
  if jsonb_typeof(v_state->'stockEntries') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'stockEntries') with ordinality
    loop
      if (case when jsonb_typeof(v_item->'allocations') = 'array' then jsonb_array_length(v_item->'allocations') else 0 end) = 0 then
        continue;
      end if;
      v_chave := coalesce(nullif(btrim(v_item->>'id'), ''), 'ENT-LEGADO-' || v_ord::text);
      select id into v_entrada_id from cimento_core.entradas_estoque where codigo_legado = v_chave;
      if v_entrada_id is null then
        continue;
      end if;

      for v_sub, v_sub_ord in
        select value, ordinality - 1
        from jsonb_array_elements(v_item->'allocations') with ordinality
      loop
        v_tipo := lower(btrim(coalesce(v_sub->>'type', 'order')));
        if v_tipo not in ('order', 'stock') then
          v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
            'dominio', 'stockEntries.allocations', 'entry', v_chave, 'ordinal', v_sub_ord, 'motivo', 'Tipo de alocação inválido'
          ));
          continue;
        end if;
        v_qty := cimento_core.safe_numeric(v_sub->>'qty', 0);
        if v_qty <= 0 then
          v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
            'dominio', 'stockEntries.allocations', 'entry', v_chave, 'ordinal', v_sub_ord, 'motivo', 'Quantidade de alocação <= 0'
          ));
          continue;
        end if;
        v_unidade_id := case
          when v_tipo = 'stock' then cimento_core.resolve_unidade_estoque(v_sub->>'location', true)
          else cimento_core.resolve_unidade_estoque(v_sub->>'location', false)
        end;
        v_pedido_id := null;
        if btrim(coalesce(v_sub->>'orderId', '')) <> '' then
          select id into v_pedido_id from cimento_core.pedidos where codigo = btrim(v_sub->>'orderId') limit 1;
        end if;

        insert into cimento_core.alocacoes_entrada (
          codigo_legado, entrada_estoque_id, tipo, pedido_id, pedido_codigo,
          unidade_estoque_id, quantidade, cliente_nome, cliente_documento, produto_nome
        ) values (
          coalesce(nullif(btrim(v_sub->>'id'), ''), v_chave || '-ALOC-' || v_sub_ord::text),
          v_entrada_id,
          v_tipo,
          v_pedido_id,
          btrim(coalesce(v_sub->>'orderId', '')),
          v_unidade_id,
          v_qty,
          btrim(coalesce(v_sub->>'customer', '')),
          cimento_core.clean_digits(v_sub->>'customerDoc'),
          btrim(coalesce(v_sub->>'product', v_item->>'product', ''))
        )
        on conflict (codigo_legado) do update set
          pedido_id = excluded.pedido_id,
          pedido_codigo = excluded.pedido_codigo,
          unidade_estoque_id = excluded.unidade_estoque_id,
          quantidade = excluded.quantidade,
          cliente_nome = excluded.cliente_nome,
          cliente_documento = excluded.cliente_documento,
          produto_nome = excluded.produto_nome;
      end loop;
    end loop;
  end if;

  -- S. Vínculos N:M Nota Fiscal <-> Pedido
  if jsonb_typeof(v_state->'notes') = 'array' then
    for v_item in select value from jsonb_array_elements(v_state->'notes') loop
      v_chave := btrim(coalesce(v_item->>'number', v_item->>'invoice', v_item->>'nf', v_item->>'nota', ''));
      v_text := coalesce(nullif(btrim(v_item->>'supplier'), ''), 'Fornecedor nao informado');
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

      if jsonb_typeof(v_item->'linkedOrderIds') = 'array' then
        insert into cimento_core.nota_fiscal_pedidos (nota_fiscal_id, pedido_id)
        select distinct v_nota_id, p.id
        from jsonb_array_elements_text(v_item->'linkedOrderIds') as ord_code
        join cimento_core.pedidos p on p.codigo = btrim(ord_code)
        on conflict (nota_fiscal_id, pedido_id) do nothing;
      end if;

      if btrim(coalesce(v_item->>'linkedOrderId', '')) <> '' then
        insert into cimento_core.nota_fiscal_pedidos (nota_fiscal_id, pedido_id)
        select v_nota_id, p.id
        from cimento_core.pedidos p
        where p.codigo = btrim(v_item->>'linkedOrderId')
        on conflict (nota_fiscal_id, pedido_id) do nothing;
      end if;
    end loop;
  end if;

  -- T. Movimentações de estoque
  if jsonb_typeof(v_state->'movements') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'movements') with ordinality
    loop
      v_produto_id := cimento_core.resolve_produto(v_item->>'productId', v_item->>'product');
      v_unidade_id := null;
      if cimento_core.normalize_key(v_item->>'op') like '%divinopolis%' then
        v_unidade_id := v_unidade_div_id;
      elsif cimento_core.normalize_key(v_item->>'op') like '%arcos%' then
        v_unidade_id := v_unidade_arc_id;
      end if;
      insert into cimento_core.movimentacoes_estoque (
        ordem_legado, data_movimento, operacao, produto_id, produto_nome, unidade_estoque_id, quantidade
      ) values (
        v_ord,
        coalesce(cimento_core.safe_date(v_item->>'date'), current_date),
        coalesce(nullif(btrim(v_item->>'op'), ''), 'Movimentacao legada'),
        v_produto_id,
        btrim(coalesce(v_item->>'product', '')),
        v_unidade_id,
        cimento_core.safe_numeric(v_item->>'qty', 0)
      )
      on conflict (ordem_legado) do update set
        data_movimento = excluded.data_movimento,
        operacao = excluded.operacao,
        produto_id = excluded.produto_id,
        produto_nome = excluded.produto_nome,
        unidade_estoque_id = excluded.unidade_estoque_id,
        quantidade = excluded.quantidade;
    end loop;
  end if;

  -- U. Recebíveis (contas a receber)
  if jsonb_typeof(v_state->'receivables') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'receivables') with ordinality
    loop
      v_chave := coalesce(
        nullif(btrim(v_item->>'id'), ''),
        coalesce(nullif(btrim(v_item->>'origin'), ''), 'REC') || '-P' || (v_ord + 1)::text
      );
      v_pedido_id := null;
      if btrim(coalesce(v_item->>'origin', '')) <> '' then
        select id into v_pedido_id from cimento_core.pedidos where codigo = btrim(v_item->>'origin') limit 1;
      end if;
      v_cliente_id := cimento_core.resolve_cliente(null, v_item->>'customer');
      if v_cliente_id is null and v_pedido_id is not null then
        select cliente_id into v_cliente_id from cimento_core.pedidos where id = v_pedido_id;
      end if;
      v_vendedor_id := cimento_core.ensure_vendedor(v_item->>'salesperson');
      v_forma_id := cimento_core.ensure_forma_pagamento(v_item->>'payment');
      v_conta_id := null;
      if btrim(coalesce(v_item->>'accountId', '')) <> '' then
        select id into v_conta_id
        from cimento_core.contas_financeiras
        where codigo_legado = btrim(v_item->>'accountId')
        limit 1;
      end if;

      v_val := round(greatest(0, cimento_core.safe_numeric(v_item->>'value', 0)), 2);
      v_paid := round(greatest(0, cimento_core.safe_numeric(v_item->>'paidValue', 0)), 2);
      if v_paid > v_val then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'receivables',
          'ordinal', v_ord,
          'codigo', v_chave,
          'motivo', 'paidValue excedia value e foi saneado para o valor da parcela'
        ));
        v_paid := v_val;
      end if;

      v_status := btrim(coalesce(v_item->>'status', 'Aberto'));
      if v_status not in ('Aberto', 'Parcial', 'Recebido', 'Cancelado') then
        v_status := case
          when v_val > 0 and v_paid >= v_val then 'Recebido'
          when v_paid > 0 then 'Parcial'
          else 'Aberto'
        end;
      end if;

      insert into cimento_core.recebiveis (
        codigo_legado, pedido_id, pedido_codigo, cliente_id, cliente_nome,
        vendedor_id, vendedor_nome, forma_pagamento_id, forma_pagamento_nome,
        conta_financeira_id, parcela, data_vencimento, valor, valor_pago,
        status, status_faturamento, data_pagamento,
        recebido_por, cancelado_por, cancelado_em
      ) values (
        v_chave,
        v_pedido_id,
        btrim(coalesce(v_item->>'origin', '')),
        v_cliente_id,
        btrim(coalesce(v_item->>'customer', '')),
        v_vendedor_id,
        coalesce(nullif(btrim(v_item->>'salesperson'), ''), 'Nao informado'),
        v_forma_id,
        btrim(coalesce(v_item->>'payment', '')),
        v_conta_id,
        coalesce(nullif(btrim(v_item->>'installment'), ''), '1/1'),
        cimento_core.safe_date(v_item->>'due'),
        v_val,
        v_paid,
        v_status,
        coalesce(nullif(btrim(v_item->>'billingStatus'), ''), 'Nao faturado'),
        cimento_core.safe_date(v_item->>'paymentDate'),
        btrim(coalesce(v_item->>'receivedBy', '')),
        btrim(coalesce(v_item->>'cancelledBy', '')),
        cimento_core.safe_timestamptz(v_item->>'cancelledAt')
      )
      on conflict (codigo_legado) do update set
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
        cancelado_em = excluded.cancelado_em;
    end loop;
  end if;

  -- V. Pedidos excluídos
  if jsonb_typeof(v_state->'deletedOrders') = 'array' then
    for v_item, v_ord in
      select value, ordinality - 1
      from jsonb_array_elements(v_state->'deletedOrders') with ordinality
    loop
      v_chave := btrim(coalesce(v_item->>'orderId', v_item->>'id', ''));
      if v_chave = '' then
        continue;
      end if;
      insert into cimento_core.pedidos_excluidos (
        codigo_pedido, motivo, excluido_por, excluido_em, payload_legado
      ) values (
        v_chave,
        btrim(coalesce(v_item->>'reason', '')),
        btrim(coalesce(v_item->>'deletedBy', '')),
        cimento_core.safe_timestamptz(v_item->>'deletedAt'),
        case when jsonb_typeof(v_item) = 'object' then v_item else '{}'::jsonb end
      )
      on conflict (codigo_pedido) do update set
        motivo = excluded.motivo,
        excluido_por = excluded.excluido_por,
        excluido_em = excluded.excluido_em,
        payload_legado = excluded.payload_legado;
    end loop;
  end if;

  -- Conferência pós-carga e registro de auditoria
  v_validacao := cimento_core.validar_integridade_migracao(p_origem, p_batch_id);
  v_status_migracao := case
    when (v_validacao->>'integridade_ok')::boolean is true and jsonb_array_length(v_rejeitados) = 0 then 'sucesso'
    when (v_validacao->>'integridade_ok')::boolean is true then 'parcial'
    else 'erro'
  end;

  insert into cimento_core.migracoes_relacionais_log (
    origem, lote_origem_id, workspace_revision, status, resumo, rejeitados
  ) values (
    v_loaded->>'origem',
    (v_loaded->>'lote_origem_id')::bigint,
    (v_loaded->>'workspace_revision')::bigint,
    v_status_migracao,
    v_validacao,
    v_rejeitados
  )
  returning id into v_log_id;

  return v_validacao || jsonb_build_object(
    'log_id', v_log_id,
    'status', v_status_migracao,
    'rejeitados_total', jsonb_array_length(v_rejeitados),
    'rejeitados', v_rejeitados
  );
end
$$;

revoke all on all functions in schema cimento_core from public, anon, authenticated;

-- Carga inicial idempotente a partir do workspace já ativado em cimento_app.
do $$
declare
  v_relatorio jsonb;
begin
  if exists (select 1 from cimento_app.workspace where id) then
    v_relatorio := cimento_core.migrar_legado_para_core('cimento_app', null);
    if (v_relatorio->>'integridade_ok')::boolean is not true then
      raise exception 'Falha na conferência pós-carga da migração relacional: %', v_relatorio;
    end if;
  end if;
end
$$;
