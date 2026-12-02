-- As funções privilegiadas ficam no esquema privado. A API pública só encaminha chamadas.
alter function public.cimento_load(bigint) set schema cimento_app;
alter function public.cimento_save(bigint,jsonb) set schema cimento_app;
alter function public.cimento_save_profiles(jsonb) set schema cimento_app;
alter function public.cimento_is_administrator() set schema cimento_app;
create function public.cimento_load(p_known_revision bigint default null) returns jsonb
language sql security invoker set search_path='' as $$
 select cimento_app.cimento_load(p_known_revision)
$$;
create function public.cimento_save(p_expected_revision bigint,p_changes jsonb) returns bigint
language sql security invoker set search_path='' as $$
 select cimento_app.cimento_save(p_expected_revision,p_changes)
$$;
create function public.cimento_save_profiles(p_profiles jsonb) returns void
language sql security invoker set search_path='' as $$
 select cimento_app.cimento_save_profiles(p_profiles)
$$;
create function public.cimento_is_administrator() returns boolean
language sql security invoker set search_path='' as $$
 select cimento_app.cimento_is_administrator()
$$;
grant usage on schema cimento_app to authenticated;
revoke all on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb),public.cimento_save_profiles(jsonb),public.cimento_is_administrator() from public,anon;
grant execute on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb),public.cimento_save_profiles(jsonb),public.cimento_is_administrator() to authenticated;
