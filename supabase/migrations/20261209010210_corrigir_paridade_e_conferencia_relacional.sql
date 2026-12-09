-- Correções da auditoria da etapa 2. As migrações anteriores permanecem intactas.
alter table cimento_core.pedidos
  add column ordem_legado bigint check (ordem_legado >= 0),
  add column cidade_relatorio text;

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
  select p_state || jsonb_build_object(
    'stock', coalesce((select jsonb_agg(x || jsonb_build_object('id',
        coalesce(nullif(btrim(x->>'id'), ''), 'prod-legado-' || (ord-1)::text)) order by ord)
      from jsonb_array_elements(coalesce(p_state->'stock', '[]'::jsonb)) with ordinality a(x,ord)
      where not coalesce(cimento_core.legacy_product_deleted(x,p_state),false)), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(cimento_core.legacy_customer_payment(x,p_state) order by ord)
      from jsonb_array_elements(coalesce(p_state->'customers', '[]'::jsonb)) with ordinality a(x,ord)
      where not cimento_core.legacy_customer_deleted(x,p_state)), '[]'::jsonb),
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
    where not (coalesce(p_state->'deletedManualStockEntryIds','[]'::jsonb) ? coalesce(x->>'id',''))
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
  ), movements as (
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


create or replace function cimento_core.migrar_legado_para_core(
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
  v_raw_state jsonb;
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
  v_raw_state := v_loaded->'state';
  v_state := cimento_core.legacy_normalized_state(v_raw_state);

  -- Preserva cadastros históricos, mas impede que exclusões reapareçam como ativos.
  update cimento_core.produtos p set ativo=false
  where coalesce(cimento_core.legacy_product_deleted(jsonb_build_object(
    'id',p.codigo_legado,'product',p.nome,'factory',p.fabrica),v_raw_state),false)
    or p.codigo_legado in (
      select coalesce(nullif(btrim(x->>'id'),''),'prod-legado-' || (ord-1)::text)
      from jsonb_array_elements(coalesce(v_raw_state->'stock','[]')) with ordinality a(x,ord)
      where coalesce(cimento_core.legacy_product_deleted(x,v_raw_state),false));
  update cimento_core.clientes c set ativo=false
  where cimento_core.legacy_customer_deleted(jsonb_build_object('document',c.documento,'name',c.nome),v_raw_state);
  delete from cimento_core.estoque_saldos es using cimento_core.produtos p
  where p.id=es.produto_id and not p.ativo;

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
      if v_tipo = 'customer' then continue; end if;
      if v_tipo not in ('city', 'seller') then
        v_rejeitados := v_rejeitados || jsonb_build_array(jsonb_build_object(
          'dominio', 'paymentRules', 'ordinal', v_ord, 'motivo', 'Tipo de regra de pagamento inválido'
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
      v_text := 'MG';
      if v_cliente_id is not null then
        select cidade_id, coalesce(nullif(uf, ''), 'MG') into v_cidade_id, v_text
        from cimento_core.clientes where id = v_cliente_id;
      end if;
      if v_cidade_id is null then
        v_cidade_id := cimento_core.ensure_cidade(cimento_core.legacy_order_city(v_state, v_item), v_text);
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
        codigo, ordem_legado, cidade_relatorio, cliente_id, cliente_documento, cliente_nome, endereco_entrega, telefone,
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
        v_ord,
        cimento_core.legacy_order_city(v_state, v_item),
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
      v_paid := cimento_core.legacy_receivable_paid(v_item);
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

  -- Atualiza o cache relacional a partir do razão da origem normalizada.
  insert into cimento_core.estoque_saldos (produto_id,unidade_estoque_id,quantidade)
  select p.id,u.id,b.quantidade from cimento_core.legacy_stock_balances(v_state) b
  join cimento_core.produtos p on p.codigo_legado=b.codigo_legado and p.ativo
  join cimento_core.unidades_estoque u on u.codigo=b.unidade_codigo
  on conflict (produto_id,unidade_estoque_id) do update set quantidade=excluded.quantidade;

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

create or replace function cimento_core.validar_integridade_migracao(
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
  v_loaded := cimento_core.carregar_estado_origem(p_origem, p_batch_id);
  v_raw_state := v_loaded->'state';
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
    'origem', v_loaded->>'origem',
    'workspace_revision', v_loaded->'workspace_revision',
    'lote_origem_id', v_loaded->'lote_origem_id',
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

-- Reprocessa somente a última origem já migrada; a base bruta permanece imutável.
-- Divergências sem explicação abortam a migração inteira, em vez de apagar dados.
do $$
declare last_run cimento_core.migracoes_relacionais_log; report jsonb;
begin
  select * into last_run from cimento_core.migracoes_relacionais_log
  where status in ('sucesso','parcial') order by id desc limit 1;
  if found then
    report := cimento_core.migrar_legado_para_core(last_run.origem, last_run.lote_origem_id);
    if (report->>'integridade_ok')::boolean is not true then
      raise exception 'Correção relacional recusada: %', report;
    end if;
  end if;
end $$;
