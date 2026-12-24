-- A numeração considera também pedidos fora da página. A revisão serializa
-- gravações concorrentes até a confirmação de todas as parcelas.
create index pedidos_periodo_codigo on cimento_core.pedidos(data_pedido desc,codigo desc);
create index pedidos_cliente_ultima_venda on cimento_core.pedidos(cliente_documento,data_pedido desc,ordem_legado,id);

create function cimento_core.pagina_pedidos(f jsonb, inicio integer, tamanho integer)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  codigos text[];
  parcelas text[];
  proximo bigint;
  mais boolean;
  pesquisa text:=cimento_core.normalize_key(f->>'cliente');
  doc text:=cimento_core.clean_digits(f->>'cliente');
begin
  select array_agg(codigo order by data_pedido desc,codigo desc) into codigos from (
    select p.codigo,p.data_pedido from cimento_core.pedidos p
    where (coalesce(f->>'inicio','')='' or p.data_pedido >= nullif(f->>'inicio','')::date)
      and (coalesce(f->>'fim','')='' or p.data_pedido <= nullif(f->>'fim','')::date)
      and (pesquisa='' or strpos(cimento_core.normalize_key(p.cliente_nome),pesquisa)>0
        or (doc<>'' and strpos(p.cliente_documento,doc)>0))
      and (coalesce(f->>'status','')='' or f->>'status'=(
        select case when count(*)=0 then coalesce(nullif(p.status_financeiro,''),'Aberto')
          when bool_and(r.status='Recebido' or r.valor_pago>=r.valor) then 'Recebido'
          when bool_or(r.valor_pago>0 or r.status='Parcial') then 'Parcial'
          else 'Aberto' end from cimento_core.recebiveis r where r.pedido_codigo=p.codigo))
    order by p.data_pedido desc,p.codigo desc limit tamanho+1 offset inicio
  ) t;
  mais:=coalesce(cardinality(codigos)>tamanho,false);
  codigos:=coalesce(codigos[1:tamanho],'{}');
  select coalesce(array_agg(codigo_legado),'{}') into parcelas from cimento_core.recebiveis
    where pedido_codigo=any(codigos);
  select coalesce(max(split_part(codigo,'-',2)::bigint),0) into proximo from (
    select codigo from cimento_core.pedidos union all select codigo_pedido from cimento_core.pedidos_excluidos
  ) n where codigo ~* '^PVN?-[0-9]{1,15}$';
  return jsonb_build_object('ids',codigos,'more',mais,'offset',inicio,'max',proximo,
    'orders',cimento_core.projetar_pagina('orders',0,null,codigos,null),
    'receivables',cimento_core.projetar_pagina('receivables',0,null,parcelas,null),
    'reusableOrderIds',coalesce((select jsonb_agg(x) from
       jsonb_array_elements_text(cimento_core.projetar_dominio_relacional('reusableOrderIds')) x
       where not exists(select from cimento_core.pedidos where codigo=x)
       and not exists(select from cimento_core.pedidos_excluidos where codigo_pedido=x)),'[]'));
end $$;
revoke all on function cimento_core.pagina_pedidos(jsonb,integer,integer) from public,anon,authenticated;
grant execute on function cimento_core.pagina_pedidos(jsonb,integer,integer) to cimento_api;

do $migration$
declare f text:=pg_get_functiondef('cimento_app.ler_modulo(text[],integer,integer,date,text)'::regprocedure);
begin
  if strpos(f,'if k=''financePage'' then')=0 then raise exception 'Contrato de consulta mudou.';end if;
  f:=replace(f,'  financeiro jsonb;', '  financeiro jsonb; lista jsonb; preco jsonb;');
  f:=replace(f,'if k=''financePage'' then',$body$
    if k='orderPage' then
      lista:=cimento_core.pagina_pedidos(coalesce(p_busca::jsonb,'{}'),p_inicio,p_tamanho);
      dados:=dados||jsonb_build_object('orders',lista->'orders','receivables',lista->'receivables',
        'reusableOrderIds',lista->'reusableOrderIds');
      lista:=lista-array['orders','receivables','reusableOrderIds'];
    elsif k='lastPrice' then
      select jsonb_build_object('price',i.preco_unitario,'date',p.data_pedido)
      into preco from cimento_core.pedidos p join cimento_core.pedido_itens i on i.pedido_id=p.id
      where p.cliente_documento=cimento_core.clean_digits(p_busca::jsonb->>'document')
        and p.cliente_documento<>'' and i.produto_codigo_legado=p_busca::jsonb->>'product'
      order by p.data_pedido desc,p.ordem_legado,p.id,i.ordem limit 1;
    elsif k='financePage' then$body$);
  execute replace(f,'''finance'',financeiro);','''finance'',financeiro,''orderPage'',lista,''lastPrice'',preco);');
end $migration$;
