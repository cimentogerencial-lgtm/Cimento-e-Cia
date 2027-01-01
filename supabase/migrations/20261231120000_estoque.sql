-- A importação histórica continua usando aplicar_estado_relacional. As verificações
-- abaixo se aplicam somente a operações do sistema, dentro do lock de revisão.
create function cimento_core.validar_entrada(item jsonb, antiga jsonb, trava date)
returns void language plpgsql set search_path = '' as $$
declare
  dia date := cimento_core.safe_date(item->>'date');
  quantidade numeric := (item->>'quantity')::numeric;
  tipo text := coalesce(item->>'movementType','');
  unidade text := coalesce(item->>'location',item->>'unit','');
  transferencia boolean := coalesce(item->>'invoice','') like 'TR-%';
  membro cimento_app.members;
  destinos jsonb := coalesce(item->'allocations','[]');
  campos text[] := array['date','quantity','productId','product','movementType',
    'invoice','supplier','distributionStarted','location','unit','allocations'];
begin
  if antiga is not null and not exists (
    select from unnest(campos) campo where antiga->campo is distinct from item->campo
  ) then return; end if;

  if tipo <> '' or nullif(antiga->>'movementType','') is not null
     or transferencia or antiga->>'invoice' like 'TR-%' then
    membro := cimento_app.require_member();
    if not membro.administrator and not membro.permissions @> '{"estoque":true}'
       and not (tipo <> '' and membro.permissions @> '{"configuracoes":true}') then
      raise insufficient_privilege using message = 'Sem acesso para lançar ou transferir estoque.';
    end if;
  end if;

  if dia is null or not isfinite(dia) or not coalesce(abs(quantidade) between 0.0001 and 9999999999.9999,false)
     or coalesce(nullif(btrim(item->>'productId'),''),nullif(btrim(item->>'product'),'')) is null then
    raise exception 'Informe produto, data e quantidade válidos para a entrada.';
  end if;

  -- Uma nota importada sem destino ainda não movimenta o estoque.
  if cimento_core.safe_date(antiga->>'date') <= trava or
     (dia <= trava and (antiga is not null or unidade <> '' or destinos <> '[]' or tipo <> '' or transferencia)) then
    raise exception 'Estoque travado para esta movimentação.';
  end if;

  if tipo not in ('','entrada','saida','ajuste') or unidade not in ('','Divinopolis','Arcos')
     or (tipo = 'entrada' and quantidade < 0) or (tipo = 'saida' and quantidade > 0)
     or (tipo = '' and not transferencia and quantidade < 0)
     or (transferencia and tipo <> '')
     or ((tipo <> '' or transferencia) and (unidade = '' or destinos <> '[]'
         or coalesce((item->>'distributionStarted')::boolean,false)))
     or (tipo in ('entrada','saida') and item ? 'requestedQuantity'
         and (item->>'requestedQuantity')::numeric is distinct from abs(quantidade)) then
    raise exception 'Tipo, sinal, unidade ou quantidade incompatível com a movimentação.';
  end if;

  if jsonb_typeof(destinos) <> 'array' or (destinos <> '[]' and unidade <> '') then
    raise exception 'Revise os destinos da entrada.';
  end if;
  if exists (
    select from jsonb_array_elements(destinos) a
    where coalesce(a->>'type','') not in ('order','stock')
      or not coalesce((a->>'qty')::numeric between 0.0001 and quantidade + 0.009,false)
      or (a->>'type' = 'stock' and coalesce(a->>'location','') not in ('Divinopolis','Arcos'))
      or (a->>'type' = 'order' and coalesce(btrim(a->>'orderId'),'') = '')
      or (nullif(a->>'sourceEntryId','') is not null and a->>'sourceEntryId' <> item->>'id')
  ) or (select sum((a->>'qty')::numeric) from jsonb_array_elements(destinos) a) > quantidade + 0.009 then
    raise exception 'Distribuição incompatível com a quantidade ou destino da entrada.';
  end if;
end $$;

-- A validação anterior recusava qualquer quantidade negativa, inclusive o débito
-- de uma transferência. Reutiliza a projeção anterior, inclusive em lotes unitários.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_core.validar_operacoes(jsonb,text[],jsonb)'::regprocedure);
  inicio integer := strpos(corpo, 'if ''stockEntries''=any(chaves) then');
  fim integer := strpos(corpo, 'if ''receivables''=any(chaves) then');
begin
  if inicio = 0 or fim <= inicio then raise exception 'Contrato de validação de entradas alterado.'; end if;
  execute overlay(corpo placing $sql$
    if 'stockEntries'=any(chaves) then
      if not (anterior ? 'stockEntries') then
        select jsonb_object_agg(e->>'id',e) into itens
          from jsonb_array_elements(cimento_core.projetar_pagina('stockEntries',0,null,
            array(select x->>'id' from jsonb_array_elements(estado->'stockEntries') x),null)) e;
      else
        itens := anterior->'stockEntries';
      end if;
      for item in select value from jsonb_array_elements(estado->'stockEntries') loop
        perform cimento_core.validar_entrada(item,itens->(item->>'id'),trava);
      end loop;
    end if;
  $sql$ from inicio for fim-inicio);
