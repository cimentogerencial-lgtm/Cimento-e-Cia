-- Recortar as linhas ANTES dos joins e da construção do JSON de cada registro.
-- A projeção de uma página e a de compatibilidade compartilham o mesmo contrato.
create index clientes_pagina on cimento_core.clientes(ordem_legado,created_at,id) where ativo;
create index pedidos_pagina on cimento_core.pedidos(ordem_legado,data_pedido desc,codigo desc);
create index recebiveis_pagina on cimento_core.recebiveis(ordem_legado,created_at,id);
create index entradas_pagina on cimento_core.entradas_estoque(ordem_legado,created_at,id);
create index notas_pagina on cimento_core.notas_fiscais(ordem_legado,created_at,id);
create index movimentos_pagina on cimento_core.movimentacoes_estoque(ordem_legado,created_at,id);
create index entradas_painel on cimento_core.entradas_estoque((atributos_extras->>'panelDate'),data_entrada);
create index pedidos_painel on cimento_core.pedidos((coalesce(data_painel,previsao_entrega,data_pedido)));

do $$
declare
  f text:=pg_get_functiondef('cimento_core.projetar_dominio_relacional(text)'::regprocedure);
  alvo text;
  campo text;
  r record;
begin
  f:=replace(f,'projetar_dominio_relacional(p_key text)',
    'projetar_pagina(p_key text, inicio integer, tamanho integer, codigos text[], busca text)');
  for r in select * from (values
    ('pedidos','p','codigo','true','ordem_legado,data_pedido desc,codigo desc','codigo,cliente_nome,cliente_documento'),
    ('clientes','c','chave_legado','ativo','ordem_legado,created_at,id','documento,nome,nome_fantasia,cidade_nome,telefone'),
    ('entradas_estoque','ee','codigo_legado','true','ordem_legado,created_at,id','codigo_legado,numero_nota,produto_nome'),
    ('recebiveis','r','codigo_legado','true','ordem_legado,created_at,id','codigo_legado,pedido_codigo,cliente_nome'),
    ('notas_fiscais','nf','numero','true','ordem_legado,created_at,id','numero'),
    ('movimentacoes_estoque','me','id::text','true','ordem_legado,created_at,id','produto_nome')
  ) as t(tabela,apelido,codigo,filtro,ordem,pesquisa) loop
    alvo:=format(E'\n      from cimento_core.%s %s',r.tabela,r.apelido);
    if strpos(f,alvo)=0 then raise exception 'Projeção ausente em %',r.tabela; end if;
    f:=replace(f,alvo,format($sql$
      from (select * from cimento_core.%s where %s
        and (codigos is null or %s=any(codigos))
        and (busca is null or strpos(lower(concat_ws(' ',%s)),lower(busca))>0)
        order by %s limit tamanho offset inicio) %s$sql$,
        r.tabela,r.filtro,r.codigo,r.pesquisa,r.ordem,r.apelido));
    campo:=r.apelido||'.created_at asc';
    if r.apelido<>'p' then f:=replace(f,campo, campo||', '||r.apelido||'.id'); end if;
  end loop;
  execute f;
end $$;
revoke all on function cimento_core.projetar_pagina(text,integer,integer,text[],text) from public,anon,authenticated;
grant execute on function cimento_core.projetar_pagina(text,integer,integer,text[],text) to cimento_api;

create function cimento_core.painel_resumo(dia date) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  entradas text[];
  pedidos text[];
  vencido numeric;
  aberto numeric;
  pendentes jsonb;
