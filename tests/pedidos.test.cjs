const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");

const verificarPedidos = `
insert into auth.users values ('00000000-0000-0000-0000-000000000811','vendas@example.test');
select public.cimento_register_member('00000000-0000-0000-0000-000000000811',
  'vendas@example.test','Vendas','Administrador','{}');
insert into auth.users values ('00000000-0000-0000-0000-000000000812','fin@example.test');
select public.cimento_register_member('00000000-0000-0000-0000-000000000812',
  'fin@example.test','Caixa','Operador','{"financeiro":true}');
insert into cimento_core.contas_financeiras(codigo_legado,nome,saldo) values ('C1','Caixa',0);
insert into cimento_core.produtos(codigo_legado,nome,nome_normalizado) values ('P1','Cimento','cimento');
insert into cimento_core.clientes(chave_legado,documento,nome,nome_normalizado)
  values ('doc:12345678901','12345678901','Exemplo','exemplo');
set role authenticated;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000811';
do $teste$
declare
  rev bigint := (public.cimento_load()->>'revision')::bigint;
  venda jsonb := '{"orders":{"upserts":[{"id":"PV-01","date":"2026-12-31","customer":"Exemplo",
    "customerDoc":"12345678901","payment":"Boleto","paymentTerm":"0/15/30","salesperson":"Vendas",
    "stockPosted":false,"deliveryStatus":"Pedido","stockLocation":"Divinopolis",
    "sellerName":"Outra pessoa","items":[{"productId":"P1","product":"Cimento","qty":2,"price":50}] }]}}';
  estado jsonb;
  retorno jsonb;
  pedido jsonb;
  parcelas jsonb;
  invalido jsonb;
begin
  retorno := public.cimento_api_save(rev,venda,'emissao-sem-previa-01');
  assert (public.cimento_api_save(rev,venda,'emissao-sem-previa-01')->>'idempotentReplay')::boolean;
  assert retorno->'changedKeys' ? 'receivables';
  rev := (retorno->>'revision')::bigint;
  estado := public.cimento_load()->'state';
  pedido := estado->'orders'->0;
  parcelas := estado->'receivables';
  assert (pedido->>'value')::numeric=100 and (pedido->>'qty')::numeric=2;
  assert jsonb_array_length(public.cimento_ler_modulo(array['orders'],0,50,'2026-12-31','logistica:2026-12-31')->'state'->'orders')=1;
  assert public.cimento_ler_modulo(array['orders'],0,50,'2027-01-01','logistica:2027-01-02')->'state'->'orders'='[]';
  assert pedido->>'sellerName'='Vendas';
  assert jsonb_array_length(parcelas)=3;
  assert parcelas @> '[{"id":"PV-01-P1","value":33.33,"due":"2026-12-31"},
                       {"id":"PV-01-P2","value":33.33,"due":"2027-01-15"},
                       {"id":"PV-01-P3","value":33.34,"due":"2027-01-30"}]';
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000812',true);
  begin
    perform public.cimento_save(rev,jsonb_build_object('orders',jsonb_build_object('upserts',
      jsonb_build_array(pedido || '{"deliveryStatus":"Entregue","stockPosted":true}'))));
    assert false, 'O financeiro confirmou uma entrega.';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000811',true);
  foreach invalido in array array[
    '{"orders":[]}'::jsonb,
    '{"orders":[],"deletedOrders":[{"orderId":"PV-01","reason":"  "}]}'::jsonb,
    '{"receivables":[]}'::jsonb,
    jsonb_build_object('receivables',jsonb_set(parcelas,'{0,value}','1')),
    jsonb_build_object('orders',jsonb_build_array(pedido||'{"value":99}')),
    jsonb_build_object('orders',jsonb_build_array(pedido||'{"status":"Recebido"}'))
  ] loop
    begin
      perform public.cimento_save(rev,invalido);
      assert false, 'Gravação indevida: '||invalido::text;
    exception when raise_exception then null;
    end;
    assert (public.cimento_load()->>'revision')::bigint=rev;
  end loop;
  rev := public.cimento_save(rev,jsonb_build_object('orders',jsonb_build_object('upserts',
    jsonb_build_array(pedido || '{"paymentTerm":"10/20"}'))));
  parcelas := public.cimento_load()->'state'->'receivables';
  assert jsonb_array_length(parcelas)=2;
  assert parcelas @> '[{"value":50,"due":"2027-01-10"},{"value":50,"due":"2027-01-20"}]';
  rev := (public.cimento_movimentar_recebivel(rev,'pagar-pedido','receber',
    'PV-01-P1',10,'2026-12-31','C1')->>'revision')::bigint;
  begin
    perform public.cimento_save(rev,jsonb_build_object('orders',jsonb_build_object('upserts',
      jsonb_build_array(pedido || '{"paymentTerm":"30"}'))));
    assert false, 'Pedido com baixa parcial foi reemitido.';
  exception when raise_exception then null;
  end;
  -- Contato não é uma reemissão da venda. O pagamento e as parcelas são preservados.
  rev := public.cimento_save(rev,'{"customers":{"upserts":[{"document":"12345678901","name":"Novo nome","address":"Rua A","phone":"12345"}]}}');
  estado := public.cimento_load()->'state';
  assert estado->'orders' @> '[{"id":"PV-01","customer":"Novo nome","address":"Rua A"}]';
  assert estado->'receivables' @> '[{"id":"PV-01-P1","customer":"Novo nome","paidValue":10}]';
  pedido := estado->'orders'->0;
  rev := (public.cimento_movimentar_recebivel(rev,'estornar-pedido','estornar',
    'PV-01-P1')->>'revision')::bigint;
  rev := public.cimento_save(rev,jsonb_build_object('orders',jsonb_build_object('upserts',
    jsonb_build_array(pedido || '{"paymentTerm":"30"}'))));
  assert public.cimento_load()->'state'->'receivables' @> '[{"value":100,"due":"2027-01-30"}]';
  rev := public.cimento_save(rev,'{"orders":[],"deletedOrders":[{"orderId":"PV-01",
    "reason":"Solicitado pelo cliente","deletedBy":"Terceiro","value":10}]}');
  estado := public.cimento_load()->'state';
  assert estado->'orders'='[]' and estado->'receivables'='[]';
  assert estado->'deletedOrders' @> '[{"orderId":"PV-01","deletedBy":"Vendas","value":100}]';
  begin
    perform public.cimento_save(rev,venda);
    assert false, 'Número excluído foi reutilizado.';
  exception when raise_exception then null;
  end;
end $teste$;
reset role;
`;

test("pedido gera e reconcilia parcelas, bloqueia divergências e preserva autoria", async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  await db.admin.query(verificarPedidos);
});
