-- Etapa 3.3: Revisão de autenticação, normalização de perfis e alinhamento RBAC.
-- As migrations anteriores permanecem intactas; o ownership de cimento_api é preservado.

-- Paridade com shared/users.js (isAdministratorRole): remove acentos, espaços e caixa.
create or replace function cimento_app.is_admin_role(p_role text) returns boolean
language sql immutable set search_path = '' as $$
  select btrim(
    regexp_replace(
      lower(normalize(coalesce(p_role, ''), NFD)),
      U&'[\0300-\036f]',
      '',
      'g'
    )
  ) in ('admin', 'administrador', 'gestao', 'gerencia')
$$;

revoke all on function cimento_app.is_admin_role(text)
  from public, anon, authenticated, service_role;
grant execute on function cimento_app.is_admin_role(text) to cimento_api;

-- Mantém apenas os 11 módulos oficiais com valores JSON estritamente booleanos.
create or replace function cimento_app.sanitize_permissions(p_permissions jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  sanitized jsonb;
begin
  if p_permissions is null then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p_permissions) is distinct from 'object' then
    raise exception 'Mapa de permissões inválido.';
  end if;
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  into sanitized
  from jsonb_each(p_permissions)
  where key in (
    'dashboard',
    'estoque',
    'clientes',
    'produtos',
    'pedidos',
    'logistica',
    'fretes',
    'financeiro',
    'relatorios',
    'notas',
    'configuracoes'
  )
    and jsonb_typeof(value) = 'boolean';
  return sanitized;
end $$;

revoke all on function cimento_app.sanitize_permissions(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function cimento_app.sanitize_permissions(jsonb) to cimento_api;

-- Corrige a divergência registrada na 3.2: a tela Financeiro atualiza saldo de contas
-- financeiras ao registrar/cancelar baixas, enquanto Configurações gerencia o cadastro.
-- stockLockDate permanece exclusivo de configuracoes (controle existe apenas em Configurações).
create or replace function cimento_app.rls_allowed(p_action text, p_group text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when p_action = 'admin' then m.administrator
      when p_action = 'read' then m.administrator or exists (
        select 1 from jsonb_each(m.permissions) where value = 'true'::jsonb
      )
      when p_action = 'write' then m.administrator or case p_group
        when 'clientes' then coalesce((m.permissions->>'clientes')::boolean, false)
          or coalesce((m.permissions->>'pedidos')::boolean, false)
        when 'operacional' then
          coalesce((m.permissions->>'pedidos')::boolean, false)
          or coalesce((m.permissions->>'estoque')::boolean, false)
          or coalesce((m.permissions->>'notas')::boolean, false)
          or coalesce((m.permissions->>'logistica')::boolean, false)
          or coalesce((m.permissions->>'financeiro')::boolean, false)
          or coalesce((m.permissions->>'produtos')::boolean, false)
        when 'fretes' then coalesce((m.permissions->>'fretes')::boolean, false)
        when 'financeiro_contas' then
          coalesce((m.permissions->>'financeiro')::boolean, false)
          or coalesce((m.permissions->>'configuracoes')::boolean, false)
        when 'configuracoes' then coalesce((m.permissions->>'configuracoes')::boolean, false)
        else false
      end
      else false
    end
    from cimento_app.members m
    where m.auth_id = (select auth.uid()) and m.active
      and (m.administrator or exists (
        select 1 from jsonb_each(m.permissions) where value = 'true'::jsonb
      ))
  ), false)
$$;

revoke all on function cimento_app.rls_allowed(text, text)
  from public, anon, service_role;
grant execute on function cimento_app.rls_allowed(text, text)
  to authenticated, cimento_api;

-- Atualiza somente as políticas de escrita de contas_financeiras para o novo grupo.
do $$
declare
  target_schema text;
  write_rule text := '(select cimento_app.rls_allowed(''write'', ''financeiro_contas''))';
begin
  foreach target_schema in array array['cimento_app', 'cimento_core'] loop
    execute format('drop policy if exists rls_insert on %I.contas_financeiras', target_schema);
    execute format('drop policy if exists rls_update on %I.contas_financeiras', target_schema);
    execute format('drop policy if exists rls_delete on %I.contas_financeiras', target_schema);
    execute format(
      'create policy rls_insert on %I.contas_financeiras for insert to cimento_api with check (%s)',
      target_schema,
      write_rule
    );
    execute format(
      'create policy rls_update on %I.contas_financeiras for update to cimento_api using (%s) with check (%s)',
      target_schema,
      write_rule,
      write_rule
    );
    execute format(
      'create policy rls_delete on %I.contas_financeiras for delete to cimento_api using (%s)',
      target_schema,
      write_rule
    );
  end loop;
