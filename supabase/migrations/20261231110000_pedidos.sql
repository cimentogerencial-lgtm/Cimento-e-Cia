-- Regras da venda aplicadas sob o lock e a revisão de cimento_api_save.
-- A carga histórica continua usando aplicar_estado_relacional diretamente.
create function cimento_core.calcular_pedido(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  item jsonb;
  itens jsonb;
  linhas jsonb[] := '{}';
  quantidade numeric := 0;
  total numeric := 0;
  qtd numeric;
  preco numeric;
  subtotal numeric;
begin
  if coalesce(btrim(p->>'customer'),'') = '' or nullif(p->>'date','')::date is null
     or not isfinite((p->>'date')::date) then
    raise exception 'Informe cliente e data do pedido.';
  end if;
  itens := coalesce(nullif(p->'items','[]'), nullif(p->'directLoadItems','[]'));
  for item in select value from jsonb_array_elements(coalesce(itens,jsonb_build_array(p))) loop
    qtd := (item->>'qty')::numeric;
    preco := (item->>'price')::numeric;
    if coalesce(qtd,0) <= 0 or coalesce(preco,0) <= 0
       or qtd >= 10000000000 or preco >= 10000000000
       or abs(qtd-round(qtd,4)) > 0.00000001 or abs(preco-round(preco,4)) > 0.00000001
       or coalesce(nullif(btrim(item->>'productId'),''),nullif(btrim(item->>'product'),'')) is null then
      raise exception 'Confira produto, quantidade e preço do pedido %.',p->>'id';
    end if;
    qtd := round(qtd,4);
    preco := round(preco,4);
    subtotal := qtd * preco;
    if abs((item->>'value')::numeric - subtotal) > 0.005 then
      raise exception 'Subtotal divergente no pedido %.',p->>'id';
    end if;
    quantidade := quantidade + qtd;
    total := total + subtotal;
    linhas := array_append(linhas, item || jsonb_build_object('qty',qtd,'price',preco,'value',subtotal));
  end loop;
  if quantidade = 0 or abs((p->>'qty')::numeric - quantidade) > 0.00000001
     or abs((p->>'value')::numeric - total) > 0.005 then
    raise exception 'Os totais do pedido % não conferem com os itens.',p->>'id';
  end if;
  if itens is not null then p := p || jsonb_build_object('items',linhas); end if;
  return p || jsonb_build_object('qty',quantidade,'value',round(total,2),'price',round(total/quantidade,4));
end $$;

-- Mesmo critério de buildReceivablesForOrder: dias contados desde a emissão,
-- centavos inteiros e diferença de arredondamento na última parcela.
create function cimento_core.gerar_parcelas(p jsonb) returns jsonb
language sql stable set search_path = '' as $$
  with condicao as (
    select coalesce(array_agg(dias[1]::int order by n),array[0]) as prazos,
           round((p->>'value')::numeric*100)::bigint as centavos
    from regexp_matches(coalesce(nullif(p->>'paymentTerm',''),p->>'payment',''),'[0-9]+','g')
      with ordinality as t(dias,n)
  ), parcelas as (
    select i, cardinality(prazos) as qtd, centavos, prazos[i] as dias
      from condicao cross join lateral generate_subscripts(prazos,1) i
  )
  select jsonb_agg(jsonb_build_object(
    'id', (p->>'id') || '-P' || i, 'origin', p->>'id', 'installment', i || '/' || qtd,
    'customer', p->>'customer', 'salesperson', coalesce(nullif(p->>'salesperson',''),'Nao informado'),
    'payment', coalesce(p->>'payment',''), 'due', (p->>'date')::date + dias,
    'value', (centavos/qtd + case when i=qtd then centavos%qtd else 0 end)/100.0,
    'paidValue', 0, 'status', 'Aberto'
  ) order by i) from parcelas
$$;

-- O operador informa o motivo. O autor, a hora e a cópia do pedido vêm do servidor.
create function cimento_core.historico_exclusao(
  solicitados jsonb, removidos text[], anteriores jsonb, autor text
) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  codigo text;
  pedido jsonb;
  motivo text;
  novos jsonb := '[]';
begin
  foreach codigo in array removidos loop
    pedido := anteriores->codigo;
    select btrim(value->>'reason') into motivo
      from jsonb_array_elements(solicitados) where value->>'orderId'=codigo;
    if coalesce(motivo,'')='' then raise exception 'Informe o motivo da exclusão de %.',codigo; end if;
    novos := novos || jsonb_build_object(
      'id','EXC-'||gen_random_uuid(), 'orderId',codigo, 'orderDate',pedido->>'date',
      'customer',pedido->>'customer', 'value',pedido->'value', 'reason',motivo,
      'deletedAt',cimento_core.iso_origem(statement_timestamp()), 'deletedBy',autor, 'order',pedido
    );
  end loop;
  return novos || cimento_core.projetar_dominio_relacional('deletedOrders');
end $$;

-- Uma gravação só de títulos pode alterar a forma de pagamento e o faturamento.
-- Trocas de origem, novos vencimentos e mudanças no principal exigem reemissão.
create function cimento_core.conferir_vinculos_parcelas(
  titulos jsonb, reemitidos text[], removidos text[], substituir boolean
) returns void language plpgsql stable set search_path = '' as $$
begin
  if exists (
    with recebidos as (
      select x->>'id' as codigo, x->>'origin' as origem, x->>'installment' as parcela, x->>'status' as situacao,
             (x->>'value')::numeric as valor, nullif(x->>'due','')::date as vencimento
      from jsonb_array_elements(titulos) x
    )
    select from recebidos t left join cimento_core.recebiveis r on r.codigo_legado=t.codigo
    where case
      when t.origem=any(removidos) then true
      when r.codigo_legado is not null and r.pedido_codigo is distinct from coalesce(t.origem,'') then true
      when t.origem=any(reemitidos) then false
      else r.codigo_legado is null or (t.parcela,t.valor,t.vencimento,t.situacao)
        is distinct from (r.parcela,r.valor,r.data_vencimento,r.status)
    end
  ) then raise exception 'Altere as parcelas pelo pedido de origem e as baixas pelo financeiro.'; end if;
  if substituir and exists (
    select from cimento_core.recebiveis r
      left join jsonb_array_elements(titulos) t on r.codigo_legado=t->>'id'
      where t is null and not (r.pedido_codigo=any(reemitidos||removidos))
  ) then raise exception 'A exclusão de parcelas exige a alteração do pedido.'; end if;
end $$;

create function cimento_core.preparar_pedidos(
  inout estado jsonb, inout chaves text[], inout unitarios text[],
  anterior jsonb, membro cimento_app.members
) language plpgsql set search_path = '' as $$
declare
  pode_vender boolean := membro.administrator or membro.permissions @> '{"pedidos":true}';
  substituir boolean := 'receivables'=any(chaves) and not 'receivables'=any(unitarios);
  enviados jsonb := case when 'receivables'=any(chaves) then estado->'receivables' else '[]' end;
  removidos text[] := '{}';
  reemitidos text[] := '{}';
  pedidos jsonb[] := '{}';
  geradas jsonb := '[]';
  outros jsonb;
  pedido jsonb;
  antigo jsonb;
  codigo text;
  venda boolean;
  recalcular boolean;
begin
  if 'orders'=any(chaves) and not 'orders'=any(unitarios) then
    select coalesce(array_agg(p.codigo),'{}') into removidos
      from cimento_core.pedidos p
      left join jsonb_array_elements(estado->'orders') x on x->>'id'=p.codigo
      where x is null;
  end if;

  if cardinality(removidos)>0 then
    if not pode_vender then raise insufficient_privilege using message='Sem permissão para excluir pedidos.'; end if;
    if not 'deletedOrders'=any(chaves) then raise exception 'Registre o motivo da exclusão.'; end if;
    estado := jsonb_set(estado,'{deletedOrders}',cimento_core.historico_exclusao(
      estado->'deletedOrders',removidos,anterior->'orders',membro.name));
  elsif 'deletedOrders'=any(chaves) and estado->'deletedOrders' is distinct from
      cimento_core.projetar_dominio_relacional('deletedOrders') then
    raise exception 'O histórico de exclusões é imutável.';
  end if;

  if 'orders'=any(chaves) then
    for pedido in select value from jsonb_array_elements(estado->'orders') loop
      codigo := pedido->>'id';
      if coalesce(btrim(codigo),'')='' or codigo<>btrim(codigo) then
        raise exception 'Código do pedido inválido.';
      end if;
      antigo := anterior->'orders'->codigo;
      if antigo = pedido then
        pedidos := array_append(pedidos,pedido);
        continue;
      end if;
      if antigo is null and exists(select from cimento_core.pedidos_excluidos where codigo_pedido=codigo) then
        raise exception 'O código do pedido % já foi utilizado.',codigo;
      end if;
      if coalesce(pedido->>'status','Aberto') is distinct from coalesce(antigo->>'status','Aberto') then
        raise exception 'A situação financeira é determinada pelos recebimentos.';
      end if;
      if not pode_vender and not membro.permissions @> '{"logistica":true}' and
         (pedido->'deliveryStatus',pedido->'stockPosted',pedido->'deliveryForecast',
          pedido->'deliveryNote',pedido->'driver') is distinct from
         (antigo->'deliveryStatus',antigo->'stockPosted',antigo->'deliveryForecast',
          antigo->'deliveryNote',antigo->'driver') then
        raise insufficient_privilege using message='Sem permissão para atualizar entregas.';
      end if;

      -- Uma entrega ou ajuste do painel não reabre o parcelamento nem altera a autoria.
      recalcular := antigo is null or
        (pedido->'items',pedido->'directLoadItems',pedido->'qty',pedido->'price',pedido->'value')
        is distinct from
        (antigo->'items',antigo->'directLoadItems',antigo->'qty',antigo->'price',antigo->'value');
      venda := recalcular or exists(
        select from unnest(array['date','paymentTerm','customerDoc','customer','address','phone',
          'salesperson','productId','product','stockLocation','directLoad','sourceEntryId',
          'sourceEntryIds','sourceInvoice','sourceFactoryOrder','freightType','pickupOrder','observation']) campo
          where pedido->campo is distinct from antigo->campo
      );
      if venda then
        if not pode_vender then raise insufficient_privilege using message='Sem permissão para emitir ou editar pedidos.'; end if;
        if exists(select from cimento_core.recebiveis where pedido_codigo=codigo
          and (valor_pago>0 or status in ('Parcial','Recebido'))) then
          raise exception 'Estorne os pagamentos antes de alterar o pedido %.',codigo;
        end if;
        if coalesce(btrim(pedido->>'customer'),'')='' or nullif(pedido->>'date','')::date is null then
          raise exception 'Informe cliente e data do pedido.';
        end if;
        if recalcular then pedido := cimento_core.calcular_pedido(pedido); end if;
        reemitidos := array_append(reemitidos,codigo);
        geradas := geradas || cimento_core.gerar_parcelas(pedido);
      elsif pedido->>'payment' is distinct from antigo->>'payment' and not
          (pode_vender or membro.permissions @> '{"financeiro":true}') then
        raise insufficient_privilege using message='Sem permissão para alterar a forma de pagamento.';
      end if;
      pedido := pedido || jsonb_build_object(
        'sellerUser',coalesce(antigo->>'sellerUser',membro.user_key),
        'sellerName',coalesce(antigo->>'sellerName',membro.name),
        'sellerRole',coalesce(antigo->>'sellerRole',membro.role),
        'issuedAt',coalesce(antigo->>'issuedAt',cimento_core.iso_origem(statement_timestamp()))
      );
      pedidos := array_append(pedidos,pedido);
    end loop;
    estado := jsonb_set(estado,'{orders}',to_jsonb(pedidos));
  end if;

  if 'receivables'=any(chaves) then
    perform cimento_core.conferir_vinculos_parcelas(enviados,reemitidos,removidos,substituir);
  end if;
  if cardinality(reemitidos||removidos)=0 then return; end if;

  -- Clientes antigos enviam as previsões locais. Conferir as linhas enviadas
  -- e gravar o plano calculado, mesmo se o navegador não enviou nenhuma.
  if exists(
    select from jsonb_array_elements(enviados) e
      left join jsonb_array_elements(geradas) g on g->>'id'=e->>'id'
    where e->>'origin'=any(reemitidos) and (
      (e->>'origin',e->>'installment',e->>'due',(e->>'value')::numeric)
      is distinct from (g->>'origin',g->>'installment',g->>'due',(g->>'value')::numeric)
      or coalesce((e->>'paidValue')::numeric,0)<>0 or coalesce(e->>'status','Aberto')<>'Aberto'
    )
  ) or exists(
    select from jsonb_array_elements(geradas) g
      join cimento_core.recebiveis r on r.codigo_legado=g->>'id'
    where r.pedido_codigo<>g->>'origin'
  ) then raise exception 'Parcelas incompatíveis com o pedido.'; end if;

  select coalesce(jsonb_agg(x order by n),'[]') into outros
    from jsonb_array_elements(enviados) with ordinality a(x,n)
    where not coalesce(x->>'origin'=any(reemitidos),false);
  select coalesce(jsonb_agg(g || jsonb_build_object(
    'billingStatus',coalesce(r.status_faturamento,'Nao faturado'),
    'cancelledAt',coalesce(cimento_core.iso_origem(r.cancelado_em),''),'cancelledBy',coalesce(r.cancelado_por,'')
  ) order by n),'[]') into geradas
    from jsonb_array_elements(geradas) with ordinality a(g,n)
    left join cimento_core.recebiveis r on r.codigo_legado=g->>'id';

  -- Redução de prazo ou exclusão: só remover títulos dos pedidos afetados.
  delete from cimento_core.recebiveis r where r.pedido_codigo=any(reemitidos||removidos)
    and not exists(select from jsonb_array_elements(geradas) g where g->>'id'=r.codigo_legado);
  estado := jsonb_set(estado,'{receivables}',outros||geradas);
  if not 'receivables'=any(chaves) then
    chaves := array_append(chaves,'receivables');
    unitarios := array_append(unitarios,'receivables');
  end if;
end $$;

revoke all on function cimento_core.calcular_pedido(jsonb), cimento_core.gerar_parcelas(jsonb),
  cimento_core.historico_exclusao(jsonb,text[],jsonb,text),
  cimento_core.conferir_vinculos_parcelas(jsonb,text[],text[],boolean),
  cimento_core.preparar_pedidos(jsonb,text[],text[],jsonb,cimento_app.members)
  from public, anon, authenticated, service_role;
grant execute on function cimento_core.calcular_pedido(jsonb), cimento_core.gerar_parcelas(jsonb),
  cimento_core.historico_exclusao(jsonb,text[],jsonb,text),
  cimento_core.conferir_vinculos_parcelas(jsonb,text[],text[],boolean),
  cimento_core.preparar_pedidos(jsonb,text[],text[],jsonb,cimento_app.members)
  to cimento_api;

-- Conservar a assinatura original para repetição idempotente. A revisão e os
-- validadores posteriores passam a enxergar também os títulos gerados.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  alvo text := 'update cimento_app.workspace';
begin
  if strpos(corpo,alvo)=0 or strpos(corpo,'para_validar:=v_full_state')=0 then
    raise exception 'Contrato da gravação de pedidos alterado.';
  end if;
  execute replace(corpo,alvo,$sql$
    if p_changes ?| array['orders','receivables','deletedOrders'] then
      select * into v_full_state,v_changed_keys,unitarios
        from cimento_core.preparar_pedidos(v_full_state,v_changed_keys,unitarios,v_anterior,v_member);
      if 'receivables'=any(unitarios) then
        p_changes := p_changes || jsonb_build_object('receivables',
          jsonb_build_object('upserts',v_full_state->'receivables'));
      end if;
    end if;
    update cimento_app.workspace$sql$);
end $migration$;
