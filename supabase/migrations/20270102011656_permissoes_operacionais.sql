-- O grupo RLS operacional cobre tabelas compartilhadas. Validar a intenção
-- original antes de o banco gerar parcelas e outros efeitos da venda.
create function cimento_core.autorizar_operacao(m cimento_app.members, alteracoes jsonb)
returns void language plpgsql set search_path='' as $$
declare
  perm jsonb := m.permissions;
  chave text;
  permitido boolean;
begin
  if m.administrator then return; end if;
  for chave in select jsonb_object_keys(alteracoes) loop
    permitido := case
      when chave in ('deletedOrders','reusableOrderIds') then perm @> '{"pedidos":true}' and alteracoes ? 'orders'
      when chave='orders' then perm @> '{"pedidos":true}' or perm @> '{"logistica":true}' or perm @> '{"financeiro":true}'
      when chave='receivables' then perm @> '{"financeiro":true}' or (perm @> '{"pedidos":true}' and alteracoes ? 'orders')
      when chave='notes' then perm @> '{"notas":true}' or
        (alteracoes ? 'stockEntries' and (perm @> '{"estoque":true}' or perm @> '{"pedidos":true}'))
      when chave='stockEntries' then perm @> '{"estoque":true}' or perm @> '{"notas":true}'
        or perm @> '{"produtos":true}' or (perm @> '{"pedidos":true}' and alteracoes ? 'orders')
      when chave='deletedProductKeys' then perm @> '{"produtos":true}' or
        (alteracoes ? 'stock' and alteracoes ? 'stockEntries' and
          (perm @> '{"estoque":true}' or perm @> '{"notas":true}'))
      when chave in ('stock','movements') then
        perm @> '{"estoque":true}' or perm @> '{"produtos":true}'
        or (perm @> '{"notas":true}' and alteracoes ? 'stockEntries')
        or (alteracoes ? 'orders' and (perm @> '{"pedidos":true}' or perm @> '{"logistica":true}'))
      when chave in ('manualStockSequence','deletedManualStockEntryIds','deletedStockMovementKeys')
        then perm @> '{"estoque":true}'
      when chave in ('stockLockDate','dashboardLockOverrides') then perm @> '{"configuracoes":true}'
      else true -- Demais chaves continuam sob a ACL original de cimento_api_save.
    end;
    if permitido is not true then
      raise insufficient_privilege using message='Sem acesso a esta operação.';
    end if;
  end loop;
end $$;

-- Só comparar condições novas ou alteradas. Contatos e entregas não podem
-- invalidar condições comerciais históricas que saíram do catálogo.
create function cimento_core.validar_condicoes(estado jsonb, chaves text[])
returns void language plpgsql set search_path='' as $$
declare
  formas jsonb;
  prazos jsonb;
  cond record;
begin
  if not (chaves && array['customers','orders','paymentRules','paymentMethods','paymentTerms']) then return; end if;
  formas := case when 'paymentMethods'=any(chaves) then estado->'paymentMethods'
    else cimento_core.projetar_dominio_relacional('paymentMethods') end;
  prazos := case when 'paymentTerms'=any(chaves) then estado->'paymentTerms'
    else cimento_core.projetar_dominio_relacional('paymentTerms') end;
  if 'paymentMethods'=any(chaves) and formas='[]' then
    raise sqlstate '22023' using message='Mantenha uma forma de pagamento.';
  end if;
  for cond in
    select x->>'payment' forma, x->>'paymentTerm' prazo, false regra
      from jsonb_array_elements(estado->'customers') x
      left join cimento_core.clientes c on c.chave_legado='doc:'||cimento_core.clean_digits(x->>'document')
      where 'customers'=any(chaves) and (c.id is null or
        (coalesce(c.forma_pagamento_nome,''),coalesce(c.prazo_pagamento,'')) is distinct from
        (coalesce(x->>'payment',''),coalesce(x->>'paymentTerm','')))
    union all
    select x->>'payment',x->>'paymentTerm',false
      from jsonb_array_elements(estado->'orders') x
      left join cimento_core.pedidos p on p.codigo=x->>'id'
      where 'orders'=any(chaves) and (p.id is null or
        (coalesce(p.forma_pagamento_nome,''),coalesce(p.prazo_pagamento,'')) is distinct from
        (coalesce(x->>'payment',''),coalesce(x->>'paymentTerm','')))
    union all
    select x->>'payment',x->>'term',true from jsonb_array_elements(estado->'paymentRules') x
      where 'paymentRules'=any(chaves)
  loop
    if (cond.regra and nullif(btrim(cond.prazo),'') is null)
      or (coalesce(cond.prazo,'')<>'' and nullif(btrim(cond.forma),'') is null)
      or (coalesce(cond.forma,'')<>'' and (cond.regra or formas<>'[]') and not formas ? cond.forma)
      or (coalesce(cond.prazo,'')<>'' and (cond.regra or prazos<>'[]') and not prazos ? cond.prazo) then
      raise sqlstate '22023' using message='Confira a forma e o prazo no catálogo de pagamentos.';
    end if;
  end loop;
  if 'paymentRules'=any(chaves) and exists (
    select from jsonb_array_elements(estado->'paymentRules') x
    group by x->>'type',cimento_core.normalize_key(coalesce(nullif(x->>'document',''),x->>'reference'))
    having count(*)>1 or bool_or(coalesce(x->>'type','') not in ('customer','seller','city')
      or coalesce(btrim(x->>'reference'),'')='')
  ) then raise sqlstate '22023' using message='Regra duplicada ou sem referência.'; end if;