end $$;

-- Alinha cimento_save ao grupo financeiro_contas preservando revisão obrigatória e locks.
create or replace function cimento_app.cimento_save(
  p_expected_revision bigint,
  p_changes jsonb
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  m cimento_app.members;
  w cimento_app.workspace;
  change record;
  target text;
  allowed boolean;
  collection_length integer;
  changed_rows jsonb;
  row_count bigint;
  first_ordinal bigint;
  last_ordinal bigint;
begin
  m := cimento_app.require_member();
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes ? 'usersConfig' then
    raise exception 'Alterações inválidas. Acessos devem ser alterados pela gestão de usuários.';
  end if;
  select * into strict w from cimento_app.workspace where id for update;
  if w.revision is distinct from p_expected_revision then
    raise sqlstate '40001'
      using message = 'Os dados foram alterados em outra sessão. Recarregue antes de salvar.';
  end if;
  for change in select * from jsonb_each(p_changes) loop
    -- Regras de escrita são verificadas no servidor, inclusive para chamadas diretas.
    allowed := m.administrator or case
      when change.key in ('customers', 'deletedCustomerKeys') then
        coalesce((m.permissions->>'clientes')::boolean, false)
        or coalesce((m.permissions->>'pedidos')::boolean, false)
      when change.key in (
        'orders', 'deletedOrders', 'reusableOrderIds', 'receivables', 'stock',
        'stockEntries', 'movements', 'deletedProductKeys',
        'deletedManualStockEntryIds', 'deletedStockMovementKeys',
        'manualStockSequence', 'notes'
      ) then
        coalesce((m.permissions->>'pedidos')::boolean, false)
        or coalesce((m.permissions->>'estoque')::boolean, false)
        or coalesce((m.permissions->>'notas')::boolean, false)
        or coalesce((m.permissions->>'logistica')::boolean, false)
        or coalesce((m.permissions->>'financeiro')::boolean, false)
        or coalesce((m.permissions->>'produtos')::boolean, false)
      when change.key = 'financialAccounts' then
        coalesce((m.permissions->>'financeiro')::boolean, false)
        or coalesce((m.permissions->>'configuracoes')::boolean, false)
      when change.key in ('freightRates', 'freightTypes') then
        coalesce((m.permissions->>'fretes')::boolean, false)
      else
        coalesce((m.permissions->>'configuracoes')::boolean, false)
    end;
    if not allowed then
      raise insufficient_privilege
        using message = 'Sem permissão para alterar este conjunto de dados.';
    end if;
    select table_name into target
    from cimento_migration.snapshot_domains()
    where state_key = change.key and state_key <> 'usersConfig';
    if target is not null then
      if jsonb_typeof(change.value) = 'array' then
        collection_length := jsonb_array_length(change.value);
        select coalesce(
          jsonb_agg(jsonb_build_object('ordinal', ordinal - 1, 'payload', payload)),
          '[]'::jsonb
        )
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
         where current_row.payload is distinct from excluded.payload',
        target
      ) using changed_rows;

      execute format('select count(*), min(ordinal), max(ordinal) from cimento_app.%I', target)
      into row_count, first_ordinal, last_ordinal;
      if row_count <> collection_length or
        (collection_length > 0 and (first_ordinal <> 0 or last_ordinal <> collection_length - 1)) then
        raise exception 'A alteração deixaria a coleção incompleta.';
      end if;
    else
      update cimento_app.workspace
      set extra = extra || jsonb_build_object(change.key, change.value)
      where id;
    end if;
  end loop;
  if p_changes <> '{}'::jsonb then
    update cimento_app.workspace
    set revision = revision + 1, updated_at = now()
    where id returning * into w;
  end if;
  return w.revision;
end $$;

