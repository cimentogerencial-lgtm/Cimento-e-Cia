create schema cimento_migration;

revoke all on schema cimento_migration from public, anon, authenticated, service_role;

create table cimento_migration.lotes (
  id bigint generated always as identity primary key,
  document_path text not null,
  source_revision text,
  state_sha256 text not null check (state_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_key text generated always as (
    case
      when source_revision is null then 'sha256:' || state_sha256
      else 'revision:' || source_revision
    end
  ) stored,
  state_bytes integer not null check (state_bytes > 0),
  state_length integer not null check (state_length > 0),
  raw_state text not null,
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object'),
  counts jsonb not null check (jsonb_typeof(counts) = 'object'),
  remaining_state jsonb not null check (jsonb_typeof(remaining_state) = 'object'),
  imported_at timestamptz not null default now(),
  unique (document_path, snapshot_key)
);

alter table cimento_migration.lotes enable row level security;

-- Esta lista define a divisão para inspeção. Campos restantes, inclusive
-- coleções desconhecidas e marcas de exclusão, ficam em remaining_state.
create function cimento_migration.snapshot_domains()
returns table (state_key text, table_name text)
language sql
immutable
set search_path = ''
as $$
  values
    ('customers', 'clientes'),
    ('stock', 'produtos'),
    ('orders', 'pedidos'),
    ('stockEntries', 'entradas_estoque'),
    ('movements', 'movimentacoes'),
    ('notes', 'notas_fiscais'),
    ('receivables', 'recebiveis'),
    ('financialAccounts', 'contas_financeiras'),
    ('freightRates', 'fretes'),
    ('usersConfig', 'perfis'),
    ('drivers', 'motoristas'),
    ('salespeople', 'vendedores'),
    ('sellerCities', 'cidades_vendedores'),
    ('paymentMethods', 'formas_pagamento'),
    ('paymentTerms', 'prazos_pagamento'),
    ('paymentRules', 'regras_pagamento')
$$;

do $$
declare
  domain_table text;
begin
  for domain_table in select table_name from cimento_migration.snapshot_domains()
  loop
    execute format(
      'create table cimento_migration.%I (
        batch_id bigint not null references cimento_migration.lotes (id),
        ordinal bigint not null check (ordinal >= 0),
        payload jsonb not null,
        primary key (batch_id, ordinal)
      )',
      domain_table
    );
    execute format('alter table cimento_migration.%I enable row level security', domain_table);
  end loop;
end
$$;

create function cimento_migration.snapshot_counts(p_state jsonb)
returns jsonb
language sql
immutable
strict
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(field.key, jsonb_array_length(field.value)), '{}'::jsonb)
  from jsonb_each(p_state) as field
  where jsonb_typeof(field.value) = 'array'
$$;

create function cimento_migration.snapshot_utf16_length(p_raw_state text)
returns integer
language sql
immutable
strict
set search_path = ''
as $$
  -- JavaScript conta caracteres fora do BMP como duas unidades UTF-16.
  select char_length(p_raw_state) + regexp_count(p_raw_state, U&'[\+010000-\+10FFFF]')
$$;

create function cimento_migration.verify_firestore_snapshot(p_batch_id bigint)
returns jsonb
language plpgsql
security invoker
stable
set search_path = ''
as $$
declare
  batch cimento_migration.lotes%rowtype;
  domain record;
  reconstructed jsonb;
  actual_counts jsonb;
  actual_sha256 text;
  expected_count bigint;
  actual_count bigint;
  first_ordinal bigint;
  last_ordinal bigint;
  domain_values jsonb;
  verified boolean := true;
begin
  select * into batch from cimento_migration.lotes where id = p_batch_id;
  if not found then
    raise exception using errcode = '22023', message = 'Lote da migração não encontrado.';
  end if;

  reconstructed := batch.remaining_state;
  for domain in select * from cimento_migration.snapshot_domains()
  loop
    execute format(
      'select count(*), min(ordinal), max(ordinal), coalesce(jsonb_agg(payload order by ordinal), ''[]''::jsonb)
       from cimento_migration.%I where batch_id = $1',
      domain.table_name
    ) into actual_count, first_ordinal, last_ordinal, domain_values using p_batch_id;

    expected_count := (batch.counts ->> domain.state_key)::bigint;
    if expected_count is null then
      verified := verified and actual_count = 0;
    else
      verified := verified and not (reconstructed ? domain.state_key) and actual_count = expected_count
        and (actual_count = 0 or (first_ordinal = 0 and last_ordinal = actual_count - 1));
      reconstructed := reconstructed || jsonb_build_object(domain.state_key, domain_values);
    end if;
  end loop;

  actual_counts := cimento_migration.snapshot_counts(reconstructed);
  actual_sha256 := encode(sha256(convert_to(batch.raw_state, 'UTF8')), 'hex');
  verified := verified
    and reconstructed = batch.raw_state::jsonb
    and actual_counts = batch.counts
    and actual_sha256 = batch.state_sha256
    and octet_length(convert_to(batch.raw_state, 'UTF8')) = batch.state_bytes
    and cimento_migration.snapshot_utf16_length(batch.raw_state) = batch.state_length
    and (batch.manifest -> 'schemaVersion') is not distinct from '1'::jsonb
    and (batch.manifest ->> 'documentPath') is not distinct from batch.document_path
    and nullif(batch.manifest ->> 'revision', '') is not distinct from batch.source_revision
    and (batch.manifest -> 'counts') is not distinct from batch.counts
    and (batch.manifest ->> 'sha256') is not distinct from batch.state_sha256
    and (batch.manifest -> 'stateBytes') is not distinct from to_jsonb(batch.state_bytes)
    and (batch.manifest -> 'stateLength') is not distinct from to_jsonb(batch.state_length);

  return jsonb_build_object(
    'batchId', batch.id,
    'verified', verified,
    'sha256', actual_sha256,
    'counts', actual_counts
  );
