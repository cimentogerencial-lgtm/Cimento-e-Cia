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

-- Reproduz o fallback do JavaScript: zero numérico/vazio/null são falsy;
-- a string "0" e pagamentos parciais explícitos continuam sendo respeitados.
create function cimento_core.legacy_receivable_paid(p_item jsonb)
returns numeric language sql immutable set search_path = '' as $$
  select round(greatest(0, case
    when p_item->>'status' = 'Recebido'
      and coalesce(p_item->'paidValue', 'null'::jsonb) in ('null'::jsonb, '0'::jsonb, 'false'::jsonb, '""'::jsonb)
      then cimento_core.safe_numeric(p_item->>'value', 0)
    else cimento_core.safe_numeric(p_item->>'paidValue', 0)
  end), 2)
$$;

-- normalizeSearch mantém os espaços internos; plainCustomerText os compacta.
create function cimento_core.legacy_search_text(p_text text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(lower(normalize(coalesce(p_text, ''), NFD)), U&'[\0300-\036f]', '', 'g'))
$$;

create function cimento_core.legacy_city_candidate(p_text text)
returns text language sql immutable set search_path = '' as $$
  with candidate as (
    select btrim(regexp_replace(upper(regexp_replace(cimento_core.legacy_search_text(p_text), '\s+', ' ', 'g')), '^CIDADE\s*[:\-]?\s*', '')) as value
  ) select case when value ~ '[A-Z]' and value !~ '\mCEP\M'
    and value !~ '^(BAIRRO|JD\.?|JARDIM|CENTRO|DISTRITO)\M' then value else '' end from candidate
$$;

