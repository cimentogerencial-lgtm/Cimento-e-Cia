-- Confere as cópias materializadas antes de remover as tabelas temporárias.
do $$
declare batch record;
begin
  for batch in select id from cimento_migration.lotes loop
    if (cimento_migration.verify_firestore_snapshot(batch.id)->>'verified')::boolean is not true then
      raise exception 'Snapshot inconsistente. A limpeza foi cancelada.';
    end if;
  end loop;
  if exists (select 1 from cimento_migration.upload_parts) then
    raise exception 'Há uma transferência em andamento. A limpeza foi cancelada.';
  end if;
end $$;
create or replace function cimento_migration.verify_firestore_snapshot(p_batch_id bigint)
returns jsonb
language plpgsql
security invoker
stable
set search_path = ''
as $$
declare
  batch cimento_migration.lotes%rowtype;
  reconstructed jsonb;
  actual_counts jsonb;
  actual_sha256 text;
  verified boolean := true;
begin
  select * into batch from cimento_migration.lotes where id = p_batch_id;
  if not found then
    raise exception using errcode = '22023', message = 'Lote da migração não encontrado.';
  end if;

  reconstructed := batch.raw_state::jsonb;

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

create or replace function cimento_migration.import_firestore_snapshot(p_raw_state text, p_manifest jsonb)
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
  if not imported then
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

do $$
declare domain record;
begin
  for domain in select * from cimento_migration.snapshot_domains() loop
    execute format('drop table cimento_migration.%I', domain.table_name);
  end loop;
end $$;
drop table cimento_migration.upload_parts;

-- O arquivo bruto mantém todos os campos, a ordem e as assinaturas dos lotes.
create index workspace_source_batch_idx on cimento_app.workspace(source_batch);
