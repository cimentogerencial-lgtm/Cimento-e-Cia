const { readFile } = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");

test("recebimento atômico, saldo da conta, estorno e bloqueio de gravação avulsa", async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const { admin } = db;
  await admin.query(`
    insert into auth.users values ('00000000-0000-0000-0000-000000000111', 'financeiro@example.test');
    select public.cimento_register_member('00000000-0000-0000-0000-000000000111',
      'financeiro@example.test','Operador','Financeiro','{"financeiro":true}');
    insert into cimento_core.contas_financeiras (codigo_legado,nome,saldo)
      values ('principal','Caixa',10), ('outra','Banco',0);
    insert into cimento_core.pedidos (codigo,data_pedido,valor_total) values ('PV-1','2026-12-15',100);
    insert into cimento_core.recebiveis (codigo_legado,valor,pedido_id,pedido_codigo)
      select 'PV-1-P1',100,id,codigo from cimento_core.pedidos where codigo = 'PV-1';
    set role authenticated;
    set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000111';
  `);
  const load = async () => (await admin.query("select public.cimento_load() as data")).rows[0].data;
  const receive = async (revision, key, amount, account = "principal") =>
    (
      await admin.query(
        "select public.cimento_movimentar_recebivel($1,$2,'receber','PV-1-P1',$3,'2026-12-16',$4) as data",
        [revision, key, amount, account],
      )
    ).rows[0].data;
  const reverse = async (revision, key) =>
    (
      await admin.query(
        "select public.cimento_movimentar_recebivel($1,$2,'estornar','PV-1-P1') as data",
        [revision, key],
      )
    ).rows[0].data;

  const initial = await load();
  for (const amount of [0, -1, 0.005, 101]) {
    await assert.rejects(receive(initial.revision, "invalid-amount", amount), /valor/i);
  }
  await assert.rejects(receive(initial.revision, "unknown-account", 15, "inexistente"), /conta/i);
  const original = initial.state.receivables[0];
  const forged = { ...original, paidValue: 100, status: "Recebido", accountId: "principal" };
  for (const changes of [
    { receivables: { upserts: [forged] } },
    { receivables: [forged] },
    { financialAccounts: [{ id: "principal", name: "Caixa", balance: 110 }] },
  ]) {
    await assert.rejects(
      admin.query("select public.cimento_api_save($1,$2)", [initial.revision, changes]),
      /saldo|financeiro|recebimento|baixa/i,
    );
  }
  assert.deepEqual(await load(), initial);

  const partial = await receive(initial.revision, "first-payment", 45.23);
  assert.equal(partial.account.balance, 55.23);
  assert.equal(partial.receivable.paidValue, 45.23);
  assert.equal(partial.receivable.receivedBy, "Operador");
  assert.equal(partial.receivable.status, "Parcial");
  const replay = await receive(initial.revision, "first-payment", 45.23);
  assert.deepEqual(replay, { ...partial, idempotentReplay: true });
  await assert.rejects(receive(initial.revision, "first-payment", 55), { code: "23505" });
  await assert.rejects(receive(initial.revision, "stale-revision", 10), { code: "40001" });
  await assert.rejects(receive(partial.revision, "wrong-account", 10, "outra"), /mesma conta/);
  await assert.rejects(receive(partial.revision, "overpayment", 54.78), /saldo/);

  const settled = await receive(partial.revision, "last-payment", 54.77);
  assert.equal(settled.account.balance, 110);
  assert.equal(settled.receivable.status, "Recebido");
  assert.equal(settled.orderStatus, "Recebido");
  const reversed = await reverse(settled.revision, "reverse-payment");
  assert.equal(reversed.account.balance, 10);
  assert.equal(reversed.receivable.status, "Aberto");
  assert.equal(reversed.receivable.paidValue, 0);
  assert.equal(reversed.receivable.paymentDate, "");
  assert.equal(reversed.receivable.cancelledBy, "Operador");
  assert.equal(reversed.orderStatus, "Aberto");
  assert.deepEqual(await reverse(settled.revision, "reverse-payment"), {
    ...reversed,
    idempotentReplay: true,
  });
  await assert.rejects(reverse(reversed.revision, "another-reversal"), /estornar/);
  const after = await load();
  assert.equal(after.revision, initial.revision + 3);
  assert.equal(after.state.financialAccounts.find((account) => account.id === "principal").balance, 10);
  assert.equal(after.state.receivables[0].paidValue, 0);
});

test("conferência lista cada pendência uma vez e o estorno sem conta preserva a revisão", async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const { admin } = db;
  await admin.query(`
    insert into auth.users values ('00000000-0000-0000-0000-000000000112','caixa@example.test');
    select public.cimento_register_member('00000000-0000-0000-0000-000000000112',
      'caixa@example.test','Caixa','Financeiro','{"financeiro":true}');
    insert into cimento_core.contas_financeiras (codigo_legado,nome,saldo) values ('C','Banco',100);
    insert into cimento_core.recebiveis (codigo_legado, valor, valor_pago, valor_pago_original, status, conta_financeira_id)
    select codigo, 100, pago, original, case when pago=0 then 'Aberto' else 'Recebido' end,
           case when tem_conta then c.id end
    from cimento_core.contas_financeiras c
    cross join (values ('A',100,110,false), ('B',100,null,false), ('C',100,120,true),
                       ('D',100,null,true), ('E',0,null,false)) as x(codigo,pago,original,tem_conta)
    where c.codigo_legado='C';
  `);
  const report = await readFile(path.join(__dirname, "../supabase/conferir-recebimentos.sql"), "utf8");
  const result = await admin.query(report);
  assert.deepEqual(
    result.rows.map((row) => [row.titulo, row.sem_conta, row.revisar_importacao]),
    [
      ["A", true, true],
      ["B", true, false],
      ["C", false, true],
    ],
  );
  await admin.query(
    "set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000112'",
  );
  await assert.rejects(admin.query(report), { code: "42501" });
  const load = async () => (await admin.query("select public.cimento_load() as data")).rows[0].data;
  const before = await load();
  await assert.rejects(
    admin.query("select public.cimento_movimentar_recebivel($1,'estorno-legado','estornar','A')", [
      before.revision,
    ]),
    /Conta financeira/,
  );
  assert.deepEqual(await load(), before);
});