begin
  select sum(greatest(valor-valor_pago,0)),
         sum(greatest(valor-valor_pago,0)) filter(where data_vencimento<hoje)
    into aberto,vencido from cimento_core.recebiveis;
  select array_agg(e.codigo_legado) into entradas from cimento_core.entradas_estoque e
    where (e.atributos_extras->>'panelDate'=dia::text or
          (coalesce(e.atributos_extras->>'panelDate','')='' and e.data_entrada=dia))
      and e.numero_nota not in ('','CADASTRO') and e.numero_nota !~ '^(AJ|MAN|TR)-';
  select array_agg(codigo) into pedidos from (
    select codigo from cimento_core.pedidos
      where coalesce(data_painel,previsao_entrega,data_pedido)=dia and motorista_nome<>'' and not carga_direta
    union select a.pedido_codigo from cimento_core.alocacoes_entrada a
      join cimento_core.entradas_estoque e on e.id=a.entrada_estoque_id where e.codigo_legado=any(entradas)
    union select unnest(array[pedido_gerado_codigo,pedido_vinculado_codigo])
      from cimento_core.entradas_estoque where codigo_legado=any(entradas)
  ) x where codigo<>'';
  if dia=hoje then
    select jsonb_agg(distinct d order by d) into pendentes from (
      select min(coalesce(nullif(e.atributos_extras->>'panelDate','')::date,e.data_entrada)) d
      from cimento_core.entradas_estoque e
      left join lateral (select sum(a.quantidade) quantidade from cimento_core.alocacoes_entrada a
        where a.entrada_estoque_id=e.id) a on true
      where e.numero_nota not in ('','CADASTRO') and e.numero_nota !~ '^(AJ|MAN|TR)-'
      group by e.numero_nota,lower(e.fornecedor),e.pedido_fabrica,lower(e.motorista_nome)
      having bool_or(e.distribuicao_iniciada and e.quantidade-coalesce(a.quantidade,0)>0.009)
        or not bool_or(a.quantidade is not null or coalesce(e.pedido_gerado_codigo,'')<>''
           or coalesce(e.pedido_vinculado_codigo,'')<>'' or e.unidade_estoque_id is not null)
    ) t where d<hoje;
  end if;
  return jsonb_build_object('open',coalesce(aberto,0),'overdue',coalesce(vencido,0),
    'pendingDates',coalesce(pendentes,'[]'),'day',dia,
    'orders',cimento_core.projetar_pagina('orders',0,null,coalesce(pedidos,'{}'),null),
    'stockEntries',cimento_core.projetar_pagina('stockEntries',0,null,coalesce(entradas,'{}'),null));
end $$;
revoke all on function cimento_core.painel_resumo(date) from public,anon,authenticated;
grant execute on function cimento_core.painel_resumo(date) to cimento_api;

-- Agrega todos os títulos filtrados. Apenas uma página e os pedidos relacionados
-- atravessam a rede. As parcelas irmãs acompanham a página para uma baixa correta.
create index recebiveis_vencimento_pagina on cimento_core.recebiveis(data_vencimento asc nulls first,codigo_legado);
create index recebiveis_pedido_codigo on cimento_core.recebiveis(pedido_codigo) where pedido_codigo<>'';
create function cimento_core.financeiro_pagina(f jsonb, inicio integer, tamanho integer)
returns jsonb language sql stable set search_path='' as $$
  with filtrados as materialized (
    select codigo_legado,pedido_codigo,data_vencimento,valor,valor_pago
    from cimento_core.recebiveis r
    where (coalesce(f->>'cliente','')='' or strpos(cimento_core.normalize_key(cliente_nome),cimento_core.normalize_key(f->>'cliente'))>0)
      and (coalesce(f->>'pedido','')='' or strpos(lower(pedido_codigo),lower(f->>'pedido'))>0)
      and (coalesce(f->>'vendedor','')='' or strpos(cimento_core.normalize_key(vendedor_nome),cimento_core.normalize_key(f->>'vendedor'))>0)
      and (coalesce(f->>'pagamento','')='' or strpos(cimento_core.normalize_key(forma_pagamento_nome),cimento_core.normalize_key(f->>'pagamento'))>0)
      and (coalesce(f->>'status','')='' or status=f->>'status')
      and (coalesce(f->>'vencimento','')='' or data_vencimento=nullif(f->>'vencimento','')::date)
      and (coalesce((f->>'valor')::numeric,0)=0 or valor=(f->>'valor')::numeric)
  ), pagina as (
    select * from filtrados order by data_vencimento asc nulls first,codigo_legado limit tamanho offset inicio
  ), referencias as (
    select coalesce(array_agg(codigo_legado order by data_vencimento asc nulls first,codigo_legado),'{}') ids,
      coalesce(array_agg(distinct pedido_codigo) filter(where pedido_codigo<>''),'{}') pedidos from pagina
  )
  select jsonb_build_object('orders',cimento_core.projetar_pagina('orders',0,null,pedidos,null),
    'receivables',cimento_core.projetar_pagina('receivables',0,null,
      array(select codigo_legado from cimento_core.recebiveis where codigo_legado=any(ids) or pedido_codigo=any(pedidos)),null),
    'ids',to_jsonb(ids),'offset',inicio,'summary',(select jsonb_build_object(
      'count',count(*),'value',coalesce(sum(valor),0),'paid',coalesce(sum(valor_pago),0),
      'overdue',coalesce(sum(valor-valor_pago) filter(where data_vencimento<(now() at time zone 'America/Sao_Paulo')::date),0)
    ) from filtrados)) from referencias
