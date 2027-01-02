-- Calendário do painel. Conta a partir do dia seguinte, inclusive a data de hoje.
create function cimento_core.painel_dia_util(dia date) returns boolean
language plpgsql immutable strict set search_path = '' as $$
declare
  -- Cálculo gregoriano da Páscoa para a Sexta-feira da Paixão.
  ano int := extract(year from dia);
  a int := ano % 19;
  b int := ano / 100;
  c int := ano % 100;
  h int := (19*a + b - b/4 - (b - (b+8)/25 + 1)/3 + 15) % 30;
  l int := (32 + 2*(b%4) + 2*(c/4) - h - c%4) % 7;
  base int := h + l - 7*((a + 11*h + 22*l)/451) + 114;
begin
  return extract(isodow from dia) <= 5 and dia <> make_date(ano, base/31, base%31+1) - 2
    and (100*extract(month from dia) + extract(day from dia)) not in
      (101,421,501,907,1012,1102,1115,1120,1225);
end $$;

create function cimento_core.painel_travado(dia date, travas jsonb,
  hoje date default (statement_timestamp() at time zone 'America/Sao_Paulo')::date) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  manual jsonb := travas -> to_char(dia, 'YYYY-MM-DD');
  uteis int := 0;
begin
  if dia is null or not isfinite(dia) then return true; end if;
  if jsonb_typeof(manual) = 'boolean' then return manual::boolean; end if;
  while dia < hoje loop
    dia := dia + 1;
    if cimento_core.painel_dia_util(dia) then uteis := uteis + 1; end if;
    if uteis >= 2 then return true; end if;
  end loop;
  return false;
end $$;

-- O relógio do servidor determina a trava exibida na consulta da data.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_core.painel_resumo(date)'::regprocedure);
  alvo text := $sql$'day',dia,$sql$;
begin
  if strpos(corpo,alvo)=0 then raise exception 'Contrato do painel alterado.'; end if;
  execute replace(corpo,alvo,alvo || $sql$ 'locked',cimento_core.painel_travado(dia,
    (select travas_dashboard from cimento_core.configuracoes_operacionais where id)), $sql$);
end $migration$;

-- As configurações já exigem o perfil correspondente. Validar antes que o
-- importador compatível possa converter um tipo inválido em um mapa vazio.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  entrada text := 'v_member := cimento_app.require_member();';
begin
  if strpos(corpo, entrada) = 0 then raise exception 'Contrato de gravação alterado.'; end if;
  execute replace(corpo, entrada, entrada || $sql$
    perform set_config('cimento.painel', 'inativo', true);
    if p_changes ? 'dashboardLockOverrides' then
      if jsonb_typeof(p_changes->'dashboardLockOverrides') is distinct from 'object' then
        raise sqlstate '22023' using message = 'Informe um mapa de travas do painel.';
      end if;
      if exists (
        select from jsonb_each(p_changes->'dashboardLockOverrides')
        where jsonb_typeof(value) <> 'boolean' or key !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          or cimento_core.safe_date(key) is null
      ) then raise sqlstate '22023' using message = 'Data ou trava do painel inválida.'; end if;
    end if;$sql$);
end $migration$;

-- Tanto upserts quanto substituições de coleção passam aqui. AFTER diferencia
-- a inclusão efetiva do ramo UPDATE de INSERT ON CONFLICT. A importação
-- administrativa continua podendo restaurar as posições históricas.
create function cimento_core.proteger_painel() returns trigger
language plpgsql set search_path = '' as $$
declare
  data_antiga text;
  data_nova text;
  pos_antiga text;
  pos_nova text;
  origem date;
  destino date;
  travas jsonb;
