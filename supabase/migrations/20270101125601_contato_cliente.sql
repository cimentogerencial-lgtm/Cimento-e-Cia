-- O operador autorizado a editar o cliente não recebe permissão de escrita
-- nos pedidos e títulos. Só o gatilho replica o contato do mesmo documento.
create function cimento_core.atualizar_contato_cliente()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_relid <> 'cimento_core.clientes'::regclass or tg_op <> 'UPDATE'
     or not cimento_app.rls_allowed('write','clientes') then
    raise insufficient_privilege;
  end if;
  update cimento_core.pedidos p
     set cliente_nome = new.nome, telefone = new.telefone, endereco_entrega = new.endereco_completo
   where p.cliente_documento = new.documento
     and (p.cliente_id = new.id or p.cliente_id is null)
     and (p.cliente_nome,p.telefone,p.endereco_entrega)
         is distinct from (new.nome,new.telefone,new.endereco_completo);

  if old.nome is distinct from new.nome then
    update cimento_core.recebiveis r set cliente_nome = new.nome
     where r.cliente_nome is distinct from new.nome and (
       r.cliente_id = new.id or (r.cliente_id is null and exists (
         select from cimento_core.pedidos p where p.id = r.pedido_id
           and p.cliente_documento = new.documento and (p.cliente_id = new.id or p.cliente_id is null)
       )));
  end if;
  update cimento_app.workspace
    set key_revisions = key_revisions || jsonb_build_object('orders',revision,'receivables',revision)
    where id;
  return null;
end $$;

revoke all on function cimento_core.atualizar_contato_cliente() from public,anon,authenticated,service_role,cimento_api;
create trigger atualizar_contato_cliente after update on cimento_core.clientes
  for each row when (
    current_user = 'cimento_api' and old.ativo and new.ativo
    and old.documento <> '' and old.documento = new.documento
    and (old.nome,old.telefone,old.endereco_completo)
        is distinct from (new.nome,new.telefone,new.endereco_completo)
  ) execute function cimento_core.atualizar_contato_cliente();
