alter table cimento_core.recebiveis add column valor_pago_original numeric(12,2);
-- Mantém cadastros desativados para o histórico. Não amplia o catálogo nem o saldo.
create function cimento_core.preservar_historico(dados jsonb) returns void
language plpgsql security invoker set search_path='' as $hist$
begin
  -- A parcela mantém seu limite operacional e o valor pago bruto fica auditável.
  update cimento_core.recebiveis r set valor_pago_original=cimento_core.legacy_receivable_paid(x)
    from jsonb_array_elements(dados->'receivables') x
    where r.codigo_legado=btrim(x->>'id') and cimento_core.legacy_receivable_paid(x)>r.valor;

  -- Referências históricas de clientes consolidados ficam fora do catálogo.
  insert into cimento_core.vendedores(nome,nome_normalizado,em_catalogo)
    select distinct btrim(x->>'salesperson'),cimento_core.normalize_key(x->>'salesperson'),false
      from jsonb_array_elements(dados->'customers') x
      where cimento_core.normalize_key(x->>'salesperson') not in ('','nao informado')
    on conflict do nothing;
  insert into cimento_core.formas_pagamento(nome,nome_normalizado,em_catalogo)
    select distinct btrim(x->>'payment'),cimento_core.normalize_key(x->>'payment'),false
      from jsonb_array_elements(dados->'customers') x where cimento_core.normalize_key(x->>'payment')<>''
    on conflict do nothing;
  insert into cimento_core.prazos_pagamento(descricao,descricao_normalizada,em_catalogo)
    select distinct btrim(x->>'paymentTerm'),cimento_core.normalize_key(x->>'paymentTerm'),false
      from jsonb_array_elements(dados->'customers') x where cimento_core.normalize_key(x->>'paymentTerm')<>''
    on conflict do nothing;

  insert into cimento_core.clientes(chave_legado,documento,nome,nome_normalizado,ativo)
    select case when doc<>'' then 'doc:'||doc else 'nome:'||cimento_core.normalize_key(nome) end,
      doc,nome,cimento_core.normalize_key(nome),false
    from (
      select cimento_core.clean_digits(x->>'document') doc,btrim(x->>'name') nome
      from jsonb_array_elements(dados->'customers') x
      where cimento_core.legacy_customer_deleted(x,jsonb_build_object('deletedCustomerKeys',
        (select dados->'deletedCustomerKeys')))
    ) c where nome<>'' on conflict do nothing;

  insert into cimento_core.produtos(codigo_legado,nome,nome_normalizado,fabrica,ativo)
    select btrim(x->>'id'),btrim(x->>'product'),cimento_core.normalize_key(x->>'product'),
      coalesce(x->>'factory',''),false
    from jsonb_array_elements(dados->'stock') x
    where btrim(x->>'id')<>'' and btrim(x->>'product')<>'' and cimento_core.legacy_product_deleted(x,dados)
    on conflict do nothing;

  -- Não aproximar nomes, pesos ou marcas. Identificadores explícitos têm prioridade.
  insert into cimento_core.produtos(codigo_legado,nome,nome_normalizado,ativo)
    select distinct on (produto_codigo_legado) produto_codigo_legado,produto_nome,
      cimento_core.normalize_key(produto_nome),false
    from cimento_core.entradas_estoque
    where produto_id is null and produto_codigo_legado<>'' and produto_nome<>''
    order by produto_codigo_legado,ordem_legado on conflict do nothing;
  update cimento_core.entradas_estoque e set produto_id=p.id from cimento_core.produtos p
    where e.produto_id is null and e.produto_codigo_legado=p.codigo_legado and not p.ativo;

  -- Um nome sem código é somente uma referência histórica, nunca um SKU ativo.
  insert into cimento_core.produtos(codigo_legado,nome,nome_normalizado,ativo)
    select distinct 'historico:'||m.produto_nome,m.produto_nome,
      cimento_core.normalize_key(m.produto_nome),false
    from cimento_core.movimentacoes_estoque m
    where m.produto_id is null and m.produto_nome<>'' and m.produto_codigo_legado=''
      and not exists(select from cimento_core.produtos p where p.nome=m.produto_nome)
    on conflict do nothing;
  with unicos as (
    select nome,(array_agg(id))[1] id from cimento_core.produtos group by nome
    having count(*)=1 and bool_and(not ativo)
  )
  update cimento_core.movimentacoes_estoque m set produto_id=u.id from unicos u
    where m.produto_id is null and m.produto_codigo_legado='' and m.produto_nome=u.nome;
end $hist$;
revoke all on function cimento_core.preservar_historico(jsonb) from public,anon,authenticated,service_role,cimento_api;

-- A substituição de uma coleção pela API não pode apagar o vínculo histórico.
create function cimento_core.manter_produto_historico() returns trigger
language plpgsql security invoker set search_path='' as $manter$
begin
  if new.produto_id is null then
    if new.produto_codigo_legado<>'' then
      select id into new.produto_id from cimento_core.produtos
        where not ativo and codigo_legado=new.produto_codigo_legado;
    elsif new.produto_nome<>'' then
      select (array_agg(id))[1] into new.produto_id from cimento_core.produtos
        where nome=new.produto_nome having count(*)=1 and bool_and(not ativo);
    end if;
  end if;
  return new;
end $manter$;
revoke all on function cimento_core.manter_produto_historico() from public,anon,authenticated,service_role;
create trigger vinculo_produto before insert or update on cimento_core.entradas_estoque
  for each row execute function cimento_core.manter_produto_historico();
create trigger vinculo_produto before insert or update on cimento_core.movimentacoes_estoque
  for each row execute function cimento_core.manter_produto_historico();