-- Mesmo encadeamento de customerFromOrder, customerCityText e destinationCity.
create function cimento_core.legacy_order_city(p_state jsonb, p_order jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare customer jsonb; rule jsonb; city text; address text; known text; needle text;
  position integer; matches text[]; parts text[]; i integer;
  document text := cimento_core.clean_digits(coalesce(nullif(p_order->>'customerDoc',''),p_order->>'document'));
begin
  if document <> '' then
    select value into customer from jsonb_array_elements(coalesce(p_state->'customers','[]'))
    where cimento_core.clean_digits(value->>'document') = document limit 1;
  end if;
  if customer is null then
    select value into customer from jsonb_array_elements(coalesce(p_state->'customers','[]'))
    where cimento_core.legacy_search_text(value->>'name') = cimento_core.legacy_search_text(p_order->>'customer') limit 1;
  end if;
  city := btrim(coalesce(customer->>'city',''));
  if city <> '' then return city; end if;
  -- customerCityText usa primeiro a carteira no endereço do cadastro.
  for rule in select value from jsonb_array_elements(coalesce(p_state->'sellerCities','[]')) loop
    if strpos(cimento_core.legacy_search_text(customer->>'address'), cimento_core.legacy_search_text(rule->>'city')) > 0 then
      city := coalesce(rule->>'city','');
      if city <> '' then return city; end if;
      exit;
    end if;
  end loop;
  address := coalesce(p_order->>'address','');
  -- Primeiro nome conhecido com limites de palavra; nomes maiores têm prioridade.
  for known in
    select upper(regexp_replace(cimento_core.legacy_search_text(name), '\s+', ' ', 'g')) from (
      select value->>'city' as name, ordinality as ordering from jsonb_array_elements(coalesce(p_state->'freightRates','[]')) with ordinality
      union all select value->>'city', 1000000 + ordinality from jsonb_array_elements(coalesce(p_state->'sellerCities','[]')) with ordinality
      union all select value->>'city', 2000000 + ordinality from jsonb_array_elements(coalesce(p_state->'customers','[]')) with ordinality
    ) cities where cimento_core.legacy_city_candidate(name) <> ''
    order by length(regexp_replace(cimento_core.legacy_search_text(name), '\s+', ' ', 'g')) desc, ordering
  loop
    needle := cimento_core.legacy_search_text(known);
    position := strpos(cimento_core.legacy_search_text(address), needle);
    if position > 0
      and substring(cimento_core.legacy_search_text(address) from position - 1 for 1) !~ '[a-z0-9]'
      and substring(cimento_core.legacy_search_text(address) from position + length(needle) for 1) !~ '[a-z0-9]' then
      return regexp_replace(known, '\s*/\s*[A-Z]{2}$', '', 'i');
    end if;
  end loop;
  address := regexp_replace(address, '\mCEP\s*[:\-]?\s*\d{5}-?\d{3}\M', '', 'gi');
  matches := regexp_match(address, '(?:^|[,;-])\s*([^,;/-]+?)\s*/\s*([A-Z]{2})(?:\y|$)', 'i');
  if matches is null then matches := regexp_match(address, '(?:^|[,;])\s*([^,;/-]+?)\s*-\s*([A-Z]{2})(?:\y|$)', 'i'); end if;
  if matches is not null then
    city := cimento_core.legacy_city_candidate(matches[1]);
    if city <> '' then return city; end if;
  end if;
  select array_agg(btrim(value) order by ordinal) into parts
  from unnest(string_to_array(address, ',')) with ordinality as split(value, ordinal) where btrim(value) <> '';
  if parts is not null then
    for i in 1..array_length(parts,1) loop
      if parts[i] ~* '^[A-Z]{2}$' then
        if i > 1 then
          city := cimento_core.legacy_city_candidate(parts[i-1]);
          if city <> '' then return city; end if;
        end if;
        exit;
      end if;
    end loop;
  end if;
  return 'NAO INFORMADO';
end $$;

-- Exclusões são avaliadas antes da normalização de texto, como em shared/state.js.
create function cimento_core.legacy_product_deleted(p_item jsonb, p_state jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_state->'deletedProductKeys', '[]'::jsonb) ?
           nullif(p_item->>'id', '')
      or coalesce(p_state->'deletedProductKeys', '[]'::jsonb) ?
           (cimento_core.legacy_search_text(p_item->>'product') || '|' ||
            cimento_core.legacy_search_text(p_item->>'factory'))
$$;

create function cimento_core.legacy_customer_deleted(p_item jsonb, p_state jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_state->'deletedCustomerKeys', '[]'::jsonb) ?
    coalesce(nullif(cimento_core.clean_digits(p_item->>'document'), ''),
             cimento_core.legacy_search_text(p_item->>'name'))
$$;

-- Consolida regras antigas por documento/nome, na ordem em que o frontend as aplica.
create function cimento_core.legacy_customer_payment(p_item jsonb, p_state jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  methods jsonb := '["Boleto","Pix","Cartao","Cartao credito","Cartao debito","Dinheiro","Cheque","Deposito","Transferencia","Permuta"]'::jsonb
    || coalesce(p_state->'paymentMethods', '[]'::jsonb);
  payment text;
  term text := upper(regexp_replace(cimento_core.legacy_search_text(p_item->>'paymentTerm'), '\s+', ' ', 'g'));
  rule jsonb;
  rule_payment text;
  rule_term text;
  rule_document text;
  rule_reference text;
  rule_key text;
begin
  select value into payment from jsonb_array_elements_text(methods)
  where cimento_core.legacy_search_text(value) = cimento_core.legacy_search_text(p_item->>'payment')
  limit 1;
  payment := coalesce(payment, upper(regexp_replace(cimento_core.legacy_search_text(p_item->>'payment'), '\s+', ' ', 'g')));
  for rule in select value from jsonb_array_elements(coalesce(p_state->'paymentRules', '[]'::jsonb)) loop
    if rule->>'type' is distinct from 'customer' then continue; end if;
    rule_document := cimento_core.clean_digits(rule->>'document');
    rule_reference := upper(regexp_replace(cimento_core.legacy_search_text(rule->>'reference'), '\s+', ' ', 'g'));
    rule_payment := coalesce(nullif(rule->>'payment', ''), nullif(rule->>'method', ''), 'Boleto');
    rule_term := upper(regexp_replace(cimento_core.legacy_search_text(rule->>'term'), '\s+', ' ', 'g'));
    rule_key := 'customer|' || rule_document || '|' || lower(rule_reference) || '|' ||
      cimento_core.legacy_search_text(rule_payment) || '|' || lower(rule_term);
    if rule_reference = '' or rule_term = '' or
       coalesce(p_state->'deletedPaymentRuleKeys', '[]'::jsonb) ? rule_key then continue; end if;
    if (rule_document <> '' and rule_document = cimento_core.clean_digits(p_item->>'document')) or
       (rule_document = '' and lower(rule_reference) = cimento_core.normalize_key(p_item->>'name')) then
      if methods ? rule_payment then payment := rule_payment; end if;
      term := rule_term;
    end if;
  end loop;
  return p_item || jsonb_build_object('payment', payment, 'paymentTerm', term);
end $$;

create function cimento_core.legacy_normalized_state(p_state jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with regras as materialized (
    select jsonb_build_object(
      'paymentMethods',coalesce(p_state->'paymentMethods','[]'),
      'paymentRules',coalesce(p_state->'paymentRules','[]'),
      'deletedPaymentRuleKeys',coalesce(p_state->'deletedPaymentRuleKeys','[]'),
      'deletedCustomerKeys',coalesce(p_state->'deletedCustomerKeys','[]')
    ) as parametros
  )
  select p_state || jsonb_build_object(
    'stock', coalesce((select jsonb_agg(x || jsonb_build_object('id',
        coalesce(nullif(btrim(x->>'id'), ''), 'prod-legado-' || (ord-1)::text)) order by ord)
      from jsonb_array_elements(coalesce(p_state->'stock', '[]'::jsonb)) with ordinality a(x,ord)
      where not coalesce(cimento_core.legacy_product_deleted(x,p_state),false)), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(cimento_core.legacy_customer_payment(x,parametros) order by ord)
      from jsonb_array_elements(coalesce(p_state->'customers', '[]'::jsonb)) with ordinality a(x,ord)
      cross join regras where not cimento_core.legacy_customer_deleted(x,parametros)), '[]'::jsonb),
    -- Referências antigas continuam explicando catálogos já criados na primeira carga.
    'paymentTerms', coalesce((select jsonb_agg(value) from (
      select value from jsonb_array_elements_text(coalesce(p_state->'paymentTerms','[]'))
      union select x->>'paymentTerm' from jsonb_array_elements(coalesce(p_state->'customers','[]')) x
      where btrim(coalesce(x->>'paymentTerm',''))<>''
    ) refs), '[]'::jsonb),
    'paymentMethods', coalesce((select jsonb_agg(value) from (
      select value from jsonb_array_elements_text(coalesce(p_state->'paymentMethods','[]'))
      union select x->>'payment' from jsonb_array_elements(coalesce(p_state->'customers','[]')) x
      where btrim(coalesce(x->>'payment',''))<>''
    ) refs), '[]'::jsonb),
    'salespeople', coalesce((select jsonb_agg(value) from (
      select value from jsonb_array_elements_text(coalesce(p_state->'salespeople','[]'))
      union select x->>'salesperson' from jsonb_array_elements(coalesce(p_state->'customers','[]')) x
      where btrim(coalesce(x->>'salesperson',''))<>''
    ) refs), '[]'::jsonb)
  )
$$;

-- Saldos independentes do cache qty/locations: mesmo critério de calculateStockBalances.
create function cimento_core.legacy_stock_balances(p_state jsonb)
returns table(codigo_legado text, unidade_codigo text, quantidade numeric(14,4))
language sql immutable set search_path = '' as $$
  with products as (
    select distinct on (btrim(x->>'id')) btrim(x->>'id') code,
      cimento_core.normalize_product_key(x->>'product') name
    from jsonb_array_elements(p_state->'stock') with ordinality a(x,ord)
    where btrim(coalesce(x->>'product','')) <> '' order by btrim(x->>'id'), ord desc
  ), entries as (
    select x from jsonb_array_elements(coalesce(p_state->'stockEntries','[]'::jsonb)) x
    where not ((select coalesce(p_state->'deletedManualStockEntryIds','[]'::jsonb)) ? coalesce(x->>'id',''))
  ), entry_rows as (
    select e.x->>'productId' product_id, cimento_core.normalize_product_key(e.x->>'product') product_name,
      a.x->>'location' location, cimento_core.safe_numeric(a.x->>'qty',0) qty
    from entries e cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e.x->'allocations')='array' then e.x->'allocations' else '[]'::jsonb end) a(x)
    where a.x->>'type'='stock'
    union all
    select x->>'productId', cimento_core.normalize_product_key(x->>'product'), x->>'location',
      cimento_core.safe_numeric(x->>'quantity',0) from entries
    where not coalesce((x->>'distributionStarted')::boolean,false)
      and (case when jsonb_typeof(x->'allocations')='array' then jsonb_array_length(x->'allocations') else 0 end)=0
      and x->>'location' in ('Divinopolis','Arcos')
  ), order_rows as (
    select item.x->>'productId' product_id, cimento_core.normalize_product_key(item.x->>'product') product_name,
      case when cimento_core.legacy_search_text(coalesce(nullif(item.x->>'stockLocation',''),o.x->>'stockLocation'))='arcos'
        then 'Arcos' else 'Divinopolis' end location,
      -cimento_core.safe_numeric(item.x->>'qty',0) qty
    from jsonb_array_elements(coalesce(p_state->'orders','[]'::jsonb)) o(x)
    cross join lateral jsonb_array_elements(case
      when jsonb_typeof(o.x->'items')='array' and o.x->'items'<>'[]'::jsonb then o.x->'items'
      when jsonb_typeof(o.x->'directLoadItems')='array' and o.x->'directLoadItems'<>'[]'::jsonb then o.x->'directLoadItems'
      else jsonb_build_array(o.x) end) item(x)
    where coalesce(nullif(o.x->>'deliveryStatus',''),'Entregue')='Entregue'
      and not coalesce((o.x->>'directLoad')::boolean,false)
      and coalesce(o.x->>'sourceEntryId','')='' and coalesce(o.x->>'sourceInvoice','')=''
  ), movements as materialized (
    select * from entry_rows union all select * from order_rows
  )
  select p.code, u.code, coalesce(sum(m.qty),0)::numeric(14,4)
  from products p cross join (values ('Divinopolis'),('Arcos')) u(code)
  left join movements m on (m.product_id=p.code or (p.name<>'' and m.product_name=p.name))
    and cimento_core.legacy_search_text(m.location)=lower(u.code)
  group by p.code,u.code