end $migration$;

create function cimento_core.validar_documentos(estado jsonb, chaves text[])
returns void language plpgsql set search_path = '' as $$
begin
  if 'freightRates' = any(chaves) and exists (
    select from jsonb_array_elements(estado->'freightRates') f
    group by f->>'type', cimento_core.normalize_key(split_part(f->>'city','/',1))
    having count(*) > 1 or bool_or(coalesce(f->>'type','') not in ('entrega','retorno','galpao')
      or coalesce(btrim(split_part(f->>'city','/',1)),'') = ''
      or not coalesce((f->>'value')::numeric between 0 and 9999999999.99,false))
  ) then
    raise exception 'Verifique modalidade, cidade e valor do frete. Use uma tarifa por cidade e modalidade.';
  end if;

  if 'notes' = any(chaves) and exists (
    select from jsonb_array_elements(estado->'notes') n
    group by btrim(n->>'number'), cimento_core.normalize_key(n->>'supplier')
    having count(*) > 1 or bool_or(coalesce(btrim(n->>'number'),'') = ''
      or coalesce(btrim(n->>'supplier'),'') = ''
      or (n ? 'recipientDocument' and cimento_core.clean_digits(n->>'recipientDocument') is distinct from '04152053000189'))
  ) then
    raise exception 'Nota duplicada ou com número, fornecedor ou destinatário inválido.';
  end if;
end $$;

-- Não permitir que a remoção de uma entrada ou da sua nota desfaça
-- silenciosamente vínculos por ON DELETE SET NULL / CASCADE.
create function cimento_core.proteger_exclusao_estoque()
returns trigger language plpgsql set search_path = '' as $$
declare
  membro cimento_app.members := cimento_app.require_member();
begin
  if tg_table_name = 'entradas_estoque' then
    if (old.tipo_movimento is not null or old.numero_nota like 'TR-%') and not membro.administrator
       and not membro.permissions @> '{"estoque":true}'
       and not (old.tipo_movimento is not null and membro.permissions @> '{"configuracoes":true}') then
      raise insufficient_privilege using message = 'Sem acesso para estornar a movimentação.';
    end if;
    if old.data_entrada <= (select data_trava_estoque from cimento_core.configuracoes_operacionais where id)
       or exists (select from cimento_core.alocacoes_entrada where entrada_estoque_id = old.id)
       or exists (select from cimento_core.pedido_itens where entrada_origem_id = old.id)
       or exists (select from cimento_core.pedidos where entrada_origem_id = old.id) then
      raise exception 'A entrada está em período travado ou possui distribuição vinculada.';
    end if;
  elsif exists (select from cimento_core.nota_fiscal_pedidos where nota_fiscal_id = old.id)
     or exists (select from cimento_core.entradas_estoque e
       join cimento_core.alocacoes_entrada a on a.entrada_estoque_id = e.id
       where e.nota_fiscal_id = old.id) then
    raise exception 'A nota já possui distribuição ou pedido vinculado.';
  end if;
  return old;
end $$;

create trigger bloquear_exclusao_entrada before delete on cimento_core.entradas_estoque
  for each row when (current_user = 'cimento_api') execute function cimento_core.proteger_exclusao_estoque();
create trigger bloquear_exclusao_nota before delete on cimento_core.notas_fiscais
  for each row when (current_user = 'cimento_api') execute function cimento_core.proteger_exclusao_estoque();

