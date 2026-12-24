-- A rotina de importação continua aceitando coleções completas. Na API, os
-- domínios marcados em p_unitarios contêm somente as linhas tocadas.
do $migration$
declare
  f text:=pg_get_functiondef('cimento_core.aplicar_estado_relacional(jsonb,text[],bigint)'::regprocedure);
  r record;
  ini integer;
  fim integer;
  trecho text;
begin
  f:=replace(f,'aplicar_estado_relacional(', 'aplicar_operacao(p_unitarios text[], ');
  for r in select * from (values
    ('customers','clientes','-- 11.','-- 12.'),
    ('stockEntries','entradas_estoque','-- 14.','-- 15.'),
    ('orders','pedidos','-- 15.','-- 16.'),
    ('receivables','recebiveis','-- 19.','-- 20.')
  ) as t(chave,tabela,a,b) loop
    ini:=strpos(f,r.a); fim:=strpos(f,r.b);
    if ini=0 or fim<=ini then raise exception 'Trecho ausente em %',r.tabela; end if;
    trecho:=substr(f,ini,fim-ini);
    -- Edições não alteram a posição. Novos registros ficam no fim.
    trecho:=replace(trecho,'select value, ordinality - 1',
      format('select value, ordinality - 1 + case when %L=any(p_unitarios) then
        (select coalesce(max(ordem_legado)+1,0) from cimento_core.%I) else 0 end',r.chave,r.tabela));
    trecho:=replace(trecho,'ordem_legado = excluded.ordem_legado',
      format('ordem_legado = case when %L=any(p_unitarios) then cimento_core.%I.ordem_legado else excluded.ordem_legado end',r.chave,r.tabela));
    if r.chave='customers' then
      trecho:=replace(trecho,'where not (c.chave_legado = any(v_seen))',
        'where not (''customers''=any(p_unitarios)) and not (c.chave_legado = any(v_seen))');
      trecho:=replace(trecho,'where not c.ativo','where not (''customers''=any(p_unitarios)) and not c.ativo');
    elsif r.chave='orders' then
      trecho:=replace(trecho,'if not v_all and not (''receivables''',
        'if not (''orders''=any(p_unitarios)) and not v_all and not (''receivables''');
      trecho:=replace(trecho,'delete from cimento_core.pedidos where not',
        'delete from cimento_core.pedidos where not (''orders''=any(p_unitarios)) and not');
    else
      trecho:=replace(trecho,'where not (codigo_legado = any(v_seen))',
        format('where not (%L=any(p_unitarios)) and not (codigo_legado = any(v_seen))',r.chave));
    end if;
    f:=overlay(f placing trecho from ini for fim-ini);
  end loop;
  -- As FKs preservam alocações e vínculos das notas que não sofreram edição.
  f:=replace(f,'or ''orders'' = any(p_keys) or ''deletedManualStockEntryIds''',
    'or ''deletedManualStockEntryIds''');
  f:=replace(f,'if v_all or ''notes'' = any(p_keys) or ''orders'' = any(p_keys) then',
    'if v_all or ''notes'' = any(p_keys) then');
  f:=replace(f,'if v_all
     or ''customers'' = any(p_keys)',
    'if v_all or (cardinality(p_unitarios)=0 and (
        ''customers'' = any(p_keys)');
  f:=replace(f,'''paymentRules'' = any(p_keys) then
    perform cimento_core.api_limpar','''paymentRules'' = any(p_keys))) then
    perform cimento_core.api_limpar');
  if strpos(f,'p_unitarios')=0 or strpos(f,'aplicar_operacao(')=0 then raise exception 'Contrato de escrita mudou.'; end if;
  execute f;
  -- A verificação de exclusões só se aplica a uma substituição da lista.
  f:=pg_get_functiondef('cimento_core.validar_operacoes(jsonb,text[],jsonb)'::regprocedure);
  if strpos(f,'where novo is null and (')=0 then raise exception 'Validação de exclusões ausente.'; end if;
  execute replace(f,'where novo is null and (',
    'where not (anterior ? ''somenteAtualizacoes'') and novo is null and (');
end $migration$;
revoke all on function cimento_core.aplicar_operacao(text[],jsonb,text[],bigint) from public,anon,authenticated;
grant execute on function cimento_core.aplicar_operacao(text[],jsonb,text[],bigint) to cimento_api;

-- Usa o mesmo lock, idempotência, autorização, revisão e rollback do endpoint anterior.
do $migration$
declare
  f text:=pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  alvo text;
begin
  f:=replace(f,'v_items jsonb;', $body$v_items jsonb;
    unitarios text[]:='{}';
    necessarios text[]:='{}';
    chave text;
    ids text[];
    para_validar jsonb;
    parcelas jsonb;
  $body$);
  alvo:='v_full_state := (cimento_app.cimento_api_load(null)->''state'') - ''usersConfig'';';
  if strpos(f,alvo)=0 then raise exception 'A leitura anterior mudou.'; end if;
  f:=replace(f,alvo,$body$
    for chave in select jsonb_object_keys(p_changes) loop
      if jsonb_typeof(p_changes->chave)='object' and p_changes->chave ? 'upserts'
          and chave in ('orders','customers','receivables','stockEntries') then
        if jsonb_typeof(p_changes->chave->'upserts') is distinct from 'array'
            or jsonb_array_length(p_changes->chave->'upserts') not between 1 and 500
            or (p_changes->chave)-'upserts' <> '{}' then
          raise sqlstate '22023' using message='Lote unitário inválido.';
        end if;
        unitarios:=array_append(unitarios,chave);
        if chave='orders' then
          select array_agg(x->>'id') into ids from jsonb_array_elements(p_changes->chave->'upserts') x;
          v_full_state:=v_full_state||jsonb_build_object(chave,
            cimento_core.projetar_pagina(chave,0,null,ids,null));
        end if;
      elsif chave in ('orders','stockEntries','receivables') or jsonb_typeof(p_changes->chave)='object'
        and p_changes->chave ? 'items' then
        necessarios:=array_append(necessarios,chave);
      end if;
    end loop;
    if p_changes ?| array['customers','paymentRules','deletedCustomerKeys'] then
      necessarios:=necessarios||array['paymentRules','paymentMethods','deletedPaymentRuleKeys','deletedCustomerKeys'];
      if not ('customers'=any(unitarios)) then necessarios:=array_append(necessarios,'customers'); end if;
    end if;
    if p_changes ?| array['stock','deletedProductKeys'] then
      necessarios:=necessarios||array['stock','deletedProductKeys']; end if;
    if p_changes ?| array['deletedManualStockEntryIds','stockEntries'] then
      necessarios:=array_append(necessarios,'deletedManualStockEntryIds');
      if not ('stockEntries'=any(unitarios)) then necessarios:=array_append(necessarios,'stockEntries'); end if;
    end if;
    if p_changes ? 'orders' then
      necessarios:=necessarios||array['sellerCities','freightRates'];
      if not ('orders'=any(unitarios)) and not ('receivables'=any(unitarios)) then
        necessarios:=array_append(necessarios,'receivables');
      end if;
    end if;
    for chave in select distinct unnest(necessarios) loop
      v_full_state:=v_full_state||jsonb_build_object(chave,cimento_core.projetar_dominio_relacional(chave));
    end loop;
  $body$);
  f:=replace(f,'if jsonb_typeof(v_change.value) = ''array'' then',$body$
    if v_change.key=any(unitarios) then
      v_items:=v_change.value->'upserts';
      if exists(select from jsonb_array_elements(v_items) x where jsonb_typeof(x)<>'object'
         or (v_change.key='customers' and coalesce(nullif(btrim(x->>'name'),''),nullif(btrim(x->>'document'),'')) is null)) then
         raise sqlstate '22023' using message='Registro unitário inválido.'; end if;
      -- Já endereçado por chave, sem reconstruir o patch por posição.
      v_full_state:=jsonb_set(v_full_state,array[v_change.key],v_items);
      continue;
    elsif jsonb_typeof(v_change.value) = 'array' then$body$);
  alvo:='perform cimento_core.validar_operacoes(v_full_state,v_changed_keys,v_anterior);';
  if strpos(f,alvo)=0 then raise exception 'Validação anterior ausente.'; end if;
  f:=replace(f,alvo,$body$
    para_validar:=v_full_state;
    if 'orders'=any(unitarios) then v_anterior:=v_anterior||'{"somenteAtualizacoes":true}'::jsonb; end if;
    if 'orders'=any(v_changed_keys) and ('receivables'=any(unitarios) or not ('receivables'=any(v_changed_keys))) then
      select coalesce(jsonb_agg(jsonb_build_object('id',codigo_legado,'origin',pedido_codigo,
        'value',valor,'installment',parcela,'due',data_vencimento,'status',status,
        'paidValue',valor_pago,'payment',forma_pagamento_nome)),'[]') into parcelas
      from cimento_core.recebiveis r
      where pedido_codigo in (select x->>'id' from jsonb_array_elements(v_full_state->'orders') x)
        and not exists(select from jsonb_array_elements(p_changes->'receivables'->'upserts') x where x->>'id'=r.codigo_legado);
      para_validar:=para_validar||jsonb_build_object('receivables',parcelas||coalesce(p_changes->'receivables'->'upserts','[]'));
    end if;
    perform cimento_core.validar_operacoes(para_validar,v_changed_keys,v_anterior);
  $body$);
  f:=replace(f,'perform cimento_core.aplicar_estado_relacional(v_full_state, v_changed_keys, v_workspace.revision);',
    'perform cimento_core.aplicar_operacao(unitarios,v_full_state,v_changed_keys,v_workspace.revision);');
  if strpos(f,'aplicar_operacao(unitarios')=0 or strpos(f,'v_change.key=any(unitarios)')=0 then
    raise exception 'Contrato de gravação incompleto.'; end if;
  execute f;
end $migration$;

-- Não repita a normalização de nome do catálogo a cada item do histórico.
-- Somente nomes distintos passam pelo tratamento textual.
do $migration$
declare f text:=pg_get_functiondef('cimento_core.recalcular_saldos_estoque_relacional()'::regprocedure);
begin
  f:=replace(f,'with active_products as (','with active_products as materialized (');
  f:=replace(f,'cimento_core.normalize_product_key(ee.produto_nome)','ee.produto_nome');
  f:=replace(f,'cimento_core.normalize_product_key(pi.produto_nome)','pi.produto_nome');
  f:=replace(f,'movements as materialized (','originais as materialized (');
  f:=replace(f,'  select
    ap.id,',$body$  , nomes as materialized (
    select nome, cimento_core.normalize_product_key(nome) as normalizado
    from (select distinct product_name as nome from originais) lista
  ), movements as materialized (
    select o.product_id, n.normalizado as product_name, o.location, sum(o.qty) as qty
    from originais o left join nomes n on n.nome=o.product_name
    group by o.product_id,n.normalizado,o.location
  )
  select
    ap.id,$body$);
  if strpos(f,'nomes as materialized')=0 then raise exception 'Estrutura do cálculo de estoque mudou.'; end if;
  execute replace(f,'set quantidade = excluded.quantidade;',
    'set quantidade = excluded.quantidade where cimento_core.estoque_saldos.quantidade is distinct from excluded.quantidade;');
end $migration$;