$$;

create or replace function cimento_core.resolve_produto(p_codigo text, p_nome text)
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
    where ativo and codigo_legado = v_codigo
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_key <> '' then
    select id into v_id
    from cimento_core.produtos
    where ativo and cimento_core.normalize_product_key(nome) = v_key
    order by created_at asc
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_norm <> '' then
    select id into v_id
    from cimento_core.produtos
    where ativo and nome_normalizado = v_norm
    order by created_at asc
    limit 1;
    return v_id;
  end if;

  return null;
end
$$;

create or replace function cimento_core.resolve_cliente(p_documento text, p_nome text)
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
    where ativo and documento = v_doc
    order by created_at asc
    limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if v_norm <> '' then
    select id into v_id
    from cimento_core.clientes
    where ativo and nome_normalizado = v_norm
    order by created_at asc
    limit 1;
    return v_id;
  end if;

  return null;
end
$$;

-- Conjunto independente de identidades esperadas. Não consulta cimento_core.
-- DISTINCT explica consolidações; filtros explicam rejeições; UNION inclui
-- referências que criam vendedores/formas/prazos fora das listas de configuração.
create function cimento_core.legacy_expected_keys(p_state jsonb)
returns table(dominio text, chave text) language sql immutable set search_path = '' as $$
with
customers as (select value x from jsonb_array_elements(coalesce(p_state->'customers','[]'))),
valid_customers as (select x, case when cimento_core.clean_digits(x->>'document') <> '' then 'doc:' || cimento_core.clean_digits(x->>'document')
  else 'nome:' || cimento_core.normalize_key(x->>'name') end as key from customers
  where btrim(coalesce(x->>'name','')) <> '' or cimento_core.clean_digits(x->>'document') <> ''),
