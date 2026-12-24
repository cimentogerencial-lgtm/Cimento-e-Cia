create or replace function cimento_app.profile_json(m cimento_app.members) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('user',m.user_key,'authId',m.auth_id,'email',m.email,'name',m.name,
 'role',m.role,'permissions',m.permissions,'administrator',m.administrator);
$$;

create or replace function cimento_app.cimento_is_administrator() returns boolean
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members;
begin m:=cimento_app.require_member(); return m.administrator; end $$;
create or replace function public.cimento_is_administrator() returns boolean
language sql security invoker set search_path='' as $$
 select cimento_app.cimento_is_administrator()
$$;

revoke all on function cimento_app.cimento_is_administrator(), public.cimento_is_administrator(), cimento_app.profile_json(cimento_app.members) from public,anon,authenticated;
grant usage on schema cimento_app to authenticated;
grant execute on function cimento_app.cimento_is_administrator(),public.cimento_is_administrator() to authenticated;
-- Etapa 3.2: RLS real nas RPCs sem abrir gravações diretas que pulem revisão/locks.
-- O papel interno não é credencial de login nem membro de anon/authenticated.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cimento_api') then
    create role cimento_api nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  elsif exists (
    select 1 from pg_roles where rolname = 'cimento_api'
      and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)
  ) then
    raise exception 'O papel cimento_api existente não atende ao contrato de segurança.';
  end if;
  if exists (
    select 1 from pg_auth_members a
    where a.member = 'cimento_api'::regrole
       or (a.roleid = 'cimento_api'::regrole and a.member <> 'postgres'::regrole)
  ) or exists (
    select 1 from pg_class c where c.relowner = 'cimento_api'::regrole
      and c.relkind in ('r','p','v','m','f','S')
  ) then
    raise exception 'O papel cimento_api possui vínculos ou objetos incompatíveis com o isolamento RLS.';
  end if;
end $$;

-- postgres é o administrador de implantação, não um papel da aplicação.
grant cimento_api to postgres;
grant usage on schema cimento_app to cimento_api;


-- No hosted, postgres usa Auth mas não pode redistribuir grants dos seus owners.
-- Este proxy expõe somente a identidade atual e dispensa USAGE de auth no executor.
create or replace function cimento_app.rls_uid() returns uuid
language sql stable security definer set search_path = '' as $$
  select auth.uid()
$$;
revoke all on function cimento_app.rls_uid() from public, anon, service_role;
grant execute on function cimento_app.rls_uid() to authenticated, cimento_api;

create or replace function cimento_app.require_member() returns cimento_app.members
language plpgsql security invoker set search_path = '' as $$
declare member cimento_app.members;
begin
  select * into member from cimento_app.members
  where auth_id = (select cimento_app.rls_uid()) and active;
  if not found then
    raise insufficient_privilege using message = 'Acesso não autorizado ao Cimento & Cia.';
  end if;
  if not member.administrator and not exists (
    select 1 from jsonb_each(member.permissions) where value = 'true'::jsonb
  ) then
    raise insufficient_privilege using message = 'Aguarde a liberação das permissões pelo administrador.';
  end if;
  return member;
end $$;

-- Lookup booleano privado: nunca aceita identidade fornecida pelo cliente.
-- Mantém o owner técnico para consultar members sem recursão nas próprias policies.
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
revoke all on function cimento_app.rls_allowed(text,text) from public, anon, service_role;
grant execute on function cimento_app.rls_allowed(text,text) to authenticated, cimento_api;

do $$
declare
  tbl record;
  write_group text;
  read_rule text;
  write_rule text;
