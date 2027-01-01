-- Uma baixa afeta título, conta e pedido sob a mesma revisão das demais telas.
-- A importação administrativa continua apta a restaurar saldos históricos.
create function cimento_core.proteger_recebimento() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> 'cimento_api' or current_setting('cimento.baixa', true) = 'ativa' then
    return null;
  end if;

  if tg_op = 'DELETE' then
    if old.valor_pago > 0 or old.status in ('Parcial', 'Recebido') then
      raise exception 'Estorne o recebimento antes de excluir a parcela.';
    end if;
  elsif tg_op = 'INSERT' then
    if new.valor_pago <> 0 or new.status in ('Parcial', 'Recebido')
       or new.data_pagamento is not null or new.recebido_por <> ''
       or new.cancelado_em is not null or new.cancelado_por <> '' then
      raise exception 'Crie a parcela em aberto e registre o recebimento no financeiro.';
    end if;
  elsif (new.valor_pago, new.data_pagamento, new.recebido_por, new.cancelado_em, new.cancelado_por)
        is distinct from
        (old.valor_pago, old.data_pagamento, old.recebido_por, old.cancelado_em, old.cancelado_por)
     or ((new.status in ('Recebido', 'Parcial') or old.status in ('Recebido', 'Parcial')
          or old.valor_pago > 0) and
         (new.status, new.valor, new.pedido_id, new.pedido_codigo, new.parcela, new.conta_financeira_id)
         is distinct from
         (old.status, old.valor, old.pedido_id, old.pedido_codigo, old.parcela, old.conta_financeira_id)) then
    raise exception 'Use o financeiro para receber ou estornar a parcela.';
  end if;
  return null;
end $$;

create function cimento_core.proteger_saldo_conta() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> 'cimento_api' or current_setting('cimento.baixa', true) = 'ativa' then
    return null;
  end if;
  if (tg_op = 'INSERT' and new.saldo <> 0)
      or (tg_op = 'UPDATE' and new.saldo is distinct from old.saldo)
      or (tg_op = 'DELETE' and old.saldo <> 0) then
    raise exception 'O saldo só pode ser alterado por uma baixa ou um estorno.';
  end if;
  if tg_op = 'UPDATE' and old.ativo and not new.ativo and exists (
    select from cimento_core.recebiveis where conta_financeira_id = old.id
  ) then
    raise exception 'Esta conta já foi usada em uma baixa financeira.';
  end if;
  return null;
end $$;

-- AFTER distingue a inclusão efetiva do ramo UPDATE de um INSERT ON CONFLICT.
create trigger proteger_recebimento after insert or update or delete on cimento_core.recebiveis
  for each row execute function cimento_core.proteger_recebimento();
create trigger proteger_saldo_conta after insert or update or delete on cimento_core.contas_financeiras
  for each row execute function cimento_core.proteger_saldo_conta();
revoke all on function cimento_core.proteger_recebimento(), cimento_core.proteger_saldo_conta()
  from public, anon, authenticated, service_role;

-- Nenhuma gravação genérica pode herdar o contexto da operação financeira.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  entrada text := 'v_member := cimento_app.require_member();';
begin
  if strpos(corpo, entrada) = 0 then raise exception 'Contrato de gravação alterado.'; end if;
  execute replace(corpo, entrada, entrada || $sql$
    perform set_config('cimento.baixa', 'inativa', true);$sql$);
end $migration$;

