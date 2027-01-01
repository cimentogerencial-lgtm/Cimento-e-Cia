const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");

test("Estoque, notas e fretes íntegros na gravação da API", { timeout: 120000 }, async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const id = "00000000-0000-0000-0000-000000000401";
  await db.admin.query("insert into auth.users values ($1, 'estoque@example.test')", [id]);
  await db.admin.query(
    "select public.cimento_register_member($1,'estoque@example.test','Teste','Administrador','{}')",
    [id],
  );
  const client = await db.connect();
  await client.query("set role authenticated");
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);

  async function load() {
    return (await client.query("select public.cimento_api_load(null) as data")).rows[0].data;
  }

  async function save(changes) {
    const { revision } = await load();
    await client.query("select public.cimento_api_save($1,$2,null)", [revision, changes]);
  }

  async function reject(changes, expected) {
    const before = await load();
    await assert.rejects(save(changes), expected);
    assert.deepEqual(await load(), before, "A transação rejeitada alterou dados ou revisão");
  }

  const upsert = (...entries) => ({ stockEntries: { upserts: entries } });
  const entry = {
    id: "E1",
    productId: "C1",
    product: "Cimento",
    invoice: "MAN-01",
    quantity: 100,
    location: "Divinopolis",
    movementType: "entrada",
    date: "2026-12-01",
  };
  const debit = { ...entry, id: "E2", invoice: "MAN-02", quantity: -40, movementType: "saida" };
  const origin = { ...entry, id: "TR1", invoice: "TR-001", quantity: -30, movementType: "" };
  const target = { ...origin, id: "TR2", quantity: 30, location: "Arcos" };

  await t.test(
    "Saída e transferência debitam a unidade correta e ignoram o saldo do cliente",
    async () => {
      await save({
        stock: [{ id: "C1", product: "Cimento", factory: "Teste", locations: { Arcos: 9999 } }],
        ...upsert(entry),
      });
      await save(upsert(debit));
      await reject(upsert(origin), /Transferência exige/);
      await save(upsert(origin, target));
      const { state } = await load();
      assert.deepEqual(state.stock[0].locations, { Arcos: 30, Divinopolis: 30 });
      await reject(upsert({ ...target, quantity: 31 }), /Transferência exige/);
      await reject(upsert({ ...debit, quantity: -90 }), /Saldo de estoque insuficiente/);
      await reject(upsert({ ...debit, quantity: 40 }), /Tipo, sinal/);
    },
  );

  await t.test("A trava considera a data anterior e também protege exclusões", async (scenario) => {
    await save({ stockLockDate: entry.date });
    scenario.after(() => save({ stockLockDate: "" }));
    await reject(upsert({ ...entry, date: "2026-12-02" }), /Estoque travado/);
    const { state } = await load();
    await reject(
      { stockEntries: state.stockEntries.filter((e) => e.id !== debit.id) },
      /período travado/,
    );
    await reject(
      upsert({ ...entry, date: "2026-12-02" }, { ...debit, date: "2026-12-02" }),
      /Estoque travado/,
    );
  });

  await t.test("A tarifa é única por cidade e modalidade", async () => {
    const rate = { id: "1", city: "Arcos", type: "entrega", value: 1 };
    await save({ freightRates: [rate] });
    await reject({ freightRates: [rate, { ...rate, id: "2", city: "arcos" }] }, /uma tarifa/);
    await reject({ freightRates: [{ ...rate, value: -2 }] }, /valor do frete/);
  });

  await t.test(
    "Distribuição inválida e exclusão de nota vinculada desfazem toda a operação",
    async () => {
      const invoice = { number: "55", supplier: "Empresa", issue: entry.date };
      const imported = {
        ...entry,
        id: "N1",
        invoice: invoice.number,
        supplier: invoice.supplier,
        location: "",
        movementType: "",
        allocations: [{ type: "stock", qty: 10, location: "Arcos" }],
      };
      await save({ notes: [invoice], ...upsert(imported) });
      await reject({ notes: [] }, /distribuição ou pedido vinculado/);
      await reject(
        upsert({ ...imported, allocations: [{ type: "stock", qty: 120, location: "Arcos" }] }),
        /Distribuição incompatível/,
      );
      await reject(
        upsert({ ...imported, allocations: [{ type: "order", qty: 10, orderId: "PV-99" }] }),
        /carga direta/,
      );
    },
  );
});