end
$$;

create function cimento_migration.import_firestore_snapshot(p_raw_state text, p_manifest jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  source_state jsonb;
  source_document text;
  source_revision text;
  source_key text;
  source_bytes bytea;
  state_sha256 text;
  state_bytes integer;
  state_length integer;
  counts jsonb;
  copied_keys text[];
  domain record;
  batch_id bigint;
  imported boolean;
  verification jsonb;
begin
  if p_raw_state is null
    or jsonb_typeof(p_manifest) is distinct from 'object'
    or (p_manifest -> 'schemaVersion') is distinct from '1'::jsonb
    or jsonb_typeof(p_manifest -> 'documentPath') is distinct from 'string'
    or coalesce(btrim(p_manifest ->> 'documentPath'), '') = ''
    or coalesce(jsonb_typeof(p_manifest -> 'revision'), '') not in ('string', 'null')
    or jsonb_typeof(p_manifest -> 'sourceFormat') is distinct from 'string'
    or coalesce(btrim(p_manifest ->> 'sourceFormat'), '') = ''
  then
    raise exception using errcode = '22023', message = 'Manifesto de migração inválido.';
  end if;

  begin
    source_state := p_raw_state::jsonb;
  exception
    when invalid_text_representation or untranslatable_character or numeric_value_out_of_range then
      raise exception using errcode = '22023', message = 'O estado não pode ser interpretado como JSONB.';
  end;

  if jsonb_typeof(source_state) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'O estado deve ser um objeto JSON.';
  end if;

  source_document := p_manifest ->> 'documentPath';
  source_revision := nullif(p_manifest ->> 'revision', '');
  source_bytes := convert_to(p_raw_state, 'UTF8');
  state_sha256 := encode(sha256(source_bytes), 'hex');
  state_bytes := octet_length(source_bytes);
  state_length := cimento_migration.snapshot_utf16_length(p_raw_state);
  counts := cimento_migration.snapshot_counts(source_state);

  if (p_manifest ->> 'sha256') is distinct from state_sha256
    or (p_manifest -> 'stateBytes') is distinct from to_jsonb(state_bytes)
    or (p_manifest -> 'stateLength') is distinct from to_jsonb(state_length)
    or (p_manifest -> 'counts') is distinct from counts
  then
    raise exception using errcode = '22023', message = 'O conteúdo do estado difere do manifesto.';
  end if;

  select coalesce(array_agg(state_key), array[]::text[])
  into copied_keys
  from cimento_migration.snapshot_domains()
  where counts ? state_key;

  source_key := case
    when source_revision is null then 'sha256:' || state_sha256
    else 'revision:' || source_revision
  end;

  insert into cimento_migration.lotes (
    document_path, source_revision, state_sha256, state_bytes, state_length, raw_state, manifest, counts, remaining_state
  ) values (
    source_document, source_revision, state_sha256, state_bytes, state_length, p_raw_state, p_manifest, counts, source_state - copied_keys
  )
  on conflict (document_path, snapshot_key) do nothing
  returning id into batch_id;

  imported := batch_id is not null;
  if imported then
    for domain in select * from cimento_migration.snapshot_domains() where counts ? state_key
    loop
      execute format(
        'insert into cimento_migration.%I (batch_id, ordinal, payload)
         select $1, input.ordinal - 1, input.payload
         from jsonb_array_elements($2) with ordinality as input(payload, ordinal)',
        domain.table_name
      ) using batch_id, source_state -> domain.state_key;
    end loop;
  else
    select lot.id
    into batch_id
    from cimento_migration.lotes as lot
    where lot.document_path = source_document
      and lot.snapshot_key = source_key
      and lot.raw_state = p_raw_state;

    if not found then
      raise exception using errcode = '22023', message = 'A revisão já existe com outro conteúdo.';
    end if;
  end if;

  verification := cimento_migration.verify_firestore_snapshot(batch_id);
  if (verification -> 'verified') is distinct from 'true'::jsonb then
    raise exception using errcode = '22023', message = 'A reconstrução do lote não corresponde ao estado de origem.';
  end if;

  return verification || jsonb_build_object('imported', imported);
end
$$;

revoke all on all tables in schema cimento_migration from public, anon, authenticated, service_role;
revoke all on all sequences in schema cimento_migration from public, anon, authenticated, service_role;
revoke all on all functions in schema cimento_migration from public, anon, authenticated, service_role;