-- Carga única de um estado verificado. A origem não fica armazenada no banco.
create or replace function cimento_core.importar_firestore(p_texto text, p_sha256 text)
returns jsonb language plpgsql security invoker set search_path='' as $import$
declare
  dados jsonb;
  revisao bigint;
  resultado jsonb;
  chave text;
  ajustes jsonb;
begin
  if p_texto is null or encode(sha256(convert_to(p_texto,'UTF8')),'hex') is distinct from p_sha256 then
    raise exception 'Checksum inválido';
  end if;
  dados := p_texto::jsonb;
  foreach chave in array array['orders','customers','stock','stockEntries','notes','movements',
    'receivables','financialAccounts','freightRates','drivers','salespeople','sellerCities',
    'paymentMethods','paymentTerms','paymentRules'] loop
    if jsonb_typeof(dados->chave) is distinct from 'array' then
      raise exception 'Coleção ausente ou inválida %', chave;
    end if;
  end loop;
  select revision into strict revisao from cimento_app.workspace where id for update;
  if exists(select 1 from cimento_core.migracoes_relacionais_log where sha256=p_sha256) then
    resultado := cimento_core.validar_integridade_migracao(dados);
    if (resultado->>'integridade_ok')::boolean is not true then
      raise exception 'Integridade divergente. Reaplicação bloqueada.';
    end if;
    return resultado || (select jsonb_build_object('ja_importado',true,'status',status,
      'rejeitados_total',jsonb_array_length(rejeitados))
      from cimento_core.migracoes_relacionais_log where sha256=p_sha256);
  end if;
  if exists(select from cimento_core.configuracoes_operacionais where core_revision>0)
    or exists(select from cimento_core.pedidos) or exists(select from cimento_core.clientes)
    or exists(select from cimento_core.migracoes_relacionais_log) then
    raise exception 'Destino já populado. Use uma base relacional nova para outra origem.';
  end if;
  insert into cimento_app.perfis_importados(usuario,nome,email,perfil,permissoes,atualizado_em)
    select x->>'user',x->>'name',x->>'email',x->>'role',coalesce(x->'permissions','{}'),x->>'updatedAt'
    from jsonb_array_elements(dados->'usersConfig') x;
  dados := dados - 'usersConfig';
  update cimento_app.workspace set revision=revision+1,key_revisions='{}',updated_at=now()
    where id returning revision into revisao;
  perform set_config('cimento.importacao','on',true);
  perform cimento_core.aplicar_estado_relacional(dados,null,revisao);
  perform set_config('cimento.importacao','off',true);
  perform cimento_core.preservar_historico(dados);
  select coalesce(jsonb_agg(jsonb_build_object('dominio',dominio,'ordinal',pos,'motivo',motivo)),'[]')
  into ajustes from (
    select 'customers' dominio,ord-1 pos,'Cliente sem nome nem documento' motivo
      from jsonb_array_elements(dados->'customers') with ordinality a(x,ord)
      where btrim(coalesce(x->>'name',''))='' and cimento_core.clean_digits(x->>'document')=''
    union all
    select 'receivables',ord-1,'Pagamento limitado ao valor da parcela'
      from jsonb_array_elements(dados->'receivables') with ordinality a(x,ord)
      where cimento_core.legacy_receivable_paid(x)>greatest(0,round(cimento_core.safe_numeric(x->>'value',0),2))
  ) avisos;
  resultado := cimento_core.validar_integridade_migracao(dados);
  if (resultado->>'integridade_ok')::boolean is not true then
    raise exception 'Divergência na carga' using detail=resultado::text;
  end if;
  resultado := resultado || jsonb_build_object('status',case when ajustes='[]' then 'sucesso' else 'parcial' end,
    'rejeitados_total',jsonb_array_length(ajustes));
  insert into cimento_core.migracoes_relacionais_log(origem,sha256,workspace_revision,status,resumo,rejeitados)
    values('firestore',p_sha256,revisao,resultado->>'status',resultado,ajustes);
  return resultado;
end $import$;
revoke all on function cimento_core.importar_firestore(text,text) from public,anon,authenticated,service_role,cimento_api;
-- Corrige também uma carga já conferida antes da desativação das coleções.
do $atualizar$
declare dados jsonb; relatorio jsonb; digest text;
begin
  if to_regclass('cimento_migration.partes_core') is null then return; end if;
  select convert_from(string_agg(dados_raw,''::bytea order by parte),'UTF8')::jsonb,
    encode(sha256(string_agg(dados_raw,''::bytea order by parte)),'hex')
    into dados,digest from cimento_migration.partes_core as p(parte,dados_raw);
  if not exists (select 1 from cimento_core.migracoes_relacionais_log where sha256=digest) then
    raise exception 'Carga sem conferência';
  end if;
  perform cimento_core.preservar_historico(dados);
  relatorio := cimento_core.validar_integridade_migracao(dados);
  if (relatorio->>'integridade_ok')::boolean is not true then raise exception 'Divergência após vincular histórico'; end if;
  update cimento_core.migracoes_relacionais_log set
    resumo=relatorio || jsonb_build_object('rejeitados_total',jsonb_array_length(avisos),'status',situacao),
    rejeitados=avisos,status=situacao
  from (
    select coalesce(jsonb_agg(jsonb_build_object('dominio','receivables','ordinal',ordem_legado,
      'motivo','Pagamento limitado ao valor da parcela')),'[]') avisos,
      case when count(*)=0 then 'sucesso' else 'parcial' end situacao
    from cimento_core.recebiveis where valor_pago_original is not null
  ) a where sha256=digest;
end $atualizar$;