create function cimento_app.movimentar_recebivel(
  p_expected_revision bigint, p_idempotency_key text, p_acao text, p_id text,
  p_valor numeric, p_data date, p_conta text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  membro cimento_app.members;
  titulo cimento_core.recebiveis;
  conta cimento_core.contas_financeiras;
  revisao bigint;
  assinatura text;
  repetida boolean;
  cache jsonb;
  operador text;
  movimento numeric;
  pago numeric;
  situacao text;
  agora timestamptz := date_trunc('milliseconds', clock_timestamp());
  chaves jsonb;
begin
  membro := cimento_app.require_member();
  if not membro.administrator and not coalesce(membro.permissions @> '{"financeiro":true}', false) then
    raise insufficient_privilege using message = 'Acesso ao financeiro não autorizado.';
  end if;
  if p_expected_revision is null or p_expected_revision < 0
     or length(btrim(coalesce(p_idempotency_key, ''))) not between 1 and 128
     or btrim(coalesce(p_id, '')) = '' or coalesce(p_acao, '') not in ('receber','estornar') then
    raise sqlstate '22023' using message = 'Informe operação, título, revisão e chave de idempotência.';
  end if;
  if p_acao = 'receber' then
    if p_valor is null or p_valor <= 0 or p_valor >= 10000000000 or p_valor <> round(p_valor, 2)
       or p_data is null or not isfinite(p_data) or btrim(coalesce(p_conta,'')) = '' then
      raise sqlstate '22023' using message = 'Informe conta, data e valor positivo em centavos.';
    end if;
  elsif p_valor is not null or p_data is not null or p_conta is not null then
    raise sqlstate '22023' using message = 'O estorno usa o total recebido e a conta da baixa.';
  end if;

  select revision into strict revisao from cimento_app.workspace where id for update;
  assinatura := md5(jsonb_build_array('financeiro', p_acao, p_id, p_valor, p_data, p_conta)::text);
  cache := cimento_core.api_gerenciar_idempotencia('check', p_idempotency_key, assinatura);
  repetida := (cache->>'hit')::boolean;
  if repetida and revisao <> (cache->>'revision')::bigint then
    -- Outra operação já mudou os dados. O cliente deve atualizar a página.
    return jsonb_build_object('revision', (cache->>'revision')::bigint, 'idempotentReplay', true);
  end if;
  if not repetida and revisao <> p_expected_revision then
    raise sqlstate '40001' using message = 'Os dados mudaram. Atualize o financeiro antes de continuar.';
  end if;

  select * into titulo from cimento_core.recebiveis where codigo_legado = p_id for update;
  if not found then raise exception 'Título não encontrado.'; end if;
  select * into conta from cimento_core.contas_financeiras
    where ativo and case when p_acao = 'estornar' then id = titulo.conta_financeira_id
                         else codigo_legado = p_conta end
    for update;
  if not found then raise exception 'Conta financeira não encontrada ou inativa.'; end if;

  if not repetida then
    if p_acao = 'receber' then
      if titulo.status not in ('Aberto', 'Parcial') or p_valor > titulo.valor - titulo.valor_pago then
        raise exception 'Valor da baixa superior ao saldo em aberto ou título encerrado.';
      end if;
      if titulo.valor_pago > 0 and titulo.conta_financeira_id is distinct from conta.id then
        raise exception 'A baixa parcial deve usar a mesma conta do recebimento anterior.';
      end if;
      movimento := p_valor;
    else
      if titulo.valor_pago <= 0 then raise exception 'O título não tem recebimento para estornar.'; end if;
      movimento := -titulo.valor_pago;
    end if;
    pago := titulo.valor_pago + movimento;
    operador := coalesce(nullif(btrim(membro.name), ''), membro.user_key);
    perform set_config('cimento.baixa', 'ativa', true);
    update cimento_core.contas_financeiras
      set saldo = saldo + movimento,
          atributos_extras = atributos_extras || jsonb_build_object('updatedAt', cimento_core.iso_origem(agora))
      where id = conta.id returning * into strict conta;
    update cimento_core.recebiveis
      set conta_financeira_id = conta.id,
          valor_pago = pago,
          status = case when pago = 0 then 'Aberto' when pago = valor then 'Recebido' else 'Parcial' end,
          data_pagamento = p_data,
          recebido_por = case when pago > 0 then operador else '' end,
          cancelado_por = case when pago = 0 then operador else '' end,
          cancelado_em = case when pago = 0 then agora end,
          atributos_extras = (atributos_extras - 'accountId' - 'cancelledAt')
                            || jsonb_build_object('updatedAt', cimento_core.iso_origem(agora))
      where id = titulo.id;
    perform set_config('cimento.baixa', 'inativa', true);

    -- Como na tela legada, o cabeçalho só é quitado após a última parcela.
    -- A consulta calcula o indicador parcial sobre todas as parcelas do pedido.
    if titulo.pedido_id is not null then
      update cimento_core.pedidos
        set status_financeiro = case when exists (
          select from cimento_core.recebiveis where pedido_id = titulo.pedido_id and status <> 'Recebido'
        ) then 'Aberto' else 'Recebido' end
        where id = titulo.pedido_id and status_financeiro <> 'Cancelado'
        returning status_financeiro into situacao;
      if not found then raise exception 'Pedido cancelado ou indisponível.'; end if;
    end if;
    revisao := revisao + 1;
    chaves := jsonb_build_object('financialAccounts', revisao, 'receivables', revisao);
    if situacao is not null then chaves := chaves || jsonb_build_object('orders', revisao); end if;
    update cimento_app.workspace
      set revision = revisao, updated_at = agora, key_revisions = key_revisions || chaves
      where id;
    perform cimento_core.api_gerenciar_idempotencia('store', p_idempotency_key, assinatura, revisao);
  else
    select status_financeiro into situacao from cimento_core.pedidos where id = titulo.pedido_id;
  end if;

  return jsonb_build_object(
    'revision', revisao, 'idempotentReplay', repetida,
    'receivable', cimento_core.projetar_pagina('receivables', 0, 1, array[p_id], null)->0,
    'account', conta.atributos_extras || jsonb_build_object(
      'id', conta.codigo_legado, 'name', conta.nome, 'balance', trim_scale(conta.saldo)),
    'origin', titulo.pedido_codigo, 'orderStatus', situacao
  );
end $$;

create function public.cimento_movimentar_recebivel(
  p_expected_revision bigint, p_idempotency_key text, p_acao text, p_id text,
  p_valor numeric default null, p_data date default null, p_conta text default null
) returns jsonb
language sql security invoker set search_path = '' as $$
  select cimento_app.movimentar_recebivel(
    p_expected_revision, p_idempotency_key, p_acao, p_id, p_valor, p_data, p_conta
  )
$$;

grant create on schema cimento_app to cimento_api;
alter function cimento_app.movimentar_recebivel(bigint,text,text,text,numeric,date,text) owner to cimento_api;
revoke create on schema cimento_app from cimento_api;
revoke all on function cimento_app.movimentar_recebivel(bigint,text,text,text,numeric,date,text),
  public.cimento_movimentar_recebivel(bigint,text,text,text,numeric,date,text)
  from public, anon, service_role;
grant execute on function cimento_app.movimentar_recebivel(bigint,text,text,text,numeric,date,text),
  public.cimento_movimentar_recebivel(bigint,text,text,text,numeric,date,text)
  to authenticated;