begin
  if current_user <> 'cimento_api' or current_setting('cimento.painel',true) = 'ativo' then
    return null;
  end if;
  if tg_table_name = 'pedidos' then
    data_nova := new.data_painel::text;
    pos_nova := new.slot_carga_diaria;
    if tg_op = 'UPDATE' then
      data_antiga := old.data_painel::text;
      pos_antiga := old.slot_carga_diaria;
      if not old.carga_direta and old.motorista_nome <> '' and old.unidade_estoque_id is not null then
        origem := coalesce(old.data_painel,old.previsao_entrega,old.data_pedido);
        destino := coalesce(new.data_painel,new.previsao_entrega,new.data_pedido);
      end if;
    end if;
  else
    data_nova := new.atributos_extras->>'panelDate';
    pos_nova := new.atributos_extras->>'dailyLoadSlot';
    if tg_op = 'UPDATE' then
      data_antiga := old.atributos_extras->>'panelDate';
      pos_antiga := old.atributos_extras->>'dailyLoadSlot';
      if old.numero_nota not in ('','CADASTRO') and old.numero_nota !~ '^(AJ|MAN|TR)-' then
        origem := coalesce(cimento_core.safe_date(data_antiga),old.data_entrada);
        destino := coalesce(cimento_core.safe_date(data_nova),new.data_entrada);
      end if;
    end if;
  end if;
  if (nullif(data_nova,''),nullif(pos_nova,'')) is distinct from
     (nullif(data_antiga,''),nullif(pos_antiga,'')) then
    raise exception 'Use o painel de cargas para alterar a data ou a posição.';
  end if;
  -- Sem data explícita, corrigir uma previsão/entrada também desloca o cartão.
  if origem is distinct from destino then
    select travas_dashboard into travas from cimento_core.configuracoes_operacionais where id;
    if cimento_core.painel_travado(origem,travas) or cimento_core.painel_travado(destino,travas) then
      raise exception 'Painel travado na origem ou no destino.';
    end if;
  end if;
  return null;
end $$;
create trigger proteger_painel after insert or update on cimento_core.pedidos
  for each row execute function cimento_core.proteger_painel();
create trigger proteger_painel after insert or update on cimento_core.entradas_estoque
  for each row execute function cimento_core.proteger_painel();

-- Mesma identidade de cartão que dailyLoadGroupId, sem depender de delimitadores.
create function cimento_core.painel_texto(valor text) returns text
language sql immutable set search_path = '' as $$
  select lower(btrim(regexp_replace(normalize(valor,NFD), U&'[\0300-\036f]', '', 'g')))
$$;
create function cimento_core.painel_motorista(valor text) returns text
language sql immutable set search_path = '' as $$
  select cimento_core.painel_texto(regexp_replace(regexp_replace(regexp_replace(
    valor, '^(motorista|carregado por|quem carregou|condutor)\s*[:-]?\s*','','i'),
    '\m[0-9]{1,2}[/-][0-9]{1,2}([/-][0-9]{2,4})?\M','','g'),'\s+',' ','g'))
$$;

create view cimento_core.cargas_painel with (security_invoker = true) as
  select 'entry'::text tipo, e.codigo_legado codigo,
    coalesce(nullif(e.atributos_extras->>'panelDate',''),e.data_entrada::text) dia,
    nullif(e.atributos_extras->>'dailyLoadSlot','') posicao,
    array['entry',e.numero_nota,cimento_core.painel_texto(e.fornecedor),
      coalesce(substring(e.pedido_fabrica from '[0-9]{3,}'),cimento_core.painel_texto(e.pedido_fabrica)),
      cimento_core.painel_motorista(e.motorista_nome)] grupo
  from cimento_core.entradas_estoque e
  where e.numero_nota not in ('','CADASTRO') and e.numero_nota !~ '^(AJ|MAN|TR)-'
  union all
  select 'order', p.codigo, coalesce(p.data_painel,p.previsao_entrega,p.data_pedido)::text,
    nullif(p.slot_carga_diaria,''),array['order',p.codigo]
  from cimento_core.pedidos p
  join cimento_core.unidades_estoque u on u.id=p.unidade_estoque_id
  where not p.carga_direta and u.codigo in ('Arcos','Divinopolis')
    and cimento_core.painel_motorista(p.motorista_nome) <> '';
revoke all on cimento_core.cargas_painel from public, anon, authenticated, service_role;
grant select on cimento_core.cargas_painel to cimento_api;

-- Uma única política de UPDATE por tabela, mantendo a condição operacional.
-- O escopo adicional dura só durante o UPDATE da RPC de movimentação.
do $migration$
declare tabela text;
  regra text := $sql$(select cimento_app.rls_allowed('write','operacional')) or
    (select current_setting('cimento.painel',true))='ativo'$sql$;
