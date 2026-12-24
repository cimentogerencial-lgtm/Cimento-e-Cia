-- A carga direta descreve o que saiu de cada entrada, que pode divergir
-- da composição comercial dos itens da venda. A posição pertence ao pedido.
create table cimento_core.pedido_entradas (
  pedido_id uuid not null references cimento_core.pedidos on delete cascade,
  posicao integer not null check (posicao > 0),
  entrada_id uuid not null references cimento_core.entradas_estoque on delete restrict,
  produto_id uuid references cimento_core.produtos on delete restrict,
  descricao text, quantidade numeric, preco numeric, valor numeric, restante numeric,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (pedido_id,posicao)
);
create index pedido_entradas_entrada on cimento_core.pedido_entradas(entrada_id);
create index pedido_entradas_produto on cimento_core.pedido_entradas(produto_id);
create trigger trg_pedido_entradas_updated_at before update on cimento_core.pedido_entradas
for each row execute function cimento_core.touch_updated_at();
alter table cimento_core.pedido_entradas enable row level security;
revoke all on cimento_core.pedido_entradas from public, anon, authenticated;
grant select,insert,update,delete on cimento_core.pedido_entradas to cimento_api;
create policy rls_select on cimento_core.pedido_entradas for select to authenticated,cimento_api
  using ((select cimento_app.rls_allowed('read','')));
create policy rls_insert on cimento_core.pedido_entradas for insert to cimento_api
  with check ((select cimento_app.rls_allowed('write','operacional')));
create policy rls_update on cimento_core.pedido_entradas for update to cimento_api
  using ((select cimento_app.rls_allowed('write','operacional')))
  with check ((select cimento_app.rls_allowed('write','operacional')));
create policy rls_delete on cimento_core.pedido_entradas for delete to cimento_api
  using ((select cimento_app.rls_allowed('write','operacional')));

alter table cimento_core.pedidos add column atualizado_origem_em timestamptz;
alter table cimento_core.clientes add column atualizado_origem_em timestamptz;
alter table cimento_core.recebiveis add column atualizado_origem_em timestamptz;

create function cimento_core.iso_origem(d timestamptz) returns text
language sql immutable strict set search_path='' as $$
 select to_char(d at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- Só descarta o dado de origem se o formato de saída puder ser reconstituído.
create function cimento_core.normalizar_campos() returns trigger
language plpgsql set search_path='' as $$
declare
  a jsonb := new.atributos_extras;
  data_origem timestamptz := cimento_core.safe_timestamptz(a->>'updatedAt');
  ids jsonb := coalesce(a->'sourceEntryIds','[]');
  itens jsonb := coalesce(a->'directLoadItems','[]');
begin
  if cimento_core.iso_origem(data_origem)=a->>'updatedAt' then a:=a-'updatedAt'; end if;
  if tg_table_name='clientes' then
    update cimento_core.clientes set atributos_extras=a, atualizado_origem_em=data_origem where id=new.id;
  elsif tg_table_name='recebiveis' then
    if coalesce(a->>'accountId','')='' or exists(select from cimento_core.contas_financeiras
      where id=new.conta_financeira_id and codigo_legado=a->>'accountId') then a:=a-'accountId'; end if;
    if coalesce(a->>'cancelledAt','')='' or cimento_core.iso_origem(new.cancelado_em)=a->>'cancelledAt'
      then a:=a-'cancelledAt'; end if;
    update cimento_core.recebiveis set atributos_extras=a, atualizado_origem_em=data_origem where id=new.id;
  else
    if coalesce(a->>'issuedAt','')='' or cimento_core.iso_origem(new.emitido_em)=a->>'issuedAt'
      then a:=a-'issuedAt'; end if;
    if coalesce(a->>'sourceEntryId','')='' or exists(select from cimento_core.entradas_estoque
      where id=new.entrada_origem_id and codigo_legado=a->>'sourceEntryId') then a:=a-'sourceEntryId'; end if;
    if coalesce(a->>'productId','')='' or exists(select from cimento_core.pedido_itens i
      where i.pedido_id=new.id and i.ordem=0 and i.produto_codigo_legado=a->>'productId')
      then a:=a-'productId'; end if;
    delete from cimento_core.pedido_entradas where pedido_id=new.id;
    if jsonb_typeof(ids)='array' and jsonb_typeof(itens)='array'
       and jsonb_array_length(itens) in (0,jsonb_array_length(ids)) and not exists (
        select from jsonb_array_elements_text(ids) with ordinality o(c,n)
        left join cimento_core.entradas_estoque e on e.codigo_legado=c
        left join lateral (select itens->(n::int-1) x) f on true
        left join cimento_core.produtos pr on pr.codigo_legado=x->>'productId'
        where e.id is null or (x is not null and (pr.id is null or x->>'sourceEntryId' is distinct from c
          or x-array['price','product','productId','qty','remaining','sourceEntryId','value'] <> '{}'))
       ) then
      insert into cimento_core.pedido_entradas(pedido_id,posicao,entrada_id,produto_id,descricao,quantidade,preco,valor,restante)
      select new.id,n,e.id,pr.id,x->>'product',(x->>'qty')::numeric,(x->>'price')::numeric,
        (x->>'value')::numeric,(x->>'remaining')::numeric
      from jsonb_array_elements_text(ids) with ordinality o(c,n)
      join cimento_core.entradas_estoque e on e.codigo_legado=c
      left join lateral (select itens->(n::int-1) x) f on true
      left join cimento_core.produtos pr on pr.codigo_legado=x->>'productId';
      a:=a-array['sourceEntryIds','directLoadItems'];
    end if;
    update cimento_core.pedidos set atributos_extras=a, atualizado_origem_em=data_origem where id=new.id;
  end if;
  return null;
end $$;

-- O AFTER enxerga o id definitivo inclusive em INSERT ... ON CONFLICT UPDATE.
do $$
declare t text;
begin
  foreach t in array array['pedidos','clientes','recebiveis'] loop
    execute format('create trigger normalizar_campos after insert or update of atributos_extras on cimento_core.%I
      for each row when (pg_trigger_depth()=0) execute function cimento_core.normalizar_campos()',t);
    execute format('update cimento_core.%I set atributos_extras=atributos_extras',t);
  end loop;
end $$;

create function cimento_core.origens_pedido(p uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'sourceEntryIds',coalesce(jsonb_agg(e.codigo_legado order by o.posicao),'[]'),
    'directLoadItems',coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'sourceEntryId',e.codigo_legado,'productId',pr.codigo_legado,'product',o.descricao,
      'qty',o.quantidade,'price',o.preco,'value',o.valor,'remaining',o.restante))
      order by o.posicao) filter (where o.produto_id is not null),'[]'))
  from cimento_core.pedido_entradas o
  join cimento_core.entradas_estoque e on e.id=o.entrada_id
  left join cimento_core.produtos pr on pr.id=o.produto_id where o.pedido_id=p
