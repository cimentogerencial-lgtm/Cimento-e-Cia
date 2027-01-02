-- O escopo de logística recebe somente a projeção de entrega. Outras
-- permissões do mesmo usuário continuam habilitando suas próprias consultas.
do $migration$
declare
  f text:=pg_get_functiondef('cimento_app.pode_consultar(cimento_app.members,text)'::regprocedure);
  alvo text:=$sql$('logistica', 'drivers orders stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements')$sql$;
begin
  if strpos(f,alvo)=0 then raise exception 'Contrato de leitura alterado.'; end if;
  execute replace(f,alvo,$sql$('logistica', 'drivers')$sql$);

  -- A permissão de logística não autoriza mais enviar listas de pedidos,
  -- produtos ou movimentações pelo gravador genérico.
  f:=pg_get_functiondef('cimento_core.autorizar_operacao(cimento_app.members,jsonb)'::regprocedure);
  alvo:='perm jsonb := m.permissions;';
  if strpos(f,alvo)=0 then raise exception 'Contrato de autorização alterado.'; end if;
  execute replace(f,alvo,$sql$perm jsonb := m.permissions - 'logistica';$sql$);

  -- Com dois perfis, a rota financeira também não pode trocar a etapa.
  f:=pg_get_functiondef('cimento_core.preparar_pedidos(jsonb,text[],text[],jsonb,cimento_app.members)'::regprocedure);
  alvo:=$sql$if not pode_vender and not membro.permissions @> '{"logistica":true}' and$sql$;
  if strpos(f,alvo)=0 then raise exception 'Contrato de entrega alterado.'; end if;
  execute replace(f,alvo,'if not pode_vender and');
end $migration$;

