-- A RLS pode ocultar visitas e pesquisas do operador que atualiza o cadastro.
-- Na limpeza de inativos, preserve os vínculos sem expor os registros comerciais.
create function cimento_core.preservar_vinculos_comerciais()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'clientes' then
    if exists (select from cimento_core.visitas_comerciais where cliente_id = old.id)
      or exists (select from cimento_core.pesquisas_preco where cliente_id = old.id)
    then return null; end if;
  elsif tg_table_name = 'produtos' then
    if exists (select from cimento_core.pesquisas_preco where produto_id = old.id)
    then return null; end if;
  elsif tg_table_name = 'vendedores' then
    if exists (select from cimento_core.visitas_comerciais where vendedor_id = old.id)
      or exists (select from cimento_core.pesquisas_preco where vendedor_id = old.id)
      or exists (select from cimento_core.vendedor_regioes where vendedor_id = old.id)
    then return null; end if;
  end if;
  return old;
end
$$;

revoke all on function cimento_core.preservar_vinculos_comerciais()
  from public, anon, authenticated, cimento_api;

create trigger preservar_vinculos_comerciais before delete on cimento_core.clientes
  for each row when (current_user = 'cimento_api' and not old.ativo)
  execute function cimento_core.preservar_vinculos_comerciais();

create trigger preservar_vinculos_comerciais before delete on cimento_core.produtos
  for each row when (current_user = 'cimento_api' and not old.ativo)
  execute function cimento_core.preservar_vinculos_comerciais();

create trigger preservar_vinculos_comerciais before delete on cimento_core.vendedores
  for each row when (current_user = 'cimento_api' and not old.em_catalogo)
  execute function cimento_core.preservar_vinculos_comerciais();
