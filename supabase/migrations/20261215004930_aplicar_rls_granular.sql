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
grant usage on schema cimento_app, cimento_migration to cimento_api;
grant execute on function cimento_migration.snapshot_domains() to cimento_api;
grant execute on function cimento_app.require_member(),
  cimento_app.profile_json(cimento_app.members) to cimento_api;

-- No hosted, postgres usa Auth mas não pode redistribuir grants dos seus owners.
-- Este proxy expõe somente a identidade atual e dispensa USAGE de auth no executor.
create function cimento_app.rls_uid() returns uuid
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
create function cimento_app.rls_allowed(p_action text, p_group text) returns boolean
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
    where schemaname in ('cimento_app', 'cimento_core', 'cimento_migration')
  loop
    execute format('alter table %I.%I enable row level security', tbl.schemaname, tbl.tablename);
    -- Não existe grant direto a clientes; policies também protegem grants acidentais futuros.
    execute format('revoke all on table %I.%I from public, anon, authenticated', tbl.schemaname, tbl.tablename);
    write_group := case
      when tbl.schemaname = 'cimento_app' then case
        when tbl.tablename = 'clientes' then 'clientes'
        when tbl.tablename in ('produtos','pedidos','entradas_estoque','movimentacoes','notas_fiscais','recebiveis') then 'operacional'
        when tbl.tablename = 'fretes' then 'fretes'
        when tbl.tablename in ('contas_financeiras','vendedores','motoristas','cidades_vendedores','formas_pagamento','prazos_pagamento','regras_pagamento') then 'configuracoes'
        else 'closed' end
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
alter function cimento_app.cimento_load(bigint) owner to cimento_api;
alter function cimento_app.cimento_save(bigint,jsonb) owner to cimento_api;
alter function cimento_app.cimento_save_profiles(jsonb,bigint) owner to cimento_api;
alter function cimento_app.cimento_is_administrator() owner to cimento_api;
revoke create on schema cimento_app from cimento_api;

-- Administração técnica, importadores, registro service_role e core não são expostos.
revoke all on schema cimento_core, cimento_migration from public, anon, authenticated;
revoke all on all sequences in schema cimento_app, cimento_core, cimento_migration from public, anon, authenticated, cimento_api;
revoke all on all functions in schema cimento_core, cimento_migration from public, anon, authenticated;
revoke all on all functions in schema cimento_core from cimento_api;
-- EXECUTE de PUBLIC nasce do default global; REVOKE só por schema não o remove.
-- Funções futuras dos criadores técnicos precisam de GRANT explícito na implantação.
alter default privileges revoke execute on functions from public;
alter default privileges for role cimento_api revoke execute on functions from public;
alter default privileges in schema cimento_app, cimento_core, cimento_migration
  revoke all on tables from public, anon, authenticated, cimento_api;
alter default privileges in schema cimento_app, cimento_core, cimento_migration
  revoke all on sequences from public, anon, authenticated, cimento_api;