$$;
revoke all on function cimento_core.financeiro_pagina(jsonb,integer,integer) from public,anon,authenticated;
grant execute on function cimento_core.financeiro_pagina(jsonb,integer,integer) to cimento_api;

create function cimento_app.ler_modulo(p_chaves text[],p_inicio integer,p_tamanho integer,p_dia date,p_busca text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  membro cimento_app.members := cimento_app.require_member();
  w cimento_app.workspace;
  k text;
  dados jsonb:='{}';
  valor jsonb;
  painel jsonb;
  financeiro jsonb;
  mais text[]:='{}';
begin
  if p_inicio is null or p_inicio<0 or p_tamanho is null or p_tamanho not between 1 and 500
    or length(p_busca)>1024 or p_chaves is null or cardinality(p_chaves)>30 then
    raise sqlstate '22023' using message='Página inválida.'; end if;
  select * into strict w from cimento_app.workspace where id for share;
  if membro.administrator and cardinality(p_chaves)=0 then
    select jsonb_agg(cimento_app.profile_json(m) order by user_key) into valor from cimento_app.members m where active;
  else valor:=jsonb_build_array(cimento_app.profile_json(membro)); end if;
  dados:=jsonb_build_object('usersConfig',valor);
  foreach k in array p_chaves loop
    if k='financePage' then
      financeiro:=cimento_core.financeiro_pagina(coalesce(p_busca::jsonb,'{}'),p_inicio,p_tamanho);
      dados:=dados||jsonb_build_object('orders',financeiro->'orders','receivables',financeiro->'receivables');
      financeiro:=financeiro-array['orders','receivables'];
    elsif k='dashboard' then
      painel:=cimento_core.painel_resumo(coalesce(p_dia,(now() at time zone 'America/Sao_Paulo')::date));
      dados:=dados||jsonb_build_object('orders',painel->'orders','stockEntries',painel->'stockEntries',
        'dashboardLockOverrides',cimento_core.projetar_dominio_relacional('dashboardLockOverrides'));
      painel:=painel-array['orders','stockEntries'];
    elsif k in ('customers','orders','stockEntries','notes','receivables','movements') then
      valor:=cimento_core.projetar_pagina(k,p_inicio,p_tamanho+1,null,nullif(btrim(p_busca),''));
      if jsonb_array_length(valor)>p_tamanho then
        mais:=array_append(mais,k); valor:=valor-p_tamanho;
      end if;
      dados:=dados||jsonb_build_object(k,valor);
    elsif k in ('stock','financialAccounts','freightRates','drivers','salespeople','sellerCities',
      'paymentMethods','paymentTerms','paymentRules','deletedOrders','deletedProductKeys',
      'deletedManualStockEntryIds','deletedStockMovementKeys','deletedCustomerKeys','deletedSellerCityKeys',
      'deletedPaymentRuleKeys','stockLockDate','manualStockSequence','dashboardLockOverrides','freightTypes','reusableOrderIds') then
      dados:=dados||jsonb_build_object(k,cimento_core.projetar_dominio_relacional(k));
    else raise sqlstate '22023' using message='Domínio inválido.'; end if;
  end loop;
  return jsonb_build_object('state',dados,'profile',cimento_app.profile_json(membro),'revision',w.revision,
    'versions',w.key_revisions,'more',mais,'dashboard',painel,'finance',financeiro);
end $$;
grant create on schema cimento_app to cimento_api;
alter function cimento_app.ler_modulo(text[],integer,integer,date,text) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;
create function public.cimento_ler_modulo(p_chaves text[],p_inicio integer default 0,
  p_tamanho integer default 50,p_dia date default null,p_busca text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select cimento_app.ler_modulo(p_chaves,p_inicio,p_tamanho,p_dia,p_busca)
$$;
revoke all on function public.cimento_ler_modulo(text[],integer,integer,date,text),
  cimento_app.ler_modulo(text[],integer,integer,date,text) from public,anon;
grant execute on function public.cimento_ler_modulo(text[],integer,integer,date,text),
  cimento_app.ler_modulo(text[],integer,integer,date,text) to authenticated;
