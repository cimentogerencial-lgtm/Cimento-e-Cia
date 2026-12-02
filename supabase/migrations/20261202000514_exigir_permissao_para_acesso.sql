create or replace function cimento_app.require_member() returns cimento_app.members
language plpgsql security invoker set search_path='' as $$
declare member cimento_app.members;
begin
  select * into member from cimento_app.members
  where auth_id=(select auth.uid()) and active;
  if not found then
    raise insufficient_privilege using message='Acesso não autorizado ao Cimento & Cia.';
  end if;
  if not member.administrator and not exists (
    select 1 from jsonb_each(member.permissions) where value='true'::jsonb
  ) then
    raise insufficient_privilege using message='Aguarde a liberação das permissões pelo administrador.';
  end if;
  return member;
end $$;