products as (select value x, (ordinality-1)::text ord from jsonb_array_elements(coalesce(p_state->'stock','[]')) with ordinality),
valid_products as (select x, coalesce(nullif(btrim(x->>'id'),''),'prod-legado-' || ord) key from products
  where btrim(regexp_replace(coalesce(x->>'product',''),'\s*-\s*(divinopolis|arcos)\s*$','','i')) <> ''),
orders as (select value x, ordinality ord from jsonb_array_elements(coalesce(p_state->'orders','[]')) with ordinality),
valid_orders as (select distinct on (btrim(x->>'id')) x, btrim(x->>'id') key from orders
  where btrim(coalesce(x->>'id','')) <> '' order by btrim(x->>'id'), ord desc),
entries as (select value x, coalesce(nullif(btrim(value->>'id'),''),'ENT-LEGADO-' || (ordinality-1)::text) key
  from jsonb_array_elements(coalesce(p_state->'stockEntries','[]')) with ordinality),
notes as (select value x, btrim(coalesce(value->>'number',value->>'invoice',value->>'nf',value->>'nota','')) number,
  cimento_core.normalize_key(coalesce(nullif(btrim(value->>'supplier'),''),'Fornecedor nao informado')) supplier
  from jsonb_array_elements(coalesce(p_state->'notes','[]'))),
receivables as (select value x, coalesce(nullif(btrim(value->>'id'),''),
  coalesce(nullif(btrim(value->>'origin'),''),'REC') || '-P' || ordinality::text) key
  from jsonb_array_elements(coalesce(p_state->'receivables','[]')) with ordinality),
seller_cities as (select value x from jsonb_array_elements(coalesce(p_state->'sellerCities','[]'))),
rules as (select value x from jsonb_array_elements(coalesce(p_state->'paymentRules','[]'))
  where lower(btrim(coalesce(value->>'type','city'))) in ('city','seller')),