create function cimento_app.listar_entregas(p_inicio date,p_fim date,p_status text,p_offset integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  m cimento_app.members:=cimento_app.require_member();
  dados jsonb;
  linhas jsonb;
  quantidade bigint;
  inicio date:=coalesce(p_inicio,(statement_timestamp() at time zone 'America/Sao_Paulo')::date);
  fim date:=coalesce(p_fim,inicio);
begin
  if not m.administrator and not coalesce(m.permissions @> '{"logistica":true}',false) then
    raise insufficient_privilege using message='Sem acesso à logística.';
  end if;
  if not isfinite(inicio) or not isfinite(fim) or inicio>fim or (p_inicio is null)<>(p_fim is null)
    or p_offset is null or p_offset<0 or p_offset%50<>0
    or p_status is null or p_status not in ('','Entregue','Nao entregue') then
    raise sqlstate '22023' using message='Confira período, status e página.';
  end if;
  -- A leitura de drivers também mantém a revisão sob FOR SHARE até o fim da transação.
  dados:=cimento_app.ler_modulo(array['drivers'],0,50,null,null);
  with filtrados as materialized (
    select p.id,p.codigo,p.data_pedido
    from cimento_core.pedidos p
    where p.data_pedido between inicio and fim
      and (p_status='' or (p_status='Entregue')=(p.status_entrega='Entregue'))
  ), pagina as (
    select * from filtrados order by data_pedido desc,codigo desc limit 50 offset p_offset
  )
  select (select count(*) from filtrados),coalesce(jsonb_agg(jsonb_build_object(
    'id',p.codigo,'date',p.data_pedido,'customer',p.cliente_nome,'address',p.endereco_entrega,
    'driver',p.motorista_nome,'deliveryForecast',coalesce(to_char(p.previsao_entrega,'YYYY-MM-DD'),''),
    'deliveryStatus',p.status_entrega,'directLoad',p.carga_direta,'qty',p.quantidade_total,
    'product',p.produto_resumo,'items',coalesce((
      select jsonb_agg(jsonb_build_object('product',i.produto_nome,'qty',i.quantidade) order by i.ordem)
      from cimento_core.pedido_itens i where i.pedido_id=p.id
    ),'[]')
  ) order by p.data_pedido desc,p.codigo desc),'[]')
  into quantidade,linhas from pagina join cimento_core.pedidos p using(id);
  return jsonb_set(dados,'{state,orders}',linhas) || jsonb_build_object('logisticsPage',
    jsonb_build_object('offset',p_offset,'total',quantidade,'more',p_offset::bigint+50<quantidade,
      'inicio',inicio,'fim',fim,'status',p_status));
end $$;

-- A baixa e o estorno usam os itens e as unidades persistidos. O saldo é
-- derivado do razão na mesma transação, sem repetir a escrita do histórico.
create function cimento_core.registrar_entrega(p cimento_core.pedidos, baixar boolean)
returns void language plpgsql set search_path='' as $$
declare
  dia date:=coalesce(p.previsao_entrega,p.data_pedido);
begin
  if p.carga_direta or p.entrada_origem_id is not null or p.nota_origem<>'' then
    raise sqlstate 'CE001' using message='Carga direta não movimenta estoque de entrega.';
  end if;
  if p.estoque_baixado=baixar or (p.status_entrega='Entregue')<>p.estoque_baixado then
    raise sqlstate '40001' using message='Confira a situação da entrega.';
  end if;
  if dia <= (select data_trava_estoque from cimento_core.configuracoes_operacionais where id) then
    raise sqlstate 'CE002' using message='Estoque travado.';
  end if;
  if not exists(select from cimento_core.pedido_itens where pedido_id=p.id)
    or exists (
      select from cimento_core.pedido_itens i
      left join cimento_core.produtos pr on pr.id=i.produto_id and pr.ativo
      left join cimento_core.unidades_estoque u on u.id=coalesce(i.unidade_estoque_id,p.unidade_estoque_id)
      where i.pedido_id=p.id and (pr.id is null or i.quantidade<=0 or u.id is null or u.codigo not in ('Arcos','Divinopolis'))
    ) then raise sqlstate 'CE003' using message='Confira os itens do pedido.'; end if;

  update cimento_core.pedidos set estoque_baixado=baixar,
    status_entrega=case when baixar then 'Entregue' else 'Pedido' end where id=p.id;
  if not found then raise insufficient_privilege; end if;
  perform cimento_core.recalcular_saldos_estoque_relacional();
  if baixar and exists (
    select from cimento_core.pedido_itens i
    left join cimento_core.estoque_saldos s on s.produto_id=i.produto_id
      and s.unidade_estoque_id=coalesce(i.unidade_estoque_id,p.unidade_estoque_id)
    where i.pedido_id=p.id and (s.quantidade is null or s.quantidade<0)
  ) then raise sqlstate 'CE004' using message='Saldo insuficiente.'; end if;

  insert into cimento_core.movimentacoes_estoque (
    data_movimento,operacao,produto_id,produto_codigo_legado,produto_nome,
    unidade_estoque_id,pedido_id,quantidade,atributos_extras
  )
  select dia,(case when baixar then 'Entrega ' else 'Estorno de entrega ' end)||u.codigo,
    pr.id,pr.codigo_legado,i.produto_nome,u.id,p.id,
    case when baixar then -i.quantidade else i.quantidade end,jsonb_build_object('orderId',p.codigo)
  from cimento_core.pedido_itens i join cimento_core.produtos pr on pr.id=i.produto_id
  join cimento_core.unidades_estoque u on u.id=coalesce(i.unidade_estoque_id,p.unidade_estoque_id)
  where i.pedido_id=p.id order by i.ordem;
end $$;

create function cimento_app.atualizar_entrega(
  p_expected_revision bigint,p_idempotency_key text,p_id text,p_campo text,p_valor text
) returns jsonb language plpgsql security definer set search_path='' set datestyle='ISO, YMD' as $$
declare
  m cimento_app.members:=cimento_app.require_member();
  pedido cimento_core.pedidos;
  revisao bigint;
  assinatura text;
  cache jsonb;
  chaves jsonb;
  previsao date;
  trava date;
begin
  if not m.administrator and not coalesce(m.permissions @> '{"logistica":true}',false) then
    raise insufficient_privilege using message='Sem acesso à logística.';
  end if;
  if p_expected_revision is null or p_expected_revision<0 or coalesce(p_idempotency_key,'') !~ '^[!-~]{1,128}$'
    or length(coalesce(p_id,'')) not between 1 and 150 or p_id='' or p_id<>btrim(p_id)
    or p_valor is null or p_valor<>btrim(p_valor) or length(p_valor)>150
    or coalesce(p_campo,'') not in ('deliveryStatus','driver','deliveryForecast')
    or (p_campo='deliveryStatus' and p_valor not in ('Pedido','Entregue')) then
    raise sqlstate '22023' using message='Operação de entrega inválida.';
  end if;
  select revision into strict revisao from cimento_app.workspace where id for update;
  assinatura:=md5(jsonb_build_array('logistica',p_expected_revision,p_id,p_campo,p_valor)::text);
  cache:=cimento_core.api_gerenciar_idempotencia('check',p_idempotency_key,assinatura);
  if (cache->>'hit')::boolean then
    return jsonb_build_object('revision',(cache->>'revision')::bigint,'idempotentReplay',true);
  end if;
  if revisao<>p_expected_revision then raise sqlstate '40001' using message='Revisão desatualizada.'; end if;
  select * into pedido from cimento_core.pedidos where codigo=p_id for update;
  if not found then raise sqlstate '22023' using message='Pedido indisponível.'; end if;

  revisao:=revisao+1;
  chaves:=jsonb_build_object('orders',revisao);
  if p_campo='deliveryStatus' then
    perform cimento_core.registrar_entrega(pedido,p_valor='Entregue');
    chaves:=chaves||jsonb_build_object('stock',revisao,'movements',revisao);
  elsif p_campo='driver' then
    if p_valor<>'' and not exists(select from cimento_core.motoristas where ativo and nome=p_valor) then
      raise sqlstate 'CE005' using message='Motorista não cadastrado.';
    end if;
    update cimento_core.pedidos set motorista_nome=p_valor where id=pedido.id;
    if not found then raise insufficient_privilege; end if;
  else
    previsao:=cimento_core.safe_date(p_valor);
    if p_valor<>'' and (previsao is null or not isfinite(previsao) or previsao::text<>p_valor) then
      raise sqlstate '22023' using message='Previsão inválida.';
    end if;
    select data_trava_estoque into trava from cimento_core.configuracoes_operacionais where id;
    if pedido.estoque_baixado and not pedido.carga_direta and
       least(coalesce(pedido.previsao_entrega,pedido.data_pedido),coalesce(previsao,pedido.data_pedido))<=trava
    then raise sqlstate 'CE002' using message='Estoque travado.'; end if;
    update cimento_core.pedidos set previsao_entrega=previsao where id=pedido.id;
    if not found then raise insufficient_privilege; end if;
  end if;
  update cimento_app.workspace set revision=revisao,updated_at=clock_timestamp(),key_revisions=key_revisions||chaves where id;
  perform cimento_core.api_gerenciar_idempotencia('store',p_idempotency_key,assinatura,revisao);
  return jsonb_build_object('revision',revisao,'idempotentReplay',false);
end $$;

create function public.cimento_listar_entregas(p_inicio date,p_fim date,p_status text,p_offset integer)
returns jsonb language sql security invoker set search_path='' as $$
  select cimento_app.listar_entregas(p_inicio,p_fim,p_status,p_offset)
$$;
create function public.cimento_atualizar_entrega(
  p_expected_revision bigint,p_idempotency_key text,p_id text,p_campo text,p_valor text
) returns jsonb language sql security invoker set search_path='' as $$
  select cimento_app.atualizar_entrega(p_expected_revision,p_idempotency_key,p_id,p_campo,p_valor)
$$;
grant create on schema cimento_app to cimento_api;
alter function cimento_app.listar_entregas(date,date,text,integer) owner to cimento_api;
alter function cimento_app.atualizar_entrega(bigint,text,text,text,text) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;
revoke all on function cimento_core.registrar_entrega(cimento_core.pedidos,boolean)
  from public,anon,authenticated,service_role;
grant execute on function cimento_core.registrar_entrega(cimento_core.pedidos,boolean) to cimento_api;
revoke all on function cimento_app.listar_entregas(date,date,text,integer),
  public.cimento_listar_entregas(date,date,text,integer),
  cimento_app.atualizar_entrega(bigint,text,text,text,text),
  public.cimento_atualizar_entrega(bigint,text,text,text,text)
  from public,anon,service_role;
grant execute on function cimento_app.listar_entregas(date,date,text,integer),
  public.cimento_listar_entregas(date,date,text,integer),
  cimento_app.atualizar_entrega(bigint,text,text,text,text),
  public.cimento_atualizar_entrega(bigint,text,text,text,text)
  to authenticated;
