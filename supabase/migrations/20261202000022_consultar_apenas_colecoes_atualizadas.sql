alter table cimento_app.workspace
add column key_revisions jsonb not null default '{}'::jsonb;

update cimento_app.workspace
set key_revisions = (
  select jsonb_object_agg(key, revision)
  from (
    select state_key as key from cimento_migration.snapshot_domains()
    union
    select key from jsonb_each(extra)
  ) keys
)
where id;

create or replace function cimento_app.cimento_load(p_known_revision bigint default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  member cimento_app.members;
  workspace cimento_app.workspace;
  domain record;
  field record;
  result jsonb := '{}'::jsonb;
  items jsonb;
begin
  member := cimento_app.require_member();
  -- A revisão e as coleções devem pertencer à mesma transação de gravação.
  select * into strict workspace from cimento_app.workspace where id for share;
  if p_known_revision = workspace.revision then
    return jsonb_build_object('revision', workspace.revision, 'unchanged', true);
  end if;
  if p_known_revision > workspace.revision then
    p_known_revision := null;
  end if;

  for field in select * from jsonb_each(workspace.extra) loop
    if p_known_revision is null
      or coalesce((workspace.key_revisions->>field.key)::bigint, workspace.revision) > p_known_revision then
      result := result || jsonb_build_object(field.key, field.value);
    end if;
  end loop;

  for domain in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
    if p_known_revision is null
      or coalesce((workspace.key_revisions->>domain.state_key)::bigint, workspace.revision) > p_known_revision then
      execute format(
        'select coalesce(jsonb_agg(payload order by ordinal), ''[]''::jsonb) from cimento_app.%I',
        domain.table_name
      ) into items;
      result := result || jsonb_build_object(domain.state_key, items);
    end if;
  end loop;
  if member.administrator then
    select coalesce(jsonb_agg(cimento_app.profile_json(x) order by user_key),'[]'::jsonb)
    into items from cimento_app.members x where active;
  else
    items := jsonb_build_array(cimento_app.profile_json(member));
  end if;
  result := result || jsonb_build_object('usersConfig', items);
  return jsonb_build_object(
    'revision', workspace.revision, 'state', result,
    'partial', p_known_revision is not null,
    'profile', cimento_app.profile_json(member)
  );
end $$;

create or replace function cimento_app.cimento_save(p_expected_revision bigint,p_changes jsonb) returns bigint
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members; w cimento_app.workspace; change record; target text; allowed boolean;
 collection_length integer; changed_rows jsonb; row_count bigint; first_ordinal bigint; last_ordinal bigint;
begin
 m:=cimento_app.require_member();
 if jsonb_typeof(p_changes) is distinct from 'object' or p_changes ? 'usersConfig' then
  raise exception 'Alterações inválidas. Acessos devem ser alterados pela gestão de usuários.';
 end if;
 select * into strict w from cimento_app.workspace where id for update;
 if w.revision<>p_expected_revision then raise sqlstate '40001' using message='Os dados foram alterados em outra sessão. Recarregue antes de salvar.'; end if;
 for change in select * from jsonb_each(p_changes) loop
  -- Regras de escrita são verificadas no servidor, inclusive para chamadas diretas.
  allowed:=m.administrator or case
   when change.key in ('customers','deletedCustomerKeys') then coalesce((m.permissions->>'clientes')::boolean,false) or coalesce((m.permissions->>'pedidos')::boolean,false)
   when change.key in ('orders','deletedOrders','reusableOrderIds','receivables','stock','stockEntries','movements','deletedProductKeys','deletedManualStockEntryIds','deletedStockMovementKeys','manualStockSequence','notes') then
    coalesce((m.permissions->>'pedidos')::boolean,false) or coalesce((m.permissions->>'estoque')::boolean,false) or coalesce((m.permissions->>'notas')::boolean,false) or coalesce((m.permissions->>'logistica')::boolean,false) or coalesce((m.permissions->>'financeiro')::boolean,false) or coalesce((m.permissions->>'produtos')::boolean,false)
   when change.key in ('freightRates','freightTypes') then coalesce((m.permissions->>'fretes')::boolean,false)
   else coalesce((m.permissions->>'configuracoes')::boolean,false)
  end;
  if not allowed then raise insufficient_privilege using message='Sem permissão para alterar este conjunto de dados.'; end if;
  select table_name into target from cimento_migration.snapshot_domains() where state_key=change.key and state_key<>'usersConfig';
  if target is not null then
   if jsonb_typeof(change.value) = 'array' then
    collection_length := jsonb_array_length(change.value);
    select coalesce(jsonb_agg(jsonb_build_object('ordinal', ordinal - 1, 'payload', payload)), '[]'::jsonb)
    into changed_rows
    from jsonb_array_elements(change.value) with ordinality as input(payload, ordinal);
   elsif jsonb_typeof(change.value) = 'object'
    and jsonb_typeof(change.value->'length') = 'number'
    and (change.value->>'length') ~ '^[0-9]+$'
    and jsonb_typeof(change.value->'items') = 'array' then
    collection_length := (change.value->>'length')::integer;
    changed_rows := change.value->'items';
   else
    raise exception 'Formato de alteração da coleção inválido.';
   end if;

   if exists (
    select 1 from jsonb_array_elements(changed_rows) as entry(value)
    where jsonb_typeof(value) is distinct from 'object'
     or jsonb_typeof(value->'ordinal') is distinct from 'number'
     or (value->>'ordinal') !~ '^[0-9]+$'
     or not (value ? 'payload')
     or (value->>'ordinal')::bigint >= collection_length
   ) or (
    select count(*) <> count(distinct (value->>'ordinal')::bigint)
    from jsonb_array_elements(changed_rows)
   ) then
    raise exception 'Posições da coleção inválidas ou duplicadas.';
   end if;

   execute format('delete from cimento_app.%I where ordinal >= $1', target)
   using collection_length;
   execute format(
    'insert into cimento_app.%I as current_row (ordinal, payload)
     select (value->>''ordinal'')::bigint, value->''payload''
     from jsonb_array_elements($1)
     on conflict (ordinal) do update set payload = excluded.payload
     where current_row.payload is distinct from excluded.payload', target
   ) using changed_rows;

   execute format('select count(*), min(ordinal), max(ordinal) from cimento_app.%I', target)
   into row_count, first_ordinal, last_ordinal;
   if row_count <> collection_length or
    (collection_length > 0 and (first_ordinal <> 0 or last_ordinal <> collection_length - 1)) then
    raise exception 'A alteração deixaria a coleção incompleta.';
   end if;
  else
   update cimento_app.workspace set extra=extra||jsonb_build_object(change.key,change.value) where id;
  end if;
 end loop;
 if p_changes<>'{}'::jsonb then
  update cimento_app.workspace
  set revision=revision+1, updated_at=now(),
      key_revisions=key_revisions || (
        select jsonb_object_agg(key, w.revision + 1) from jsonb_each(p_changes)
      )
  where id returning * into w;
 end if;
 return w.revision;
end $$;