begin
  foreach tabela in array array['pedidos','entradas_estoque'] loop
    execute format('alter policy rls_update on cimento_core.%I using (%s) with check (%s)',tabela,regra,regra);
  end loop;
end $migration$;

create function cimento_app.mover_carga(
  p_expected_revision bigint, p_idempotency_key text, p_movimentos jsonb
) returns jsonb
language plpgsql security definer set search_path = '' set datestyle = 'ISO, YMD' as $$
declare
  membro cimento_app.members := cimento_app.require_member();
  revisao bigint;
  assinatura text;
  cache jsonb;
  primeiro jsonb;
  ids text[];
  carga cimento_core.cargas_painel;
  destino date;
  nova_posicao text;
  anterior text;
  travas jsonb;
  deslocado text[];
  alteradas integer;
  chaves jsonb := '{}';
begin
  if not membro.administrator and not coalesce(membro.permissions @> '{"dashboard":true}',false) then
    raise insufficient_privilege using message = 'Sem acesso ao painel de cargas.';
  end if;
  if p_expected_revision is null or p_expected_revision < 0
     or length(btrim(coalesce(p_idempotency_key,''))) not between 1 and 128
     or jsonb_typeof(p_movimentos) is distinct from 'array' then
    raise sqlstate '22023' using message = 'Informe revisão, chave de idempotência e movimentos.';
  end if;
  if jsonb_array_length(p_movimentos) not between 1 and 500 then
    raise sqlstate '22023' using message = 'Informe entre 1 e 500 itens de um único cartão.';
  end if;
  primeiro := p_movimentos->0;
  if exists (
    select from jsonb_array_elements(p_movimentos) m
    where jsonb_typeof(m) <> 'object' or not m ?& array['kind','id','day','slot']
      or m - array['kind','id','day','slot'] <> '{}'
      or coalesce(m->>'kind','') not in ('entry','order')
      or jsonb_typeof(m->'id') <> 'string' or btrim(m->>'id') = ''
      or m-'id' <> primeiro-'id'
  ) then raise sqlstate '22023' using message = 'Movimento de carga inválido.'; end if;
  destino := cimento_core.safe_date(primeiro->>'day');
  nova_posicao := primeiro->>'slot';
  if destino is null or destino::text <> primeiro->>'day' or not isfinite(destino)
     or primeiro->>'day' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or (nova_posicao is not null and (jsonb_typeof(primeiro->'slot') <> 'number'
       or nova_posicao !~ '^([0-9]|1[0-9]|2[0-3])$')) then
    raise sqlstate '22023' using message = 'Informe data válida e posição entre 0 e 23 ou vazia.';
  end if;
  select array_agg(m->>'id' order by m->>'id') into ids from jsonb_array_elements(p_movimentos) m;

  select revision into strict revisao from cimento_app.workspace where id for update;
  assinatura := md5(jsonb_build_array('painel',p_movimentos)::text);
  cache := cimento_core.api_gerenciar_idempotencia('check',p_idempotency_key,assinatura);
  if (cache->>'hit')::boolean then
    return jsonb_build_object('revision',(cache->>'revision')::bigint,'idempotentReplay',true);
  end if;
  if revisao <> p_expected_revision then
    raise sqlstate '40001' using message = 'Os dados mudaram. Atualize o painel antes de continuar.';
  end if;

  select * into carga from cimento_core.cargas_painel
    where tipo=primeiro->>'kind' and codigo=primeiro->>'id';
  if not found or carga.dia is null then raise exception 'Carga indisponível no painel.'; end if;
  select travas_dashboard into strict travas from cimento_core.configuracoes_operacionais where id;
  if cimento_core.painel_travado(cimento_core.safe_date(carga.dia),travas)
     or cimento_core.painel_travado(destino,travas) then
    raise exception 'Painel travado na origem ou no destino.';
  end if;
  if destino::text <> carga.dia and nova_posicao is not null then
    raise exception 'A mudança de dia deve liberar a posição anterior.';
  end if;

  -- Nunca juntar linhas de outra nota ou mover só uma parte da carga.
  select min(c.posicao) into anterior from cimento_core.cargas_painel c
    where c.dia=carga.dia and c.grupo=carga.grupo
    having array_agg(c.codigo order by c.codigo)=ids and count(distinct c.posicao)<=1;
  if not found then raise exception 'Confira os itens e posições do cartão antes de mover.'; end if;
  if anterior is not null and anterior !~ '^([0-9]|1[0-9]|2[0-3])$' then
    raise exception 'Posição anterior inválida.';
  end if;

  -- A ordem e o destino do cartão deslocado vêm do banco. Uma posição
  -- automática (sem valor persistido) volta à distribuição automática.
  if nova_posicao is not null then
    select c.grupo into deslocado from cimento_core.cargas_painel c
      where c.dia=carga.dia and c.posicao=nova_posicao and c.grupo<>carga.grupo limit 1;
    if deslocado is not null and exists (
      select from cimento_core.cargas_painel c where c.dia=carga.dia and (
        (c.posicao in (anterior,nova_posicao) and c.grupo<>carga.grupo and c.grupo<>deslocado)
        or (c.grupo=deslocado and c.posicao<>nova_posicao))
    ) then raise exception 'Há posições conflitantes no painel.'; end if;
  end if;

  revisao := revisao + 1;
  perform set_config('cimento.painel','ativo',true);
  if carga.tipo='entry' or deslocado[1]='entry' then
    update cimento_core.entradas_estoque e
      set atributos_extras=e.atributos_extras || jsonb_build_object(
        'panelDate',destino,'dailyLoadSlot',coalesce(
          to_jsonb((case when c.grupo=carga.grupo then nova_posicao else anterior end)::int),'""'::jsonb))
      from cimento_core.cargas_painel c
      where c.tipo='entry' and e.codigo_legado=c.codigo and c.dia=carga.dia
        and (c.grupo=carga.grupo or c.grupo=deslocado);
    get diagnostics alteradas = row_count;
    if alteradas=0 then raise exception 'A entrada não pôde ser movimentada.'; end if;
    chaves := jsonb_build_object('stockEntries',revisao);
  end if;
  if carga.tipo='order' or deslocado[1]='order' then
    update cimento_core.pedidos p
      set data_painel=destino,
          slot_carga_diaria=coalesce(case when p.codigo=carga.codigo and carga.tipo='order'
                                        then nova_posicao else anterior end,'')
      where (carga.tipo='order' and p.codigo=carga.codigo) or (deslocado[1]='order' and p.codigo=deslocado[2]);
    get diagnostics alteradas = row_count;
    if alteradas=0 then raise exception 'O pedido não pôde ser movimentado.'; end if;
    chaves := chaves || jsonb_build_object('orders',revisao);
  end if;
  perform set_config('cimento.painel','inativo',true);
  update cimento_app.workspace set revision=revisao, updated_at=clock_timestamp(),
    key_revisions=key_revisions || chaves where id;
  perform cimento_core.api_gerenciar_idempotencia('store',p_idempotency_key,assinatura,revisao);
  return jsonb_build_object('revision',revisao,'idempotentReplay',false);
end $$;

create function public.cimento_mover_carga(
  p_expected_revision bigint, p_idempotency_key text, p_movimentos jsonb
) returns jsonb
language sql security invoker set search_path = '' as $$
  select cimento_app.mover_carga(p_expected_revision,p_idempotency_key,p_movimentos)
$$;

grant create on schema cimento_app to cimento_api;
alter function cimento_app.mover_carga(bigint,text,jsonb) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;
revoke all on function cimento_core.painel_dia_util(date), cimento_core.painel_travado(date,jsonb,date),
  cimento_core.painel_texto(text), cimento_core.painel_motorista(text), cimento_core.proteger_painel()
  from public, anon, authenticated, service_role;
grant execute on function cimento_core.painel_dia_util(date), cimento_core.painel_travado(date,jsonb,date),
  cimento_core.painel_texto(text), cimento_core.painel_motorista(text) to cimento_api;
revoke all on function cimento_app.mover_carga(bigint,text,jsonb),public.cimento_mover_carga(bigint,text,jsonb)
  from public, anon, service_role;
grant execute on function cimento_app.mover_carga(bigint,text,jsonb),public.cimento_mover_carga(bigint,text,jsonb)
  to authenticated;
