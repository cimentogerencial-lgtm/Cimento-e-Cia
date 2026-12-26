-- A mesma autorização vale para as RPCs públicas e para o Express.
-- Os vínculos entre telas (por exemplo, vendas e estoque) também são explícitos.
create function cimento_app.pode_consultar(m cimento_app.members, chave text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(m.administrator, false) or exists (
    select 1
    from (values
      ('dashboard', 'dashboard'),
      ('clientes', 'customers deletedCustomerKeys orders receivables salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates'),
      ('financeiro', 'financePage financialAccounts salespeople paymentMethods receivables orders recebiveis_resumo'),
      ('pedidos', 'orderPage lastPrice customers orders receivables deletedCustomerKeys deletedOrders reusableOrderIds salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements notes'),
      ('estoque', 'customers orders receivables deletedCustomerKeys deletedOrders reusableOrderIds salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements notes saldos_estoque'),
      ('produtos', 'orders stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements saldos_estoque'),
      ('logistica', 'drivers orders stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements'),
      ('notas', 'notes drivers orders stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements'),
      ('fretes', 'orders customers sellerCities stockEntries freightRates freightTypes salespeople'),
      ('relatorios', 'orders stock salespeople customers sellerCities freightRates pedidos_relatorio media_ponderada_vendas saldos_estoque'),
      ('configuracoes', 'customers orders receivables deletedCustomerKeys deletedOrders reusableOrderIds salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements notes financialAccounts deletedPaymentRuleKeys deletedSellerCityKeys dashboardLockOverrides')
    ) as acessos(modulo, chaves)
    where m.permissions -> modulo = 'true'::jsonb
      and chave = any(string_to_array(chaves, ' '))
  )
$$;

revoke all on function cimento_app.pode_consultar(cimento_app.members, text) from public, anon, authenticated;
grant execute on function cimento_app.pode_consultar(cimento_app.members, text) to cimento_api;

-- Preservar a implementação das projeções já migradas. Interromper a migration
-- se o contrato esperado tiver mudado, sem deixar uma proteção parcial.
do $migration$
declare
  original text;
  novo text;
begin
  original := pg_get_functiondef('cimento_app.ler_modulo(text[],integer,integer,date,text)'::regprocedure);
  novo := replace(original, 'foreach k in array p_chaves loop', $sql$
    if exists (
      select 1 from unnest(p_chaves) c
      where c is null or not cimento_app.pode_consultar(membro, c)
    ) then
      raise insufficient_privilege using message = 'Sem acesso a esta consulta.';
    end if;
    if cardinality(p_chaves) <> (select count(distinct c) from unnest(p_chaves) c) then
      raise sqlstate '22023' using message = 'Consulta repetida.';
    end if;
    foreach k in array p_chaves loop$sql$);
  if original = novo then raise exception 'Contrato de ler_modulo alterado'; end if;
  execute novo;

  original := pg_get_functiondef('cimento_app.cimento_api_load(bigint)'::regprocedure);
  novo := replace(original, 'foreach v_key in array v_core_keys loop', $sql$
    foreach v_key in array v_core_keys loop
      continue when not cimento_app.pode_consultar(v_member, v_key);$sql$);
  if original = novo then raise exception 'Contrato de cimento_api_load alterado'; end if;
  novo := replace(novo, 'if found and jsonb_typeof(v_cfg.metadados_legado)',
    'if v_member.administrator and found and jsonb_typeof(v_cfg.metadados_legado)');
  if strpos(novo, 'v_member.administrator and found') = 0 then raise exception 'Metadados inesperados'; end if;
  execute novo;

  original := pg_get_functiondef('cimento_app.cimento_api_query(text,jsonb)'::regprocedure);
  novo := replace(original, 'perform cimento_app.require_member();', $sql$
    if not cimento_app.pode_consultar(cimento_app.require_member(), p_resource) then
      raise insufficient_privilege using message = 'Sem acesso ao relatório solicitado.';
    end if;$sql$);
  if original = novo then raise exception 'Contrato de cimento_api_query alterado'; end if;
  execute novo;
end $migration$;
