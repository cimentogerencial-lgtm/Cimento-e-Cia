const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

test("logística com PostgreSQL e duas sessões", { timeout: 120000 }, async (t) => {
  const app = await loadApplication();
  const date = "2027-01-12";
  const product = {
    id: "P",
    product: "Cimento",
    factory: "Teste",
    qty: 10,
    locations: { Divinopolis: 10, Arcos: 0 },
  };
  const line = {
    productId: "P",
    product: "Cimento",
    qty: 4,
    price: 10,
    value: 40,
    stockLocation: "Divinopolis",
  };
  const orders = Array.from({ length: 51 }, (_, n) => ({
    id: "PV-" + (100 + n),
    customer: "Cliente",
    date,
    stockLocation: "Divinopolis",
    stockPosted: false,
    deliveryStatus: "Pedido",
    payment: "Pix",
    qty: 8,
    price: 10,
    value: 80,
    items: [line, line],
  }));
  const db = await startPostgres({
    ...structuredClone(app.state),
    stock: [product],
    drivers: ["João Silva"],
    stockEntries: [
      {
        id: "E",
        date,
        invoice: "100",
        productId: "P",
        product: "Cimento",
        quantity: 10,
        location: "Divinopolis",
        supplier: "Teste",
      },
    ],
    orders,
  });
  t.after(() => db.stop());
  const sql = (q, a) => db.admin.query(q, a);
  async function user(n, permissions) {
    const id = "00000000-0000-0000-0000-00000000095" + n;
    const email = "entrega" + n + "@example.test";
    await sql("insert into auth.users values ($1,$2)", [id, email]);
    await sql("select public.cimento_register_member($1,$2,$3,$4,$5)", [
      id,
      email,
      "Usuário " + n,
      "Operador",
      permissions,
    ]);
    const c = await db.connect();
    await c.query("set role authenticated");
    await c.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    return c;
  }
  const a = await user(1, { logistica: true }),
    b = await user(2, { logistica: true }),
    reader = await user(3, { relatorios: true });
  const mixed = await user(4, { logistica: true, financeiro: true });
  const page = async (c = a, offset = 0, status = "") =>
    (await c.query("select public.cimento_listar_entregas($1,$1,$2,$3) as r", [date, status, offset]))
      .rows[0].r;
  const change = async (c, rev, key, id, field, value) =>
    (
      await c.query("select public.cimento_atualizar_entrega($1,$2,$3,$4,$5) as r", [
        rev,
        key,
        id,
        field,
        value,
      ])
    ).rows[0].r;
  const snapshot = async () =>
    (
      await sql(`select (select revision from cimento_app.workspace) rev,
     (select sum(quantidade) from cimento_core.estoque_saldos) saldo,
     (select count(*) from cimento_core.movimentacoes_estoque) movimentos,
     (select count(*) from cimento_core.pedidos where estoque_baixado) entregues`)
    ).rows[0];
  await t.test("só expõe os dados da página e recusa rotas de escrita genérica", async () => {
    const first = await page();
    assert.deepEqual(Object.keys(first.state).sort(), ["drivers", "orders", "usersConfig"]);
    assert.equal(first.state.orders.length, 50);
    assert.equal(first.logisticsPage.total, 51);
    assert.equal(first.logisticsPage.more, true);
    const last = await page(a, 50);
    assert.equal(last.state.orders.length, 1);
    assert.ok(!first.state.orders.some((row) => row.id === last.state.orders[0].id));
    const order = first.state.orders[0];
    assert.ok(!("payment" in order || "value" in order || "price" in order.items[0]));
    const unfiltered = (await mixed.query("select public.cimento_load() as data")).rows[0].data.state
      .orders[0];
    await assert.rejects(
      mixed.query("select public.cimento_save($1,$2)", [
        first.revision,
        { orders: { upserts: [{ ...unfiltered, driver: "João Silva" }] } },
      ]),
      { code: "42501" },
    );
    await assert.rejects(page(reader), { code: "42501" });
    await assert.rejects(change(reader, first.revision, "a", "PV-100", "deliveryStatus", "Entregue"), {
      code: "42501",
    });
    await assert.rejects(a.query("select public.cimento_ler_modulo(array['orders'])"), {
      code: "42501",
    });
    await assert.rejects(
      a.query("select public.cimento_save($1,$2)", [first.revision, { orders: [] }]),
      { code: "42501" },
    );
    await assert.rejects(change(a, first.revision, "b", "PV-100", "price", "1"), { code: "22023" });
    await assert.rejects(change(a, first.revision, "c", "PV-100", "deliveryForecast", "2027-02-29"), {
      code: "22023",
    });
    await assert.rejects(change(a, first.revision, "d", "PV-100", "driver", "Ausente"), {
      code: "CE005",
    });
  });
  await t.test(
    "dois pedidos disputam saldo, reenvio não duplica e estorno devolve os itens",
    async () => {
      const rev = (await page()).revision;
      const customers = [a, b];
      const results = await Promise.allSettled(
        customers.map((c, i) => change(c, rev, "baixa" + i, "PV-10" + i, "deliveryStatus", "Entregue")),
      );
      assert.equal(
        results.filter((r) => r.status === "fulfilled").length,
        1,
        results.map((r) => r.reason?.message).join("/"),
      );
      const i = results.findIndex((r) => r.status === "fulfilled");
      const id = "PV-10" + i;
      assert.equal(results[1 - i].reason.code, "40001");
      const replay = await change(customers[i], rev, "baixa" + i, id, "deliveryStatus", "Entregue");
      assert.deepEqual(replay, { revision: rev + 1, idempotentReplay: true });
      await assert.rejects(change(customers[i], rev, "baixa" + i, id, "deliveryStatus", "Pedido"), {
        code: "23505",
      });
      const after = await snapshot();
      assert.equal(Number(after.movimentos), 2);
      assert.equal(Number(after.saldo), 2);
      assert.equal((await page(a, 0, "Entregue")).logisticsPage.total, 1);
      assert.equal((await page(a, 0, "Nao entregue")).logisticsPage.total, 50);
      await assert.rejects(
        change(a, rev + 1, "sem-saldo", "PV-10" + (1 - i), "deliveryStatus", "Entregue"),
        { code: "CE004" },
      );
      assert.deepEqual(await snapshot(), after);
      await sql("update cimento_core.configuracoes_operacionais set data_trava_estoque=$1", [date]);
      await assert.rejects(change(a, rev + 1, "trava", id, "deliveryStatus", "Pedido"), {
        code: "CE002",
      });
      await assert.rejects(change(a, rev + 1, "troca", id, "deliveryForecast", "2027-01-15"), {
        code: "CE002",
      });
      assert.deepEqual(await snapshot(), after);
      await sql("update cimento_core.configuracoes_operacionais set data_trava_estoque=null");
      await change(a, rev + 1, "estorno", id, "deliveryStatus", "Pedido");
      const end = await snapshot();
      assert.equal(Number(end.saldo), 10);
      assert.equal(Number(end.movimentos), 4);
      assert.equal(Number(end.entregues), 0);
    },
  );
  await t.test(
    "motorista e previsão não movimentam saldo nem permitem baixa de carga direta",
    async () => {
      const before = await snapshot();
      const rev = Number(before.rev);
      await change(a, rev, "prev", "PV-150", "deliveryForecast", "2099-02-01");
      await change(a, rev + 1, "motorista", "PV-150", "driver", "João Silva");
      const row = (await page()).state.orders.find((x) => x.id === "PV-150");
      assert.equal(row.driver, "João Silva");
      assert.equal(row.deliveryForecast, "2099-02-01");
      await sql("update cimento_core.pedidos set carga_direta=true where codigo='PV-150'");
      await assert.rejects(change(a, rev + 2, "direta", "PV-150", "deliveryStatus", "Entregue"), {
        code: "CE001",
      });
      assert.deepEqual(await snapshot(), { ...before, rev: String(rev + 2) });
    },
  );
});