-- Importações antigas podem conter vínculos incompletos. Compare apenas os desvios
-- antes e depois da gravação para não bloquear operações alheias a esses registros.
create function cimento_core.divergencias_estoque()
returns table(problema text, detalhe jsonb) language sql stable set search_path = '' as $$
  with itens as (
    select p.codigo, i.produto_id, sum(i.quantidade) as quantidade
    from cimento_core.pedidos p join cimento_core.pedido_itens i on i.pedido_id = p.id
    where p.carga_direta
    group by p.codigo, i.produto_id
  ), alocacoes as (
    select a.pedido_codigo as codigo, e.produto_id, sum(a.quantidade) as quantidade
    from cimento_core.alocacoes_entrada a join cimento_core.entradas_estoque e on e.id = a.entrada_estoque_id
    where a.tipo = 'order'
    group by a.pedido_codigo, e.produto_id
  )
  select 'Confira produto e quantidade da carga direta e suas alocações.',
    jsonb_build_array(coalesce(i.codigo,a.codigo),coalesce(i.produto_id,a.produto_id),i.quantidade,a.quantidade)
  from itens i full join alocacoes a using (codigo,produto_id)
  where i.quantidade is null or a.quantidade is null or abs(i.quantidade-a.quantidade)>0.009
  union all
  select 'Transferência exige origem e destino distintos, mesmo produto, data e quantidade.',
    jsonb_build_array(numero_nota, count(*), sum(quantidade))
  from cimento_core.entradas_estoque where numero_nota like 'TR-%'
  group by numero_nota
  having count(*) <> 2 or count(distinct unidade_estoque_id) <> 2 or count(distinct produto_id) <> 1
    or count(distinct data_entrada) <> 1 or sum(quantidade) <> 0
  union all
  select 'Entrada sem produto cadastrado ou com produto incompatível.', to_jsonb(e.codigo_legado)
  from cimento_core.entradas_estoque e left join cimento_core.produtos p on p.id = e.produto_id
  where p.id is null or (e.produto_codigo_legado <> '' and e.produto_codigo_legado <> p.codigo_legado)
  union all
  select 'Item de pedido sem produto cadastrado ou com produto incompatível.', jsonb_build_array(i.pedido_id,i.ordem)
  from cimento_core.pedido_itens i left join cimento_core.produtos p on p.id = i.produto_id
  where p.id is null or (i.produto_codigo_legado <> '' and i.produto_codigo_legado <> p.codigo_legado)
  union all
  select 'Pedido vinculado à nota sem distribuição correspondente.', jsonb_build_array(n.nota_fiscal_id,n.pedido_id)
  from cimento_core.nota_fiscal_pedidos n
  where not exists (
    select from cimento_core.entradas_estoque e join cimento_core.alocacoes_entrada a on a.entrada_estoque_id = e.id
    where e.nota_fiscal_id = n.nota_fiscal_id and a.pedido_id = n.pedido_id and a.tipo = 'order'
  )
$$;

alter function cimento_core.aplicar_operacao(text[],jsonb,text[],bigint) rename to persistir_operacao;

create function cimento_core.aplicar_operacao(
  p_unitarios text[], p_raw_state jsonb, p_keys text[], p_revision bigint
) returns void language plpgsql set search_path = '' as $$
declare
  membro cimento_app.members := cimento_app.require_member();
  altera_estoque boolean := p_keys && array['stock','orders','stockEntries','deletedManualStockEntryIds','deletedProductKeys'];
  conferir_vinculos boolean := altera_estoque or 'notes' = any(p_keys);
  negativos jsonb;
  pendencias jsonb;
  erro text;
begin
  if not membro.administrator then
    if p_keys && array['stockEntries','notes','movements','stock','deletedProductKeys',
        'manualStockSequence','deletedManualStockEntryIds','deletedStockMovementKeys']
       and not exists (
         select from jsonb_each(membro.permissions) where value = 'true'::jsonb
           and key in ('estoque','notas','pedidos','logistica','produtos','configuracoes')
       ) then raise insufficient_privilege using message = 'Sem acesso para movimentar estoque.'; end if;

    if p_keys && array['manualStockSequence','deletedManualStockEntryIds']
       and not membro.permissions @> '{"estoque":true}' and not membro.permissions @> '{"configuracoes":true}' then
      raise insufficient_privilege using message = 'Sem acesso a lançamentos manuais de estoque.';
    end if;
  end if;

  perform cimento_core.validar_documentos(p_raw_state,p_keys);
  if conferir_vinculos then
    select coalesce(jsonb_agg(to_jsonb(d)), '[]') into pendencias from cimento_core.divergencias_estoque() d;
  end if;
  if altera_estoque then
    select jsonb_object_agg(produto_id::text || unidade_estoque_id::text, quantidade)
      into negativos from cimento_core.estoque_saldos where quantidade < 0;
  end if;

  -- O saldo é reconstruído a partir das entradas, alocações e entregas. Não usa
  -- o valor de stock.locations enviado pelo cliente como saldo definitivo.
  perform cimento_core.persistir_operacao(p_unitarios,p_raw_state,p_keys,p_revision);

  if altera_estoque and exists (
    select from cimento_core.estoque_saldos
    where quantidade < coalesce((negativos->>(produto_id::text || unidade_estoque_id::text))::numeric,0)
  ) then raise exception 'Saldo de estoque insuficiente para esta movimentação.'; end if;

  if conferir_vinculos then
    select problema into erro from cimento_core.divergencias_estoque() d
    where not (pendencias @> jsonb_build_array(to_jsonb(d))) limit 1;
    if found then raise exception '%', erro; end if;
  end if;
end $$;

revoke all on function cimento_core.proteger_exclusao_estoque(),
  cimento_core.validar_entrada(jsonb,jsonb,date), cimento_core.validar_documentos(jsonb,text[]),
  cimento_core.divergencias_estoque(), cimento_core.aplicar_operacao(text[],jsonb,text[],bigint)
  from public,anon,authenticated,service_role;
grant execute on function cimento_core.validar_entrada(jsonb,jsonb,date),
  cimento_core.validar_documentos(jsonb,text[]), cimento_core.divergencias_estoque(),
  cimento_core.aplicar_operacao(text[],jsonb,text[],bigint) to cimento_api;
