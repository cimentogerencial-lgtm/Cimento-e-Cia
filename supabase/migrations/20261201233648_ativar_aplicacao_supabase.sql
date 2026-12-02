create schema cimento_app;
revoke all on schema cimento_app from public, anon, authenticated;
create table cimento_app.workspace (
  id boolean primary key default true check(id),
  revision bigint not null default 1,
  extra jsonb not null default '{}'::jsonb,
  source_batch bigint references cimento_migration.lotes(id),
  updated_at timestamptz not null default now()
);
create table cimento_app.members (
  auth_id uuid primary key references auth.users(id),
  user_key text not null unique,
  email text not null unique,
  name text not null,
  role text not null default 'Usuario',
  permissions jsonb not null default '{}'::jsonb,
  administrator boolean not null default false,
  active boolean not null default true
);
alter table cimento_app.workspace enable row level security;
alter table cimento_app.members enable row level security;
do $$
declare d record;
begin
 for d in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
  execute format('create table cimento_app.%I (ordinal bigint primary key check(ordinal>=0), payload jsonb not null)',d.table_name);
  execute format('alter table cimento_app.%I enable row level security',d.table_name);
 end loop;
end $$;
-- A base operacional nasce de um lote verificado. O backup bruto continua preservado.
do $$
declare b cimento_migration.lotes%rowtype; d record;
begin
 select * into b from cimento_migration.lotes order by imported_at desc,id desc limit 1;
 if not found or (cimento_migration.verify_firestore_snapshot(b.id)->>'verified')::boolean is not true then
  raise exception 'Importe e verifique um snapshot antes de preparar a aplicação.';
 end if;
 insert into cimento_app.workspace(id,extra,source_batch)
 values(true,b.remaining_state - 'usersConfig',b.id);
 for d in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
  execute format('insert into cimento_app.%I(ordinal,payload) select ordinal,payload from cimento_migration.%I where batch_id=$1',d.table_name,d.table_name) using b.id;
 end loop;
end $$;

create function cimento_app.require_member() returns cimento_app.members
language plpgsql security invoker set search_path='' as $$
declare m cimento_app.members;
begin
 select * into m from cimento_app.members where auth_id=(select auth.uid()) and active;
 if not found then raise insufficient_privilege using message='Acesso não autorizado ao Cimento & Cia.'; end if;
 return m;
end $$;

create function cimento_app.profile_json(m cimento_app.members) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('user',m.user_key,'authId',m.auth_id,'email',m.email,'name',m.name,
 'role',m.role,'permissions',m.permissions,'administrator',m.administrator);
$$;

create function public.cimento_load(p_known_revision bigint default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members; w cimento_app.workspace; d record; result jsonb; items jsonb;
begin
 m:=cimento_app.require_member();
 select * into strict w from cimento_app.workspace where id;
 if p_known_revision=w.revision then return jsonb_build_object('revision',w.revision,'unchanged',true); end if;
 result:=w.extra;
 for d in select * from cimento_migration.snapshot_domains() where state_key <> 'usersConfig' loop
  execute format('select coalesce(jsonb_agg(payload order by ordinal),''[]''::jsonb) from cimento_app.%I',d.table_name) into items;
  result:=result||jsonb_build_object(d.state_key,items);
 end loop;
 if m.administrator then
  select coalesce(jsonb_agg(cimento_app.profile_json(x) order by user_key),'[]'::jsonb) into items from cimento_app.members x where active;
 else items:=jsonb_build_array(cimento_app.profile_json(m)); end if;
 result:=result||jsonb_build_object('usersConfig',items);
 return jsonb_build_object('revision',w.revision,'state',result,'profile',cimento_app.profile_json(m));
end $$;

create function public.cimento_save(p_expected_revision bigint,p_changes jsonb) returns bigint
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members; w cimento_app.workspace; change record; target text; allowed boolean;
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
   if jsonb_typeof(change.value)<>'array' then raise exception 'A coleção deve ser uma lista.'; end if;
   execute format('delete from cimento_app.%I',target);
   execute format('insert into cimento_app.%I(ordinal,payload) select ordinal-1,payload from jsonb_array_elements($1) with ordinality as x(payload,ordinal)',target) using change.value;
  else
   update cimento_app.workspace set extra=extra||jsonb_build_object(change.key,change.value) where id;
  end if;
 end loop;
 if p_changes<>'{}'::jsonb then
  update cimento_app.workspace set revision=revision+1,updated_at=now() where id returning * into w;
 end if;
 return w.revision;
end $$;

create function public.cimento_save_profiles(p_profiles jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members; item jsonb; target cimento_app.members; admin_flag boolean;
begin
 m:=cimento_app.require_member();
 if not m.administrator then raise insufficient_privilege; end if;
 if jsonb_typeof(p_profiles)<>'array' then raise exception 'Lista de acessos inválida.'; end if;
 perform 1 from cimento_app.workspace where id for update;
 for item in select value from jsonb_array_elements(p_profiles) loop
  select * into target from cimento_app.members where user_key=item->>'user' for update;
  if not found then raise exception 'Usuário inexistente.'; end if;
  admin_flag:=lower(coalesce(item->>'role','Usuario')) in ('admin','administrador','gestao','gerencia');
  if target.auth_id=m.auth_id and not admin_flag then raise exception 'Mantenha seu acesso administrador.'; end if;
  update cimento_app.members set name=coalesce(nullif(btrim(item->>'name'),''),name),
   role=coalesce(item->>'role','Usuario'),permissions=coalesce(item->'permissions','{}'::jsonb),administrator=admin_flag where auth_id=target.auth_id;
 end loop;
 update cimento_app.workspace set revision=revision+1,updated_at=now() where id;
end $$;

-- Registro chamado somente pela função de servidor depois de validar o administrador.
create function public.cimento_register_member(p_auth_id uuid,p_email text,p_name text,p_role text,p_permissions jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
 insert into cimento_app.members(auth_id,user_key,email,name,role,permissions,administrator)
 values(p_auth_id,p_auth_id::text,lower(p_email),p_name,p_role,p_permissions,lower(p_role) in ('admin','administrador','gestao','gerencia'));
 update cimento_app.workspace set revision=revision+1,updated_at=now() where id;
end $$;
create function public.cimento_is_administrator() returns boolean
language plpgsql security definer set search_path='' as $$
declare m cimento_app.members;
begin m:=cimento_app.require_member(); return m.administrator; end $$;

revoke all on all tables in schema cimento_app from public,anon,authenticated;
revoke all on all functions in schema cimento_app from public,anon,authenticated;
revoke all on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb),public.cimento_save_profiles(jsonb),public.cimento_is_administrator() from public,anon;
grant execute on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb),public.cimento_save_profiles(jsonb),public.cimento_is_administrator() to authenticated;
revoke all on function public.cimento_register_member(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.cimento_register_member(uuid,text,text,text,jsonb) to service_role;
