create or replace function cimento_core.preservar_historico(dados jsonb) returns void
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
  -- Entradas sem código só recebem vínculo com nome exato e histórico único.
  with unicos as (
    select nome,(array_agg(id))[1] id from cimento_core.produtos group by nome
    having count(*)=1 and bool_and(not ativo)
  )
  update cimento_core.entradas_estoque e set produto_id=u.id from unicos u
    where e.produto_id is null and e.produto_codigo_legado='' and e.produto_nome=u.nome;
end $hist$;

-- Substitui os contratos públicos usados por clientes anteriores por projeções do core.
-- A base nova não cria nem depende de tabelas de coleções.
do $retirar$
declare t text;
begin
  if to_regclass('cimento_migration.lotes') is null then return; end if;
  perform 1 from cimento_app.workspace where id for update;
  if not exists (
    select 1 from cimento_core.migracoes_relacionais_log l
    join cimento_app.workspace w on w.revision=l.workspace_revision
    where l.status in ('sucesso','parcial')
      and not exists (select from jsonb_array_elements(l.rejeitados) a
        where a->>'motivo' is distinct from 'Pagamento limitado ao valor da parcela')
      and jsonb_array_length(l.rejeitados)=(select count(*) from cimento_core.recebiveis where valor_pago_original is not null) and (l.resumo->>'integridade_ok')::boolean
      and l.sha256=(select encode(sha256(string_agg(dados,''::bytea order by parte)),'hex')
                    from cimento_migration.partes_core)
  ) then raise exception 'Falta uma carga conferida nesta revisão'; end if;
  if (select count(*) from cimento_migration.lotes)<>1 then
    raise exception 'Lotes adicionais exigem revisão antes de apagar a origem';
  end if;
  -- Entradas sem código só recebem vínculo com nome exato e histórico único.
  with unicos as (
    select nome,(array_agg(id))[1] id from cimento_core.produtos group by nome
    having count(*)=1 and bool_and(not ativo)
  )
  update cimento_core.entradas_estoque e set produto_id=u.id from unicos u
    where e.produto_id is null and e.produto_codigo_legado='' and e.produto_nome=u.nome;
  if exists (select 1 from cimento_core.pedidos where cliente_id is null)
    or exists (select 1 from cimento_core.pedido_itens where produto_id is null)
    or exists (select 1 from cimento_core.recebiveis where pedido_id is null)
    or exists (select 1 from cimento_core.entradas_estoque where produto_id is null)
    or exists (select 1 from cimento_core.movimentacoes_estoque where produto_id is null)
    then raise exception 'Vínculos pendentes antes da limpeza'; end if;
  drop function if exists public.cimento_load(bigint);
  drop function if exists public.cimento_save(bigint,jsonb);
  drop function if exists cimento_app.cimento_load(bigint);
  drop function if exists cimento_app.cimento_save(bigint,jsonb);
  foreach t in array array['clientes','produtos','pedidos','entradas_estoque','movimentacoes',
    'notas_fiscais','recebiveis','contas_financeiras','fretes','motoristas','vendedores',
    'cidades_vendedores','formas_pagamento','prazos_pagamento','regras_pagamento'] loop
    execute format('drop table cimento_app.%I',t);
  end loop;
  alter table cimento_app.workspace drop column source_batch, drop column extra;
  drop function cimento_migration.import_firestore_snapshot(text,jsonb);
  drop function cimento_migration.verify_firestore_snapshot(bigint);
  drop function cimento_migration.snapshot_counts(jsonb);
  drop function cimento_migration.snapshot_domains();
  drop function cimento_migration.snapshot_utf16_length(text);
  drop table cimento_migration.lotes, cimento_migration.partes_core;
  drop schema cimento_migration;
end $retirar$;

create function public.cimento_load(p_known_revision bigint default null) returns jsonb
language sql security invoker set search_path='' as $load$
  select cimento_app.cimento_api_load(p_known_revision)
$load$;
create function public.cimento_save(p_expected_revision bigint,p_changes jsonb) returns bigint
language sql security invoker set search_path='' as $save$
  select (cimento_app.cimento_api_save(p_expected_revision,p_changes,null)->>'revision')::bigint
$save$;
revoke all on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb) from public,anon,service_role;
grant execute on function public.cimento_load(bigint),public.cimento_save(bigint,jsonb) to authenticated;
