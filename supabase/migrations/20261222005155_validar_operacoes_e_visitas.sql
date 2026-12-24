revoke all on function cimento_app.require_member() from public,anon,authenticated;
grant execute on function cimento_app.require_member(),cimento_app.profile_json(cimento_app.members) to cimento_api;
-- Comercial é uma liberação explícita. Não implica acesso às demais telas.
create or replace function cimento_app.sanitize_permissions(p_permissions jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
begin
  if p_permissions is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p_permissions) <> 'object' then raise exception 'Mapa de permissões inválido.'; end if;
  return (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb)
    from jsonb_each(p_permissions) where jsonb_typeof(value)='boolean'
    and key in ('dashboard','estoque','clientes','produtos','pedidos','logistica','fretes',
                'financeiro','relatorios','notas','configuracoes','comercial'));
end $$;

create function cimento_app.acesso_comercial() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select 1 from cimento_app.members m where m.auth_id=(select auth.uid())
    and m.active and (m.administrator or m.permissions @> '{"comercial":true}'))
$$;
revoke all on function cimento_app.acesso_comercial() from public,anon,authenticated,service_role;
grant execute on function cimento_app.acesso_comercial() to cimento_api;

do $$
declare t text;
begin
  foreach t in array array['regioes_preco','vendedor_regioes','visitas_comerciais','pesquisas_preco','concorrentes'] loop
    execute format('create policy comercial_leitura on cimento_core.%I for select to cimento_api
      using ((select cimento_app.acesso_comercial()))',t);
  end loop;
  foreach t in array array['visitas_comerciais','pesquisas_preco','concorrentes'] loop
    execute format('alter policy rls_insert on cimento_core.%I with check (
      (select cimento_app.rls_allowed(''admin'','''')) or
      ((select cimento_app.acesso_comercial()) and criado_por_auth_id=(select cimento_app.rls_uid())))',t);
  end loop;
end $$;
create policy comercial_marca on cimento_core.marcas for insert to cimento_api
  with check ((select cimento_app.acesso_comercial()));

-- Protocolo gerado uma vez por formulário. Uma repetição idêntica retorna a mesma visita.
alter table cimento_core.visitas_comerciais add column pedido_hash text;
create index visitas_data_comercial on cimento_core.visitas_comerciais(data_visita desc,created_at desc);

create function cimento_core.registrar_visita(d jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  uid_atual uuid := cimento_app.rls_uid();
  protocolo uuid := (d->>'id')::uuid;
  cliente uuid := (d->>'cliente')::uuid;
  vendedor uuid := (d->>'vendedor')::uuid;
  cidade uuid := (d->>'cidade')::uuid;
  dia date := (d->>'data')::date;
  assinatura text := md5(d::text);
  item jsonb;
  marca text;
  concorrente text;
  mid uuid;
  cid uuid;
  nome_cidade text;
  preco numeric;
begin
  if not cimento_app.acesso_comercial() then raise insufficient_privilege; end if;
  if protocolo is null or dia is null or not isfinite(dia) or jsonb_typeof(d->'itens') is distinct from 'array'
    or coalesce(d->>'tipo','') not in ('presencial','telefone','whatsapp','outro') then
    raise exception 'Informe protocolo, data, tipo e lista de cotações.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(protocolo::text,0));
  if exists(select from cimento_core.visitas_comerciais where id=protocolo) then
    if exists(select from cimento_core.visitas_comerciais where id=protocolo
        and criado_por_auth_id=uid_atual and pedido_hash=assinatura) then
      return jsonb_build_object('id',protocolo,'repetida',true);
    end if;
    raise unique_violation using message='Protocolo já utilizado por outra visita.';
  end if;
  select nome into nome_cidade from cimento_core.cidades where id=cidade;
  if nome_cidade is null or not exists(select from cimento_core.clientes where id=cliente and ativo)
    or not exists(select from cimento_core.vendedores where id=vendedor and ativo) then
    raise exception 'Escolha cliente, vendedor e cidade válidos.';
  end if;
  insert into cimento_core.visitas_comerciais(id,cliente_id,vendedor_id,cidade_id,data_visita,tipo_contato,
      observacoes,criado_por_auth_id,pedido_hash)
    values(protocolo,cliente,vendedor,cidade,dia,d->>'tipo',coalesce(d->>'obs',''),uid_atual,assinatura);
  for item in select value from jsonb_array_elements(d->'itens') loop
    marca := btrim(regexp_replace(item->>'marca','[[:space:]]+',' ','g'));
    concorrente := btrim(regexp_replace(item->>'concorrente','[[:space:]]+',' ','g'));
    preco := (item->>'preco')::numeric;
    if coalesce(marca,'')='' or coalesce(concorrente,'')='' or coalesce(btrim(item->>'frete'),'')=''
      or coalesce(item->>'modalidade','') not in ('CIF','FOB','RETIRA','OUTRO')
      or jsonb_typeof(item->'preco') is distinct from 'number' or preco<=0 or preco<>round(preco,4)
      or not exists(select from cimento_core.produtos where id=(item->>'produto')::uuid and ativo) then
      raise exception 'Revise produto, marca, concorrente, preço positivo, modalidade e frete.';
    end if;
    insert into cimento_core.marcas(nome,nome_normalizado) values(marca,cimento_core.normalize_key(marca))
      on conflict(nome_normalizado) do nothing;
    select id into mid from cimento_core.marcas where nome_normalizado=cimento_core.normalize_key(marca) and ativo;
    insert into cimento_core.concorrentes(nome,nome_normalizado,criado_por_auth_id)
      values(concorrente,cimento_core.normalize_key(concorrente),uid_atual) on conflict(nome_normalizado) do nothing;
    select id into cid from cimento_core.concorrentes where nome_normalizado=cimento_core.normalize_key(concorrente) and ativo;
    if mid is null or cid is null then raise exception 'Marca ou concorrente inativo.'; end if;
    begin
      insert into cimento_core.pesquisas_preco(visita_id,cliente_id,vendedor_id,cidade_id,produto_id,marca_id,
        concorrente_id,data_pesquisa,preco_coletado,modalidade_compra,tipo_frete,praca,observacoes,criado_por_auth_id)
      values(protocolo,cliente,vendedor,cidade,(item->>'produto')::uuid,mid,cid,dia,preco,
        item->>'modalidade',btrim(item->>'frete'),nome_cidade,coalesce(item->>'obs',''),uid_atual);
    exception when unique_violation then
      raise unique_violation using message='Cotação repetida para o mesmo cliente, data, marca, preço e concorrente. A visita não foi gravada.';
    end;
  end loop;
  return jsonb_build_object('id',protocolo,'repetida',false);
end $$;

-- Histórico e análises partem das mesmas cotações válidas e do mesmo recorte.
create function cimento_core.consultar_comercial(f jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  inicio date := (f->>'inicio')::date;
  fim date := (f->>'fim')::date;
  resultado jsonb;
begin
  if inicio>fim then raise exception 'Período inválido.'; end if;
  with visitas as (
    select v.id, v.data_visita as data, v.created_at, v.tipo_contato as tipo,
      v.observacoes as nota, c.nome as cliente, c.documento, s.nome as vendedor,
      ci.nome as cidade, ci.uf, r.nome as regiao
    from cimento_core.visitas_comerciais v
    join cimento_core.clientes c on c.id=v.cliente_id
    left join cimento_core.vendedores s on s.id=v.vendedor_id
    left join cimento_core.cidades ci on ci.id=v.cidade_id
    left join cimento_core.regioes_preco r on r.id=ci.regiao_preco_id
    where v.status='realizada' and (inicio is null or v.data_visita>=inicio)
      and (fim is null or v.data_visita<=fim)
      and (not f?'cliente' or v.cliente_id=(f->>'cliente')::uuid)
      and (not f?'cidade' or v.cidade_id=(f->>'cidade')::uuid)
      and (not f?'regiao' or r.id=(f->>'regiao')::uuid)
      and (not f?'vendedor' or s.id=(f->>'vendedor')::uuid)
  ), itens as (
    select v.*, p.nome as produto, m.nome as marca, co.nome as concorrente,
      q.preco_coletado as preco,q.volume_amostral as peso,q.modalidade_compra as modalidade,
      q.tipo_frete as frete,q.observacoes as observacao,q.id as pesquisa
    from visitas v left join cimento_core.pesquisas_preco q
      on q.visita_id=v.id and q.status_validacao='valida'
    left join cimento_core.produtos p on p.id=q.produto_id
    left join cimento_core.marcas m on m.id=q.marca_id
    left join cimento_core.concorrentes co on co.id=q.concorrente_id
    where (not f?'produto' or p.id=(f->>'produto')::uuid) and (not f?'marca' or m.id=(f->>'marca')::uuid)
  ), amostras as (
    select regiao,uf,cidade,produto,marca,modalidade,count(*) as quantidade,sum(peso) as volume,
      round(avg(preco),4) as media, sum(preco*peso) as total
    from itens where pesquisa is not null group by regiao,uf,cidade,produto,marca,modalidade
  ), resumo as (
    select 'Cidade' as nivel,regiao,uf,cidade,produto,marca,modalidade,quantidade,volume,media from amostras
    union all
    select 'Região',regiao,uf,null,produto,marca,modalidade,sum(quantidade),sum(volume),round(sum(total)/sum(volume),4)
      from amostras where regiao is not null group by regiao,uf,produto,marca,modalidade
  )
  select jsonb_build_object(
    'historico',coalesce((select jsonb_agg(to_jsonb(i)-'created_at' order by data desc,created_at desc,id,pesquisa) from itens i),'[]'),
    'medias',coalesce((select jsonb_agg(to_jsonb(a) order by regiao,uf,marca,produto,modalidade,nivel,cidade) from resumo a),'[]')
  ) into resultado;
  return resultado;
end $$;

create function cimento_app.cimento_comercial(p_acao text,p_dados jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare membro cimento_app.members; regiao uuid; nome_regiao text; municipio uuid; vend uuid;
begin
  membro := cimento_app.require_member();
  if not cimento_app.acesso_comercial() then
    raise insufficient_privilege using message='Acesso ao módulo Comercial não liberado.';
  end if;
  if jsonb_typeof(p_dados) is distinct from 'object' then raise exception 'Dados comerciais inválidos.'; end if;
  case p_acao
  when 'catalogo' then
    return jsonb_build_object(
      'clientes',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome,'documento',documento,'cidade',cidade_id,'vendedor',vendedor_id) order by nome) from cimento_core.clientes where ativo),
      'cidades',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome||' / '||uf,'regiao',regiao_preco_id) order by nome) from cimento_core.cidades),
      'vendedores',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome) order by nome) from cimento_core.vendedores where ativo),
      'produtos',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome,'codigo',codigo_legado) order by nome) from cimento_core.produtos where ativo),
      'marcas',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome) order by nome) from cimento_core.marcas where ativo),
      'concorrentes',(select jsonb_agg(nome order by nome) from cimento_core.concorrentes where ativo),
      'regioes',(select jsonb_agg(jsonb_build_object('id',id,'nome',nome) order by nome) from cimento_core.regioes_preco where ativo),
      'carteiras',(select jsonb_agg(jsonb_build_object('vendedor',vendedor_id,'regiao',regiao_preco_id)) from cimento_core.vendedor_regioes),
      'pracas',(select jsonb_agg(jsonb_build_object('vendedor',vendedor_id,'cidade',cidade_id)) from cimento_core.vendedor_cidades)
    );
  when 'visitas' then return cimento_core.registrar_visita(p_dados);
  when 'consulta' then return cimento_core.consultar_comercial(p_dados);
  when 'territorios' then
    if not membro.administrator then raise insufficient_privilege; end if;
    municipio := (p_dados->>'cidade')::uuid;
    vend := (p_dados->>'vendedor')::uuid;
    nome_regiao := btrim(regexp_replace(p_dados->>'nome','[[:space:]]+',' ','g'));
    if coalesce(nome_regiao,'')='' or not exists (select from cimento_core.cidades where id=municipio)
      or (vend is not null and not exists(select from cimento_core.vendedores where id=vend and ativo)) then
      raise exception 'Informe a cidade e a região de preço.';
    end if;
    insert into cimento_core.regioes_preco(nome,nome_normalizado,uf)
      select nome_regiao,cimento_core.normalize_key(nome_regiao),uf from cimento_core.cidades where id=municipio
      on conflict(nome_normalizado) do update set ativo=true returning id into regiao;
    update cimento_core.cidades set regiao_preco_id=regiao where id=municipio;
    if vend is not null then
      if p_dados->>'remover'='true' then
        delete from cimento_core.vendedor_regioes where vendedor_id=vend and regiao_preco_id=regiao;
      else
        insert into cimento_core.vendedor_regioes(vendedor_id,regiao_preco_id) values(vend,regiao) on conflict do nothing;
      end if;
    end if;
    return jsonb_build_object('id',regiao);
  else raise exception 'Operação comercial desconhecida.';
  end case;
end $$;

create function public.cimento_comercial(p_acao text,p_dados jsonb) returns jsonb
language sql security invoker set search_path='' as $$
  select cimento_app.cimento_comercial(p_acao,p_dados)
$$;

revoke all on function cimento_core.registrar_visita(jsonb), cimento_core.consultar_comercial(jsonb)
  from public,anon,authenticated,service_role;
grant execute on function cimento_core.registrar_visita(jsonb), cimento_core.consultar_comercial(jsonb) to cimento_api;
grant create on schema cimento_app to cimento_api;
alter function cimento_app.cimento_comercial(text,jsonb) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;
revoke all on function public.cimento_comercial(text,jsonb),cimento_app.cimento_comercial(text,jsonb)
  from public,anon,service_role;
grant execute on function public.cimento_comercial(text,jsonb),cimento_app.cimento_comercial(text,jsonb) to authenticated;

-- A permissão nova, isolada, não concede leitura dos domínios operacionais.
-- A API só precisa dos cadastros abaixo para montar o catálogo comercial.
do $$
declare
  t text;
  original text;
  alterada text;
begin
  original := pg_get_functiondef('cimento_app.rls_allowed(text,text)'::regprocedure);
  alterada := replace(original, 'jsonb_each(m.permissions)', 'jsonb_each(m.permissions - ''comercial'')');
  if original=alterada then raise exception 'Verifique as regras RLS anteriores.'; end if;
  execute alterada;
  foreach t in array array['clientes','produtos','vendedores','cidades','marcas','vendedor_cidades'] loop
    execute format('create policy comercial_catalogo on cimento_core.%I for select to cimento_api
      using ((select cimento_app.acesso_comercial()))',t);
  end loop;

  original := pg_get_functiondef('cimento_app.cimento_api_load(bigint)'::regprocedure);
  alterada := replace(original,'v_member := cimento_app.require_member();',$trecho$
    v_member := cimento_app.require_member();
    if not cimento_app.rls_allowed('read','') then
      return jsonb_build_object('schema','cimento_core','revision',0,'partial',false,
        'profile',cimento_app.profile_json(v_member),
        'state',jsonb_build_object('usersConfig',jsonb_build_array(cimento_app.profile_json(v_member))));
    end if;$trecho$);
  if original=alterada then raise exception 'Verifique a leitura da API.'; end if;
  execute alterada;
  foreach t in array array['cimento_app.cimento_api_query(text,jsonb)',
      'cimento_app.cimento_api_save(bigint,jsonb,text)'] loop
    original := pg_get_functiondef(t::regprocedure);
    alterada := replace(original,'cimento_app.require_member();',$trecho$cimento_app.require_member();
    if not cimento_app.rls_allowed('read','') then
      raise insufficient_privilege using message='Sem acesso aos dados operacionais.';
    end if;$trecho$);
    if original=alterada then raise exception 'Verifique a função %.',t; end if;
    execute alterada;
  end loop;
end $$;

-- Verificar os títulos com a mesma divisão inteira em centavos do financeiro.
-- Eventual diferença de arredondamento pertence à última parcela.
create function cimento_core.validar_parcelas(p jsonb,titulos jsonb) returns void
language plpgsql immutable set search_path='' as $$
declare
  prazos integer[];
  centavos bigint := round((p->>'value')::numeric*100);
  qtd integer;
  i integer;
  titulo jsonb;
begin
  select coalesce(array_agg(n[1]::integer),array[0]) into prazos
    from regexp_matches(coalesce(nullif(p->>'paymentTerm',''),p->>'payment',''),'[0-9]+','g') n;
  qtd := cardinality(prazos);
  if coalesce(jsonb_array_length(titulos),0)<>qtd then
    raise exception 'Quantidade de parcelas incorreta para o pedido %.',p->>'id';
  end if;
  for i in 1..qtd loop
    select value into titulo from jsonb_array_elements(titulos)
      where value->>'installment'=i||'/'||qtd;
    if round((titulo->>'value')::numeric*100) is distinct from
        centavos/qtd + (case when i=qtd then centavos%qtd else 0 end)
      or (titulo->>'due')::date is distinct from (p->>'date')::date+prazos[i] then
      raise exception 'Confira valor e vencimento da parcela % do pedido %.',i,p->>'id';
    end if;
  end loop;
end $$;

create function cimento_core.validar_operacoes(estado jsonb,chaves text[],anterior jsonb) returns void
language plpgsql set search_path='' as $$
declare
  p jsonb;
  antigo jsonb;
  itens jsonb;
  item jsonb;
  titulos jsonb;
  id_pedido text;
  quantidade numeric;
  valor numeric;
  trava date;
  dia date;
  baixa boolean;
  baixado boolean;
  dominio text;
begin
  foreach dominio in array array['orders','receivables','stockEntries'] loop
    if dominio=any(chaves) and exists(
      select 1 from jsonb_array_elements(estado->dominio) e
      group by btrim(e->>'id') having count(*)>1 or coalesce(btrim(e->>'id'),'')=''
    ) then raise exception 'Identificador ausente ou repetido em %.',dominio; end if;
  end loop;
  select data_trava_estoque into trava from cimento_core.configuracoes_operacionais where id;
  if 'stockEntries'=any(chaves) then
    for item in select value from jsonb_array_elements(estado->'stockEntries') loop
      if anterior->'stockEntries'->(item->>'id')=item then continue; end if;
      if coalesce((item->>'quantity')::numeric,0)<=0 or exists(
        select 1 from jsonb_array_elements(item->'allocations') a
          having min((a->>'qty')::numeric)<0 or sum((a->>'qty')::numeric)>(item->>'quantity')::numeric+0.009
      ) then raise exception 'Distribuição incompatível com a quantidade de entrada.'; end if;
    end loop;
  end if;
  if 'receivables'=any(chaves) then
    for item in select value from jsonb_array_elements(estado->'receivables') loop
      if anterior->'receivables'->(item->>'id')=item then continue; end if;
      if coalesce((item->>'value')::numeric,-1)<0 or (item->>'paidValue')::numeric<0
        or (item->>'paidValue')::numeric>(item->>'value')::numeric
        or item->>'status' not in ('Aberto','Parcial','Recebido','Cancelado') then
        raise exception 'Valor pago ou situação do título inválida.';
      end if;
    end loop;
  end if;
  if not 'orders'=any(chaves) then return; end if;
  if exists(
    select from cimento_core.pedidos o
      left join jsonb_array_elements(estado->'orders') novo on novo->>'id'=o.codigo
      where novo is null and (
        (o.estoque_baixado and not o.carga_direta and coalesce(o.previsao_entrega,o.data_pedido)<=trava)
        or exists(select from cimento_core.recebiveis r where r.pedido_codigo=o.codigo
          and (r.valor_pago>0 or r.status in ('Parcial','Recebido'))))
  ) then raise exception 'Não é possível excluir pedido com pagamento ou estoque travado.'; end if;
  select jsonb_object_agg(origem,parcelas) into titulos from (
    select value->>'origin' as origem,jsonb_agg(value) as parcelas
      from jsonb_array_elements(estado->'receivables') where value->>'origin' is not null group by 1
  ) t;
  for p in select value from jsonb_array_elements(estado->'orders') loop
    id_pedido := p->>'id';
    antigo := anterior->'orders'->id_pedido;
    if antigo=p then continue; end if;
    baixa := coalesce((p->>'stockPosted')::boolean,false) and not coalesce((p->>'directLoad')::boolean,false);
    baixado := coalesce((antigo->>'stockPosted')::boolean,false) and not coalesce((antigo->>'directLoad')::boolean,false);
    dia := coalesce(nullif(p->>'deliveryForecast',''),p->>'date')::date;
    if (baixa is distinct from baixado or (baixa and (
         p->'items' is distinct from antigo->'items' or p->>'stockLocation' is distinct from antigo->>'stockLocation'
         or p->>'qty' is distinct from antigo->>'qty' or p->>'deliveryForecast' is distinct from antigo->>'deliveryForecast')))
       and ((baixa and dia<=trava) or (baixado and coalesce(nullif(antigo->>'deliveryForecast',''),antigo->>'date')::date<=trava))
      then raise exception 'Estoque travado para esta entrega.'; end if;
    if antigo is null or p->>'deliveryStatus' is distinct from antigo->>'deliveryStatus' or baixa<>baixado then
      if coalesce(p->>'deliveryStatus','') not in ('Pedido','Entregue','Nao entregue','Em carregamento','Saiu para entrega')
        or (not coalesce((p->>'directLoad')::boolean,false) and baixa<>(p->>'deliveryStatus'='Entregue')) then
        raise exception 'Etapa de entrega incompatível com a baixa de estoque.';
      end if;
    end if;
    if antigo is null or (p->'items',p->'directLoadItems',p->>'qty',p->>'price',p->>'value') is distinct from
                         (antigo->'items',antigo->'directLoadItems',antigo->>'qty',antigo->>'price',antigo->>'value') then
      if coalesce(btrim(p->>'customer'),'')='' or nullif(p->>'date','')::date is null then
        raise exception 'Informe cliente e data do pedido.';
      end if;
      itens := coalesce(nullif(p->'items','[]'),nullif(p->'directLoadItems','[]'),jsonb_build_array(p));
      valor := 0;
      quantidade := 0;
      for item in select value from jsonb_array_elements(itens) loop
        if coalesce((item->>'qty')::numeric,0)<=0 or coalesce((item->>'price')::numeric,-1)<0
          or coalesce(nullif(btrim(item->>'productId'),''),nullif(btrim(item->>'product'),'')) is null
          or abs((item->>'qty')::numeric*(item->>'price')::numeric-(item->>'value')::numeric)>0.005 then
          raise exception 'Confira produto, quantidade, preço e subtotal do pedido %.',id_pedido;
        end if;
        quantidade := quantidade+(item->>'qty')::numeric;
        valor := valor+(item->>'qty')::numeric*(item->>'price')::numeric;
      end loop;
      if coalesce(abs(quantidade-(p->>'qty')::numeric),1)>0.0001 or coalesce(abs(valor-(p->>'value')::numeric),1)>0.005 then
        raise exception 'Os totais do pedido % não conferem com os itens.',id_pedido;
      end if;
    end if;
    if antigo is null or (p->>'value',p->>'date',p->>'paymentTerm',p->>'payment') is distinct from
                         (antigo->>'value',antigo->>'date',antigo->>'paymentTerm',antigo->>'payment') then
      perform cimento_core.validar_parcelas(p,titulos->id_pedido);
    end if;
  end loop;
end $$;

revoke all on function cimento_core.validar_parcelas(jsonb,jsonb),cimento_core.validar_operacoes(jsonb,text[],jsonb)
  from public,anon,authenticated,service_role;
grant execute on function cimento_core.validar_parcelas(jsonb,jsonb),cimento_core.validar_operacoes(jsonb,text[],jsonb)
  to cimento_api;

-- Preserva o lock, o teste de revisão e a repetição idempotente de 4.1.
-- Captura o estado anterior sob o mesmo lock e valida inclusive patches parciais.
do $$
declare
  corpo text := pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  alvo text := 'perform cimento_core.aplicar_estado_relacional(v_full_state, v_changed_keys, v_workspace.revision);';
begin
  if strpos(corpo,alvo)=0 or strpos(corpo,'if v_target is not null then')=0
    or strpos(corpo,'v_items jsonb;')=0 then raise exception 'Verifique a versão da API de gravação.'; end if;
  corpo := replace(corpo,'v_items jsonb;', $trecho$v_items jsonb;
  v_anterior jsonb := '{}'::jsonb;
  v_negativos jsonb;$trecho$);
  corpo := replace(corpo,'if v_target is not null then',$trecho$
    if v_target is not null then
      if v_change.key in ('orders','stockEntries','receivables') then
        select jsonb_object_agg(x->>'id',x) into v_items
        from jsonb_array_elements(v_full_state->v_change.key) x where x->>'id' is not null;
        v_anterior := v_anterior || jsonb_build_object(v_change.key,coalesce(v_items,'{}'));
      end if;$trecho$);
  corpo := replace(corpo,alvo,$trecho$
    perform cimento_core.validar_operacoes(v_full_state,v_changed_keys,v_anterior);
    if 'orders'=any(v_changed_keys) then
      select jsonb_object_agg(produto_id::text||unidade_estoque_id::text,quantidade) into v_negativos
        from cimento_core.estoque_saldos where quantidade<0;
    end if;
    perform cimento_core.aplicar_estado_relacional(v_full_state, v_changed_keys, v_workspace.revision);
    if 'orders'=any(v_changed_keys) and exists(
      select from cimento_core.estoque_saldos
      where quantidade<coalesce((v_negativos->>(produto_id::text||unidade_estoque_id::text))::numeric,0)
    ) then raise exception 'Saldo de estoque insuficiente para a entrega.'; end if;$trecho$);
  execute corpo;
end $$;
