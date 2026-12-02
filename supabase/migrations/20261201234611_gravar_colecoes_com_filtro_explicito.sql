create or replace function cimento_app.cimento_save(p_expected_revision bigint,p_changes jsonb) returns bigint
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
   execute format('delete from cimento_app.%I where ordinal >= 0',target);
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
