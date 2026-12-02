-- NULL não pode desativar o controle de revisão das coleções.
do $$
declare definition text;
begin
  definition := pg_get_functiondef('cimento_app.cimento_save(bigint,jsonb)'::regprocedure);
  if strpos(definition, 'w.revision<>p_expected_revision') = 0 then
    raise exception 'Verificação de revisão não encontrada na função de gravação.';
  end if;
  execute replace(definition, 'w.revision<>p_expected_revision',
    'w.revision is distinct from p_expected_revision');
end $$;

-- Clientes anteriores, sem revisão, recebem erro antes de modificar acessos.
drop function public.cimento_save_profiles(jsonb);
drop function cimento_app.cimento_save_profiles(jsonb);

create function cimento_app.cimento_save_profiles(
  p_profiles jsonb, p_expected_revision bigint default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  member cimento_app.members;
  target cimento_app.members;
  workspace cimento_app.workspace;
  item jsonb;
  admin_flag boolean;
begin
  member := cimento_app.require_member();
  if not member.administrator then raise insufficient_privilege; end if;
  if jsonb_typeof(p_profiles) is distinct from 'array' then
    raise exception 'Lista de acessos inválida.';
  end if;
  select * into strict workspace from cimento_app.workspace where id for update;
  if workspace.revision is distinct from p_expected_revision then
    raise sqlstate '40001' using message = 'Os dados foram alterados em outra sessão. Recarregue antes de salvar acessos.';
  end if;
  for item in select value from jsonb_array_elements(p_profiles) loop
    select * into target from cimento_app.members where user_key = item->>'user' for update;
    if not found then raise exception 'Usuário inexistente.'; end if;
    admin_flag := lower(coalesce(item->>'role', 'Usuario')) in ('admin','administrador','gestao','gerencia');
    if target.auth_id = member.auth_id and not admin_flag then
      raise exception 'Mantenha seu acesso administrador.';
    end if;
    update cimento_app.members
    set name = coalesce(nullif(btrim(item->>'name'), ''), name),
        role = coalesce(item->>'role', 'Usuario'),
        permissions = coalesce(item->'permissions', '{}'::jsonb),
        administrator = admin_flag
    where auth_id = target.auth_id;
  end loop;
  update cimento_app.workspace
  set revision = revision + 1, updated_at = now()
  where id returning * into workspace;
  return workspace.revision;
end $$;

create function public.cimento_save_profiles(
  p_profiles jsonb, p_expected_revision bigint default null
) returns bigint language sql security invoker set search_path = '' as $$
  select cimento_app.cimento_save_profiles(p_profiles, p_expected_revision)
$$;

revoke all on function public.cimento_save_profiles(jsonb,bigint),
  cimento_app.cimento_save_profiles(jsonb,bigint) from public, anon;
grant execute on function public.cimento_save_profiles(jsonb,bigint),
  cimento_app.cimento_save_profiles(jsonb,bigint) to authenticated;
