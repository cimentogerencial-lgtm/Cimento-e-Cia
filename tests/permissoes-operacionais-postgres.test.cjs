const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startPostgres } = require("./helpers/postgres.cjs");

test("perfis operacionais, condições de pagamento e ajustes de estoque por ID", async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const sql = (text, args) => db.admin.query(text, args);
  const profiles = [
    "admin",
    "financeiro",
    "produtos",
    "logistica",
    "estoque",
    "pedidos",
    "notas",
    "configuracoes",
  ];
  const ids = {};
  for (const [i, role] of profiles.entries()) {
    const id = "00000000-0000-0000-0000-00000000092" + i;
    ids[role] = id;
    const email = role + "@example.test";
    await sql("insert into auth.users values ($1,$2)", [id, email]);
    await sql("select public.cimento_register_member($1,$2,$3,$4,$5)", [
      id,
      email,
      role,
      i ? "Operador" : "Administrador",
      i ? { [role]: true } : {},
    ]);
  }
  await sql("set role authenticated");
  const login = (role) => sql("select set_config('request.jwt.claim.sub',$1,false)", [ids[role]]);
  const load = async () => (await sql("select public.cimento_load() as data")).rows[0].data;
  const save = async (revision, changes) =>
    sql("select public.cimento_save($1,$2)", [revision, changes]);
  await login("admin");
  const before = await load();
  await t.test("uma chave sem permissão invalida toda a requisição", async () => {
    for (const [profile, changes] of [
      ["financeiro", { notes: [] }],
      ["logistica", { stockEntries: [] }],
      ["produtos", { orders: [] }],
      ["estoque", { reusableOrderIds: [] }],
      ["pedidos", { deletedProductKeys: [] }],
      ["notas", { receivables: [] }],
      ["configuracoes", { orders: [] }],
      ["logistica", { dashboardLockOverrides: {} }],
      ["financeiro", { financialAccounts: [], stock: [] }],
    ]) {
      await login(profile);
      await assert.rejects(save(before.revision, changes), { code: "42501" }, profile);
    }
    await login("admin");
    assert.equal((await load()).revision, before.revision);
  });
  await t.test("forma e prazo são conferidos contra o catálogo da transação", async () => {
    const catalog = { paymentMethods: ["Boleto", "Pix"], paymentTerms: ["15", "30"] };
    const customer = { name: "Teste", document: "12345678901", payment: "Boleto", paymentTerm: "15" };
    const rule = { type: "city", reference: "Arcos", payment: "Pix", term: "15" };
    for (const patch of [
      { customers: [{ ...customer, payment: "Não cadastrada" }] },
      { customers: [{ ...customer, paymentTerm: "45" }] },
      { paymentRules: [{ ...rule, term: "45" }] },
      { paymentRules: [rule, rule] },
      { paymentRules: [{ ...rule, payment: "" }] },
    ])
      await assert.rejects(save(before.revision, { ...catalog, ...patch }), { code: "22023" });
    await save(before.revision, { ...catalog, customers: [customer] });
    assert.equal((await load()).state.customers[0].paymentTerm, "15");
  });
  await t.test(
    "o cadastro de produto pode lançar o próprio saldo e preserva a outra marca",
    async () => {
      await login("produtos");
      const current = await load();
      const stock = ["A", "B"].map((id) => ({ id, product: "Cimento", factory: id, qty: 0, min: 0 }));
      const row = {
        id: "CAD-001",
        date: "2027-01-01",
        invoice: "CADASTRO",
        movementType: "ajuste",
        quantity: 3,
        productId: "A",
        product: "Cimento",
        location: "Divinopolis",
      };
      await assert.rejects(
        save(current.revision, { stock, stockEntries: { upserts: [{ ...row, invoice: "MAN-1" }] } }),
        { code: "42501" },
      );
      await save(current.revision, { stock, stockEntries: { upserts: [row] } });
      const products = (await load()).state.stock;
      assert.equal(products.find((p) => p.id === "A").qty, 3);
      assert.equal(products.find((p) => p.id === "B").qty, 0);
      const rev = (await load()).revision;
      await assert.rejects(save(rev, { stock: products.filter((p) => p.id !== "A") }), {
        code: "22023",
      });
      await login("logistica");
      const changed = products.map((p) => ({ ...p, product: "Alterado" }));
      await assert.rejects(save(rev, { orders: [], stock: changed }), { code: "42501" });
      assert.equal((await load()).revision, rev);
    },
  );
});