seller_names as (
  select value as name from jsonb_array_elements_text(coalesce(p_state->'salespeople','[]'))
  union all select x->>'salesperson' from seller_cities
  union all select x->>'salesperson' from valid_customers
  union all select x->>'salesperson' from orders where btrim(coalesce(x->>'id',''))<>''
  union all select x->>'salesperson' from receivables
  union all select x->>'reference' from rules where lower(btrim(coalesce(x->>'type','city')))='seller'
    and btrim(coalesce(x->>'reference',''))<>'' and btrim(coalesce(x->>'payment',x->>'method',''))<>'' and btrim(coalesce(x->>'term',''))<>''
),
payment_names as (
  select value as name from jsonb_array_elements_text(coalesce(p_state->'paymentMethods','[]'))
  union all select coalesce(x->>'payment',x->>'method') from rules
  union all select x->>'payment' from valid_customers
  union all select x->>'payment' from orders where btrim(coalesce(x->>'id',''))<>''
  union all select x->>'payment' from receivables
),
term_names as (
  select value as name from jsonb_array_elements_text(coalesce(p_state->'paymentTerms','[]'))
  union all select x->>'term' from rules
  union all select x->>'paymentTerm' from valid_customers
),
expected as (
  select 'clientes' as domain, key from valid_customers
  union all select 'produtos', key from valid_products
  union all select 'pedidos', key from valid_orders
  union all select 'entradas_estoque', key from entries
  union all select 'movimentacoes_estoque', ordinality::text from jsonb_array_elements(coalesce(p_state->'movements','[]')) with ordinality
  union all select 'notas_fiscais', jsonb_build_array(number,supplier)::text from notes where number <> ''
  union all select 'recebiveis', key from receivables
  union all select 'contas_financeiras', coalesce(nullif(btrim(x->>'id'),''),cimento_core.normalize_key(x->>'name'))
    from jsonb_array_elements(coalesce(p_state->'financialAccounts','[]')) x
    where coalesce(nullif(btrim(x->>'id'),''),cimento_core.normalize_key(x->>'name')) <> ''
  union all select 'tabelas_frete', jsonb_build_array(case when lower(btrim(coalesce(x->>'type','entrega'))) in ('entrega','retorno','galpao')
      then lower(btrim(coalesce(x->>'type','entrega'))) else 'entrega' end, cimento_core.normalize_key(btrim(split_part(x->>'city','/',1))))::text
    from jsonb_array_elements(coalesce(p_state->'freightRates','[]')) x where btrim(coalesce(split_part(x->>'city','/',1),'')) <> ''
  union all select 'vendedores', cimento_core.normalize_key(name) from seller_names where cimento_core.normalize_key(name) not in ('','nao informado')
  union all select 'vendedor_cidades', jsonb_build_array(cimento_core.normalize_key(x->>'salesperson'),
      cimento_core.normalize_key(btrim(split_part(x->>'city','/',1))),
      case when upper(btrim(x->>'uf')) ~ '^[A-Z]{2}$' then lower(btrim(x->>'uf')) else 'mg' end)::text
    from seller_cities where cimento_core.normalize_key(x->>'salesperson') not in ('','nao informado')
      and cimento_core.normalize_key(btrim(split_part(x->>'city','/',1))) not in ('','-','nao informado')
  union all select 'motoristas', cimento_core.normalize_key(value) from jsonb_array_elements_text(coalesce(p_state->'drivers','[]')) where cimento_core.normalize_key(value) <> ''
  union all select 'formas_pagamento', cimento_core.normalize_key(name) from payment_names where cimento_core.normalize_key(name) <> ''
  union all select 'prazos_pagamento', cimento_core.normalize_key(name) from term_names where cimento_core.normalize_key(name) <> ''
  union all select 'regras_pagamento', jsonb_build_array(lower(btrim(coalesce(x->>'type','city'))),cimento_core.normalize_key(x->>'reference'),
      cimento_core.normalize_key(coalesce(x->>'payment',x->>'method')),cimento_core.normalize_key(x->>'term'))::text
    from rules where btrim(coalesce(x->>'reference',''))<>'' and btrim(coalesce(x->>'payment',x->>'method',''))<>'' and btrim(coalesce(x->>'term',''))<>''
  union all select 'pedido_itens', jsonb_build_array(o.key, item.ordinality)::text from valid_orders o
    cross join lateral jsonb_array_elements(case
      when (case when jsonb_typeof(o.x->'items')='array' then jsonb_array_length(o.x->'items') else 0 end)>0 then o.x->'items'
      when (case when jsonb_typeof(o.x->'directLoadItems')='array' then jsonb_array_length(o.x->'directLoadItems') else 0 end)>0 then o.x->'directLoadItems'
      else '[{}]'::jsonb end) with ordinality as item(value, ordinality)
  union all select 'alocacoes_entrada', coalesce(nullif(btrim(a.value->>'id'),''), e.key || '-ALOC-' || (a.ordinality-1)::text)
    from entries e cross join lateral jsonb_array_elements(case when jsonb_typeof(e.x->'allocations')='array' then e.x->'allocations' else '[]'::jsonb end) with ordinality a
    where lower(btrim(coalesce(a.value->>'type','order'))) in ('order','stock') and cimento_core.safe_numeric(a.value->>'qty',0)>0
  union all select 'nota_fiscal_pedidos', jsonb_build_array(n.number,n.supplier,o.key)::text from notes n
    cross join lateral (select value code from jsonb_array_elements_text(case when jsonb_typeof(n.x->'linkedOrderIds')='array' then n.x->'linkedOrderIds' else '[]'::jsonb end)
      union select n.x->>'linkedOrderId') links join valid_orders o on o.key=btrim(links.code) where n.number<>''
  union all select 'cliente_ultimos_precos', jsonb_build_array(c.key, btrim(p.key))::text from valid_customers c
    cross join lateral jsonb_each_text(case when jsonb_typeof(c.x->'lastPrices')='object' then c.x->'lastPrices' else '{}'::jsonb end) p where btrim(p.key)<>'' and cimento_core.safe_numeric(p.value,-1)>=0
  union all select 'estoque_saldos', jsonb_build_array(p.key,u.code)::text from valid_products p cross join (values ('Divinopolis'),('Arcos')) u(code)
)
select distinct domain, key from expected
$$;
create or replace function cimento_core.validar_integridade_migracao(
  p_estado jsonb
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare

  v_state jsonb;
  v_raw_state jsonb;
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
  v_counts_ok boolean;
  v_stock_differences bigint;
  v_expected_counts jsonb;
  v_domain text;
  v_expected bigint;
  v_actual bigint;
begin
  v_raw_state := p_estado;
  v_state := cimento_core.legacy_normalized_state(v_raw_state);

  select coalesce(sum(round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2)), 0)
  into v_soma_pedidos_origem
  from jsonb_array_elements(coalesce(v_state->'orders', '[]'::jsonb)) as x
  where btrim(coalesce(x->>'id', '')) <> '';

  select coalesce(sum(valor_total), 0) into v_soma_pedidos_core from cimento_core.pedidos;

  select
    coalesce(sum(round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2)), 0),
    coalesce(sum(least(
      round(greatest(0, cimento_core.safe_numeric(x->>'value', 0)), 2),
      cimento_core.legacy_receivable_paid(x)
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

  select coalesce(sum(quantidade),0) into v_soma_estoque_origem
  from cimento_core.legacy_stock_balances(v_state);
  select coalesce(sum(es.quantidade),0) into v_soma_estoque_core
  from cimento_core.estoque_saldos es join cimento_core.produtos p on p.id=es.produto_id where p.ativo;
  with expected as (
    select b.codigo_legado,b.unidade_codigo,b.quantidade from cimento_core.legacy_stock_balances(v_state) b
  ), actual as (
    select p.codigo_legado,u.codigo unidade_codigo,es.quantidade from cimento_core.estoque_saldos es
    join cimento_core.produtos p on p.id=es.produto_id and p.ativo
    join cimento_core.unidades_estoque u on u.id=es.unidade_estoque_id
  )
  select count(*) into v_stock_differences from expected e full join actual a
    using(codigo_legado,unidade_codigo) where e.quantidade is distinct from a.quantidade;

  select count(*) into v_pedidos_sem_itens
  from cimento_core.pedidos p
  where not exists (select 1 from cimento_core.pedido_itens pi where pi.pedido_id = p.id);

  v_contagens := jsonb_build_object(
    'clientes', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'customers'), 0),
      'core', (select count(*) from cimento_core.clientes)
    ),
    'produtos', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'stock'), 0),
      'core', (select count(*) from cimento_core.produtos)
    ),
    'pedidos', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'orders'), 0),
      'core', (select count(*) from cimento_core.pedidos),
      'itens_core', (select count(*) from cimento_core.pedido_itens),
      'pedidos_sem_itens', v_pedidos_sem_itens
    ),
    'entradas_estoque', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'stockEntries'), 0),
      'core', (select count(*) from cimento_core.entradas_estoque),
      'alocacoes_core', (select count(*) from cimento_core.alocacoes_entrada)
    ),
    'movimentacoes_estoque', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'movements'), 0),
      'core', (select count(*) from cimento_core.movimentacoes_estoque)
    ),
    'notas_fiscais', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'notes'), 0),
      'core', (select count(*) from cimento_core.notas_fiscais)
    ),
    'recebiveis', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'receivables'), 0),
      'core', (select count(*) from cimento_core.recebiveis)
    ),
    'contas_financeiras', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'financialAccounts'), 0),
      'core', (select count(*) from cimento_core.contas_financeiras)
    ),
    'tabelas_frete', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'freightRates'), 0),
      'core', (select count(*) from cimento_core.tabelas_frete)
    ),
    'vendedores', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'salespeople'), 0),
      'core', (select count(*) from cimento_core.vendedores)
    ),
    'vendedor_cidades', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'sellerCities'), 0),
      'core', (select count(*) from cimento_core.vendedor_cidades)
    ),
    'motoristas', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'drivers'), 0),
      'core', (select count(*) from cimento_core.motoristas)
    ),
    'formas_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'paymentMethods'), 0),
      'core', (select count(*) from cimento_core.formas_pagamento)
    ),
    'prazos_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'paymentTerms'), 0),
      'core', (select count(*) from cimento_core.prazos_pagamento)
    ),
    'regras_pagamento', jsonb_build_object(
      'lidos', coalesce(jsonb_array_length(v_raw_state->'paymentRules'), 0),
      'core', (select count(*) from cimento_core.regras_pagamento)
    )
  );

  -- Contagens esperadas vêm das chaves válidas da origem, não do conteúdo do destino.
  select coalesce(jsonb_object_agg(dominio, total), '{}'::jsonb) into v_expected_counts
  from (select dominio, count(*) as total from cimento_core.legacy_expected_keys(v_state) group by dominio) expected;
  for v_domain in select unnest(array[
    'clientes','produtos','pedidos','entradas_estoque','movimentacoes_estoque',
    'notas_fiscais','recebiveis','contas_financeiras','tabelas_frete','vendedores',
    'vendedor_cidades','motoristas','formas_pagamento','prazos_pagamento','regras_pagamento',
    'pedido_itens','alocacoes_entrada','nota_fiscal_pedidos','cliente_ultimos_precos','estoque_saldos'
  ]) loop
    v_expected := coalesce((v_expected_counts->>v_domain)::bigint, 0);
    if v_domain in ('clientes','produtos') then
      execute format('select count(*) from cimento_core.%I where ativo',v_domain) into v_actual;
    elsif v_domain='cliente_ultimos_precos' then
      select count(*) into v_actual from cimento_core.cliente_ultimos_precos cp
      join cimento_core.clientes c on c.id=cp.cliente_id where c.ativo;
    else
      execute format('select count(*) from cimento_core.%I',v_domain) into v_actual;
    end if;
    v_contagens := v_contagens || jsonb_build_object(v_domain,
      coalesce(v_contagens->v_domain, '{}'::jsonb) || jsonb_build_object(
        'esperados', v_expected, 'core', v_actual, 'bate', v_expected = v_actual));
  end loop;
  select bool_and((value->>'bate')::boolean) into v_counts_ok from jsonb_each(v_contagens);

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
    and v_pedidos_sem_itens = 0
    and v_counts_ok
    and v_stock_differences=0;

  return jsonb_build_object(
    'origem', 'firestore',
    'pedidos_sem_itens',v_pedidos_sem_itens,
    'integridade_ok', v_ok,
    'contagens_ok', v_counts_ok,
    'estoque_divergencias', v_stock_differences,
    'inativos_preservados', jsonb_build_object(
      'clientes',(select count(*) from cimento_core.clientes where not ativo),
      'produtos',(select count(*) from cimento_core.produtos where not ativo)),
    'contagens', v_contagens,
    'totais', v_totais
  );