end $$;

revoke all on function cimento_core.autorizar_operacao(cimento_app.members,jsonb),
  cimento_core.validar_condicoes(jsonb,text[]) from public, anon, authenticated, service_role;
grant execute on function cimento_core.autorizar_operacao(cimento_app.members,jsonb),
  cimento_core.validar_condicoes(jsonb,text[]) to cimento_api;

do $migration$
declare
  f text;
  alvo text;
begin
  f:=pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  alvo:='v_member := cimento_app.require_member();';
  if strpos(f,alvo)=0 then raise exception 'Contrato de autorização alterado.'; end if;
  execute replace(f,alvo,alvo||' perform cimento_core.autorizar_operacao(v_member,p_changes);');

  f:=pg_get_functiondef('cimento_core.aplicar_operacao(text[],jsonb,text[],bigint)'::regprocedure);
  alvo:='perform cimento_core.validar_documentos(p_raw_state,p_keys);';
  if strpos(f,alvo)=0 then raise exception 'Contrato de validação alterado.'; end if;
  execute replace(f,alvo,'perform cimento_core.validar_condicoes(p_raw_state,p_keys); '||alvo);

  f:=pg_get_functiondef('cimento_core.validar_entrada(jsonb,jsonb,date)'::regprocedure);
  alvo:='if tipo <> '''' or nullif(antiga->>''movementType'','''') is not null';
  if strpos(f,alvo)=0 then raise exception 'Contrato de entrada alterado.'; end if;
  execute replace(f,alvo,$sql$
    membro := cimento_app.require_member();
    if not membro.administrator and not membro.permissions @> '{"estoque":true}'
       and membro.permissions @> '{"produtos":true}' and item->>'invoice'='CADASTRO'
       and tipo='ajuste' and antiga is null and item->>'id' like 'CAD-%'
       and nullif(item->>'productId','') is not null then
      null; -- ajuste identificado do cadastro, sujeito à mesma trava e validação de saldo
    elsif not membro.administrator and not membro.permissions @> '{"estoque":true}'
       and not membro.permissions @> '{"notas":true}' and not membro.permissions @> '{"pedidos":true}' then
      raise insufficient_privilege using message='Sem permissão para modificar esta entrada.';
    elsif tipo <> '' or nullif(antiga->>'movementType','') is not null$sql$);

  -- Nome só identifica o produto em linhas históricas sem código.
  f:=pg_get_functiondef('cimento_core.recalcular_saldos_estoque_relacional()'::regprocedure);
  alvo:='m.product_id = ap.code or (ap.name_key';
  if strpos(f,alvo)=0 then raise exception 'Contrato de saldo alterado.'; end if;
  execute replace(f,alvo,'m.product_id = ap.code or (m.product_id is null and ap.name_key');

  f:=pg_get_functiondef('cimento_core.legacy_stock_balances(jsonb)'::regprocedure);
  alvo:='m.product_id=p.code or (p.name';
  if strpos(f,alvo)=0 then raise exception 'Contrato da conferência alterado.'; end if;
  execute replace(f,alvo,$sql$m.product_id=p.code or (nullif(m.product_id,'') is null and p.name$sql$);
end $migration$;

-- As telas de operação também enviam a posição do estoque. Elas não
-- ganham, por isso, autorização para renomear ou desativar um produto.
create function cimento_core.proteger_produto() returns trigger
language plpgsql set search_path='' as $$
declare
  membro cimento_app.members := cimento_app.require_member();
  cadastra boolean := membro.administrator or membro.permissions @> '{"produtos":true}';
begin
  if tg_op='INSERT' then
    if not cadastra and not membro.permissions @> '{"estoque":true}'
       and not membro.permissions @> '{"notas":true}' then
      raise insufficient_privilege using message='Sem permissão para criar produto.';
    end if;
  else
    if not cadastra and (old.nome,old.fabrica,old.lote,old.estoque_minimo,old.ativo) is distinct from
        (new.nome,new.fabrica,new.lote,new.estoque_minimo,new.ativo) then
      raise insufficient_privilege using message='Sem permissão para editar o cadastro de produtos.';
    end if;
    if old.ativo and not new.ativo and (
      exists(select from cimento_core.entradas_estoque where produto_id=old.id) or
      exists(select from cimento_core.pedido_itens where produto_id=old.id)
    ) then
      raise sqlstate '22023' using message='O produto está vinculado a uma entrada ou a um pedido.';
    end if;
  end if;
  if new.ativo and (nullif(btrim(new.nome),'') is null or new.estoque_minimo < 0) then
    raise sqlstate '22023' using message='Confira o nome e o estoque mínimo do produto.';
  end if;
  return null;
end $$;
revoke all on function cimento_core.proteger_produto() from public,anon,authenticated,service_role;
create trigger proteger_produto after insert or update on cimento_core.produtos
for each row when (current_user='cimento_api') execute function cimento_core.proteger_produto();