$$;

revoke all on function cimento_core.normalizar_campos(),cimento_core.iso_origem(timestamptz),
  cimento_core.origens_pedido(uuid) from public,anon,authenticated;
grant execute on function cimento_core.iso_origem(timestamptz),cimento_core.origens_pedido(uuid) to cimento_api;

do $$
declare
  f text:=pg_get_functiondef('cimento_core.projetar_dominio_relacional(text)'::regprocedure);
  alias_t text;
  chave text;
  alvo text;
begin
  for alias_t,chave in values ('p','orders'),('c','customers'),('r','receivables') loop
    alvo:=format('when %L then
      select coalesce(
        jsonb_agg(
          ',chave);
    if strpos(f,alvo)=0 then raise exception 'Projeção ausente para %',chave; end if;
    f:=replace(f,alvo,alvo||case when chave='orders' then 'cimento_core.origens_pedido(p.id) || ' else '' end
      ||format('jsonb_strip_nulls(jsonb_build_object(''updatedAt'',cimento_core.iso_origem(%s.atualizado_origem_em))) || ',alias_t));
  end loop;
  f:=replace(f,'to_jsonb(p.emitido_em) #>> ''{}''','cimento_core.iso_origem(p.emitido_em)');
  f:=replace(f,'to_jsonb(r.cancelado_em) #>> ''{}''','cimento_core.iso_origem(r.cancelado_em)');
  execute f;
end $$;

-- Conciliação técnica. Nenhum lançamento de caixa ou baixa adicional é gerado.
create view cimento_core.divergencias_pagamentos with (security_invoker=true) as
select r.codigo_legado as titulo, p.codigo as pedido,p.valor_total as valor_pedido,r.valor as valor_titulo,
  r.valor_pago,r.valor_pago_original,r.valor_pago_original-r.valor_pago as diferenca,
  r.data_pagamento,r.forma_pagamento_nome,r.conta_financeira_id
from cimento_core.recebiveis r left join cimento_core.pedidos p on p.id=r.pedido_id
where r.valor_pago_original is not null;
revoke all on cimento_core.divergencias_pagamentos from public,anon,authenticated,cimento_api;

-- Na primeira carga os itens são escritos após o cabeçalho.
do $$
declare f text:=pg_get_functiondef('cimento_core.aplicar_estado_relacional(jsonb,text[],bigint)'::regprocedure);
begin
  if strpos(f,'insert into cimento_core.pedidos (')=0 then raise exception 'Contrato da importação mudou.'; end if;
  execute replace(f,'insert into cimento_core.pedidos (',$body$
    if v_extras->>'productId'=coalesce(v_item->'items'->0->>'productId',
      v_item->'directLoadItems'->0->>'productId',v_item->>'productId') then
      v_extras:=v_extras-'productId';
    end if;
    insert into cimento_core.pedidos ($body$);
end $$;