begin
  for tbl in select schemaname, tablename from pg_tables
    where schemaname in ('cimento_app', 'cimento_core')
  loop
    execute format('alter table %I.%I enable row level security', tbl.schemaname, tbl.tablename);
    -- Não existe grant direto a clientes; policies também protegem grants acidentais futuros.
    execute format('revoke all on table %I.%I from public, anon, authenticated', tbl.schemaname, tbl.tablename);
    write_group := case
      when tbl.schemaname = 'cimento_core' then case
        when tbl.tablename in ('clientes','cliente_ultimos_precos') then 'clientes'
        when tbl.tablename in ('produtos','marcas','estoque_saldos','pedidos','pedido_itens','entradas_estoque','alocacoes_entrada','nota_fiscal_pedidos','movimentacoes_estoque','notas_fiscais','recebiveis','pedidos_excluidos','chaves_excluidas') then 'operacional'
        when tbl.tablename = 'tabelas_frete' then 'fretes'
        when tbl.tablename in ('configuracoes_operacionais','unidades_estoque','cidades','vendedores','vendedor_cidades','motoristas','formas_pagamento','prazos_pagamento','regras_pagamento','contas_financeiras') then 'configuracoes'
        when tbl.tablename in ('regioes_preco','vendedor_regioes','concorrentes','visitas_comerciais','pesquisas_preco') then 'admin'
        else 'closed' end
      else 'closed' end;

    read_rule := '(select cimento_app.rls_allowed(''read'', ''''))';
    write_rule := format('(select cimento_app.rls_allowed(''write'', %L))', write_group);
    if write_group = 'closed' then
      read_rule := 'false'; write_rule := 'false';
    elsif write_group = 'admin' then
      read_rule := '(select cimento_app.rls_allowed(''admin'', ''''))';
      write_rule := read_rule;
    end if;

    if tbl.schemaname = 'cimento_app' and tbl.tablename = 'members' then
      -- A RPC lista apenas ativos; o admin interno pode localizar um alvo inativo explícito.
      execute 'create policy rls_select on cimento_app.members for select to authenticated using (
        active and (select cimento_app.rls_allowed(''read'', ''''))
        and (auth_id = (select cimento_app.rls_uid()) or (select cimento_app.rls_allowed(''admin'', ''''))))';
      execute 'create policy rls_select_api on cimento_app.members for select to cimento_api using (
        (auth_id = (select cimento_app.rls_uid()) and active)
        or (select cimento_app.rls_allowed(''admin'', '''')))';
      write_rule := '(select cimento_app.rls_allowed(''admin'', ''''))';
    else
      if tbl.schemaname = 'cimento_app' and tbl.tablename = 'workspace' then
        read_rule := '(select cimento_app.rls_allowed(''read'', ''''))';
        -- Revisão global: regras por chave de extra continuam na RPC, sob lock.
        write_rule := read_rule;
      elsif tbl.schemaname = 'cimento_core' and tbl.tablename = 'chaves_excluidas' then
        write_rule := 'cimento_app.rls_allowed(''write'', case
          when categoria = ''customer'' then ''clientes''
          when categoria in (''seller_city'', ''payment_rule'') then ''configuracoes''
          else ''operacional'' end)';
      end if;
      execute format('create policy rls_select on %I.%I for select to authenticated, cimento_api using (%s)',
        tbl.schemaname, tbl.tablename, read_rule);
    end if;

    execute format('create policy rls_update on %I.%I for update to cimento_api using (%s) with check (%s)',
      tbl.schemaname, tbl.tablename, write_rule, write_rule);
    if tbl.schemaname = 'cimento_app' and tbl.tablename in ('members','workspace') then
      execute format('create policy rls_insert on %I.%I for insert to cimento_api with check (false)', tbl.schemaname, tbl.tablename);
      execute format('create policy rls_delete on %I.%I for delete to cimento_api using (false)', tbl.schemaname, tbl.tablename);
      execute format('grant select, update on %I.%I to cimento_api', tbl.schemaname, tbl.tablename);
    else
      execute format('create policy rls_insert on %I.%I for insert to cimento_api with check (%s)', tbl.schemaname, tbl.tablename, write_rule);
      execute format('create policy rls_delete on %I.%I for delete to cimento_api using (%s)', tbl.schemaname, tbl.tablename, write_rule);
      if tbl.schemaname = 'cimento_app' and write_group <> 'closed' then
        execute format('grant select, insert, update, delete on %I.%I to cimento_api', tbl.schemaname, tbl.tablename);
      end if;
    end if;
  end loop;
end $$;

-- O owner de tabela segue técnico. O executor das RPCs não é owner nem BYPASSRLS.
-- CREATE é necessário somente durante a transferência de ownership das funções.
grant create on schema cimento_app to cimento_api;
alter function cimento_app.cimento_is_administrator() owner to cimento_api;
revoke create on schema cimento_app from cimento_api;

-- Administração técnica, importadores, registro service_role e core não são expostos.
revoke all on schema cimento_core from public, anon, authenticated;
revoke all on all sequences in schema cimento_app, cimento_core from public, anon, authenticated, cimento_api;
revoke all on all functions in schema cimento_core from public, anon, authenticated;
revoke all on all functions in schema cimento_core from cimento_api;
-- EXECUTE de PUBLIC nasce do default global; REVOKE só por schema não o remove.
-- Funções futuras dos criadores técnicos precisam de GRANT explícito na implantação.
alter default privileges revoke execute on functions from public;
alter default privileges for role cimento_api revoke execute on functions from public;
alter default privileges in schema cimento_app, cimento_core
  revoke all on tables from public, anon, authenticated, cimento_api;
alter default privileges in schema cimento_app, cimento_core
  revoke all on sequences from public, anon, authenticated, cimento_api;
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
  foreach target_schema in array array['cimento_core'] loop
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
alter function cimento_app.cimento_save_profiles(jsonb, bigint) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;

revoke all on function cimento_app.cimento_save_profiles(jsonb, bigint) from public, anon;
grant execute on function cimento_app.cimento_save_profiles(jsonb, bigint) to authenticated;

revoke all on function public.cimento_register_member(uuid, text, text, text, jsonb)
  from public, anon, authenticated, cimento_api;
grant execute on function public.cimento_register_member(uuid, text, text, text, jsonb)
  to service_role;

create or replace function public.cimento_save_profiles(
  p_profiles jsonb, p_expected_revision bigint default null
) returns bigint language sql security invoker set search_path = '' as $$
  select cimento_app.cimento_save_profiles(p_profiles, p_expected_revision)
$$;

revoke all on function public.cimento_save_profiles(jsonb,bigint),
  cimento_app.cimento_save_profiles(jsonb,bigint) from public, anon;
grant execute on function public.cimento_save_profiles(jsonb,bigint),
  cimento_app.cimento_save_profiles(jsonb,bigint) to authenticated;