-- Endurece cimento_save_profiles: normalização de acentos em role, sanitização de
-- permissões, suporte seguro a active e proteção contra remoção do último admin ativo.
create or replace function cimento_app.cimento_save_profiles(
  p_profiles jsonb,
  p_expected_revision bigint default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  member cimento_app.members;
  target cimento_app.members;
  workspace cimento_app.workspace;
  item jsonb;
  next_role text;
  admin_flag boolean;
  next_permissions jsonb;
  next_active boolean;
  remaining_admins bigint;
begin
  member := cimento_app.require_member();
  if not member.administrator then
    raise insufficient_privilege;
  end if;
  if jsonb_typeof(p_profiles) is distinct from 'array' then
    raise exception 'Lista de acessos inválida.';
  end if;
  select * into strict workspace from cimento_app.workspace where id for update;
  if workspace.revision is distinct from p_expected_revision then
    raise sqlstate '40001'
      using message = 'Os dados foram alterados em outra sessão. Recarregue antes de salvar acessos.';
  end if;
  for item in select value from jsonb_array_elements(p_profiles) loop
    if jsonb_typeof(item) is distinct from 'object' then
      raise exception 'Item de acesso inválido.';
    end if;
    select * into target
    from cimento_app.members
    where user_key = item->>'user'
    for update;
    if not found then
      raise exception 'Usuário inexistente.';
    end if;

    next_role := coalesce(nullif(btrim(item->>'role'), ''), 'Usuario');
    admin_flag := cimento_app.is_admin_role(next_role);
    next_permissions := cimento_app.sanitize_permissions(
      coalesce(item->'permissions', '{}'::jsonb)
    );

    if item ? 'active' then
      if jsonb_typeof(item->'active') is distinct from 'boolean' then
        raise exception 'Estado de ativação inválido.';
      end if;
      next_active := (item->>'active')::boolean;
    else
      next_active := target.active;
    end if;

    if target.auth_id = member.auth_id and not admin_flag then
      raise exception 'Mantenha seu acesso administrador.';
    end if;
    if target.auth_id = member.auth_id and not next_active then
      raise exception 'Mantenha seu acesso ativo.';
    end if;

    if target.administrator and target.active and (not admin_flag or not next_active) then
      select count(*) into remaining_admins
      from cimento_app.members
      where active and administrator and auth_id <> target.auth_id;
      if remaining_admins < 1 then
        raise exception 'Mantenha pelo menos um administrador ativo.';
      end if;
    end if;

    update cimento_app.members
    set name = coalesce(nullif(btrim(item->>'name'), ''), name),
        role = next_role,
        permissions = next_permissions,
        administrator = admin_flag,
        active = next_active
    where auth_id = target.auth_id;
  end loop;
  update cimento_app.workspace
  set revision = revision + 1, updated_at = now()
  where id returning * into workspace;
  return workspace.revision;
end $$;

-- Alinha o registro administrativo com normalização de acentos e sanitização de permissões.
create or replace function public.cimento_register_member(
  p_auth_id uuid,
  p_email text,
  p_name text,
  p_role text,
  p_permissions jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  clean_email text := lower(btrim(coalesce(p_email, '')));
  clean_name text := btrim(coalesce(p_name, ''));
  clean_role text := coalesce(nullif(btrim(p_role), ''), 'Usuario');
  sanitized_permissions jsonb := cimento_app.sanitize_permissions(
    coalesce(p_permissions, '{}'::jsonb)
  );
begin
  if p_auth_id is null or clean_email = '' or clean_name = '' then
    raise exception 'Dados obrigatórios ausentes para registrar membro.';
  end if;
  insert into cimento_app.members(
    auth_id, user_key, email, name, role, permissions, administrator
  )
  values (
    p_auth_id,
    p_auth_id::text,
    clean_email,
    clean_name,
    clean_role,
    sanitized_permissions,
    cimento_app.is_admin_role(clean_role)
  );
  update cimento_app.workspace
  set revision = revision + 1, updated_at = now()
  where id;
end $$;

-- Reafirma o ownership isolado (cimento_api) e privilégios explícitos.
grant create on schema cimento_app to cimento_api;
alter function cimento_app.cimento_save(bigint, jsonb) owner to cimento_api;
alter function cimento_app.cimento_save_profiles(jsonb, bigint) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;

revoke all on function cimento_app.cimento_save(bigint, jsonb),
  cimento_app.cimento_save_profiles(jsonb, bigint) from public, anon;
grant execute on function cimento_app.cimento_save(bigint, jsonb),
  cimento_app.cimento_save_profiles(jsonb, bigint) to authenticated;

revoke all on function public.cimento_register_member(uuid, text, text, text, jsonb)
  from public, anon, authenticated, cimento_api;
grant execute on function public.cimento_register_member(uuid, text, text, text, jsonb)
  to service_role;