end
$$;

create or replace function cimento_core.consultar_media_ponderada_vendas(
  p_cidade text default null,
  p_produtos text[] default null,
  p_data_inicio date default null,
  p_data_fim date default null
)
returns table (
  cidade text,
  produto text,
  quantidade_total numeric(14, 4),
  valor_total numeric(12, 2),
  media_ponderada numeric(14, 4),
  frete numeric(12, 2)
)
language sql
stable
set search_path = ''
as $$
  with filtros as (
    select
      nullif(cimento_core.normalize_key(p_cidade), '') as cidade_key,
      case
        when p_produtos is null or cardinality(p_produtos) = 0 then null::text[]
        else array(
          select distinct cimento_core.normalize_key(elem)
          from unnest(p_produtos) as elem
          where cimento_core.normalize_key(elem) <> ''
        )
      end as produto_keys
  ),
  base as (
    select
      p.ordem_legado, p.codigo, pi.ordem as item_ordem,
      coalesce(nullif(p.cidade_relatorio, ''), nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO') as cidade_label,
      cimento_core.normalize_key(
        coalesce(nullif(p.cidade_relatorio, ''), nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO')
      ) as cidade_norm,
      coalesce(nullif(btrim(pi.produto_nome), ''), nullif(btrim(p.produto_resumo), ''), '-') as produto_label,
      cimento_core.normalize_key(
        coalesce(nullif(btrim(pi.produto_nome), ''), nullif(btrim(p.produto_resumo), ''), '-')
      ) as produto_norm,
      pi.quantidade,
      case
        when pi.valor_total > 0 then pi.valor_total
        else round((pi.quantidade * pi.preco_unitario)::numeric, 2)
      end as linha_valor,
      coalesce(tf.valor, 0)::numeric(12, 2) as frete_valor
    from cimento_core.pedidos p
    join cimento_core.pedido_itens pi on pi.pedido_id = p.id
    left join cimento_core.clientes cl on cl.id = p.cliente_id
    left join cimento_core.cidades c on c.id = coalesce(p.cidade_id, cl.cidade_id)
    left join cimento_core.tabelas_frete tf
      on tf.tipo = p.tipo_frete
     and tf.cidade_normalizada = cimento_core.normalize_key(split_part(
       coalesce(nullif(p.cidade_relatorio, ''), nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO'), '/', 1))
    where p.pedido_retira is not true
      and pi.quantidade > 0
      and (p_data_inicio is null or p.data_pedido >= p_data_inicio)
      and (p_data_fim is null or p.data_pedido <= p_data_fim)
  )
  select
    min(b.cidade_label) as cidade,
    min(b.produto_label) as produto,
    sum(b.quantidade)::numeric(14, 4) as quantidade_total,
    sum(b.linha_valor)::numeric(12, 2) as valor_total,
    round(
      (sum(b.linha_valor) / nullif(sum(b.quantidade), 0))::numeric,
      4
    )::numeric(14, 4) as media_ponderada,
    coalesce((array_agg(b.frete_valor order by b.ordem_legado nulls last, b.codigo, b.item_ordem)
      filter (where b.frete_valor <> 0))[1], 0)::numeric(12, 2) as frete
  from base b
  cross join filtros f
  where (f.cidade_key is null or strpos(b.cidade_norm, f.cidade_key) > 0)
    and (f.produto_keys is null or cardinality(f.produto_keys) = 0 or b.produto_norm = any(f.produto_keys))
  group by b.cidade_norm, b.produto_norm
  order by min(b.cidade_label), min(b.produto_label)
$$;

create or replace function cimento_core.consultar_pedidos_relatorio(
  p_produto text default null,
  p_data_inicio date default null,
  p_data_fim date default null,
  p_vendedor_id uuid default null,
  p_status_entrega text default null,
  p_limite integer default 500,
  p_offset integer default 0
)
returns table (
  pedido_id uuid,
  codigo text,
  data_pedido date,
  cliente_nome text,
  cliente_documento text,
  cidade_nome text,
  vendedor_nome text,
  status_entrega text,
  status_financeiro text,
  carga_direta boolean,
  pedido_retira boolean,
  tipo_frete text,
  report_qty numeric(14, 4),
  report_value numeric(12, 2),
  itens_count bigint
)
language sql
stable
set search_path = ''
as $$
  with filtro as (
    select nullif(cimento_core.normalize_key(p_produto), '') as produto_key
  ),
  itens_filtrados as (
    select
      pi.pedido_id,
      count(*) as itens_count,
      coalesce(sum(pi.quantidade), 0)::numeric(14, 4) as soma_qty,
      coalesce(
        sum(
          case
            when pi.valor_total > 0 then pi.valor_total
            else round((pi.quantidade * pi.preco_unitario)::numeric, 2)
          end
        ),
        0
      )::numeric(12, 2) as soma_val
    from cimento_core.pedido_itens pi
    cross join filtro f
    where f.produto_key is null
       or cimento_core.normalize_key(pi.produto_nome) = f.produto_key
    group by pi.pedido_id
  )
  select
    p.id as pedido_id,
    p.codigo,
    p.data_pedido,
    p.cliente_nome,
    p.cliente_documento,
    coalesce(nullif(p.cidade_relatorio, ''), c.nome, nullif(cl.cidade_nome, ''), 'NAO INFORMADO') as cidade_nome,
    p.vendedor_nome,
    p.status_entrega,
    p.status_financeiro,
    p.carga_direta,
    p.pedido_retira,
    p.tipo_frete,
    case
      when f.produto_key is not null then coalesce(it.soma_qty, 0)::numeric(14, 4)
      else p.quantidade_total
    end as report_qty,
    case
      when f.produto_key is not null then coalesce(it.soma_val, 0)::numeric(12, 2)
      else p.valor_total
    end as report_value,
    coalesce(it.itens_count, 0) as itens_count
  from cimento_core.pedidos p
  cross join filtro f
  left join itens_filtrados it on it.pedido_id = p.id
  left join cimento_core.clientes cl on cl.id = p.cliente_id
  left join cimento_core.cidades c on c.id = coalesce(p.cidade_id, cl.cidade_id)
  where (p_data_inicio is null or p.data_pedido >= p_data_inicio)
    and (p_data_fim is null or p.data_pedido <= p_data_fim)
    and (p_vendedor_id is null or p.vendedor_id = p_vendedor_id)
    and (p_status_entrega is null or p.status_entrega = p_status_entrega)
    and (f.produto_key is null or it.pedido_id is not null)
  order by p.data_pedido desc, p.codigo desc
  limit greatest(coalesce(p_limite, 500), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- Mantém o modelo privado: nenhum novo helper ou consulta é exposto ao cliente.
revoke all on all functions in schema cimento_core from public, anon, authenticated;
