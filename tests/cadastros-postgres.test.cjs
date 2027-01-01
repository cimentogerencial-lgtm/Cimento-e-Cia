const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startPostgres } = require("./helpers/postgres.cjs");

const cliente = {
  name: "Novo",
  document: "123.456.789-01",
  payment: "Pix",
  paymentTerm: "15",
  lastPrices: { cimento: 23.75 },
};
const invalidos = [
  { name: "   " },
  { document: "" },
  { document: "123" },
  { document: "a12345678901" },
  { document: -12345678901 },
  { payment: "  " },
  { paymentTerm: ["15"] },
  { lastPrices: { cimento: -1 } },
  { lastPrices: { " ": 2 } },
].map((alteracao) => [{ ...cliente, ...alteracao }]);
invalidos.push([cliente, { ...cliente, document: "12345678901" }]);

test("validador HTTP recusa lotes unitários e patches de clientes inconsistentes", async () => {
  const { validateWorkspaceMutationPayload } =
    await import("../supabase/functions/_shared/payload-validation.mjs");
  const validar = (customers) =>
    validateWorkspaceMutationPayload({ expectedRevision: 1, changes: { customers } });
  assert.equal(validar({ upserts: [cliente] }).ok, true);
  for (const upserts of invalidos) {
    assert.equal(validar({ upserts }).ok, false);
    assert.equal(
      validar({
        length: upserts.length,
        items: upserts.map((payload, ordinal) => ({ ordinal, payload })),
      }).ok,
      false,
    );
  }
  assert.equal(validar([{ name: "Histórico", document: "123" }, cliente]).ok, true);
});

test("PostgreSQL valida cadastros, preserva histórico e reverte o lote inteiro em caso de erro", async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const sql = (statement, params) => db.admin.query(statement, params);
  await sql(`
    insert into auth.users values ('00000000-0000-0000-0000-000000000831','cadastro@example.test');
    select public.cimento_register_member('00000000-0000-0000-0000-000000000831',
      'cadastro@example.test','Cadastro','Administrador','{}');
    insert into cimento_core.clientes(chave_legado,documento,nome,nome_normalizado)
      values ('doc:123','123','Histórico','historico');
    set role authenticated;
    set request.jwt.claim.sub='00000000-0000-0000-0000-000000000831';
  `);
  const carregar = async () => (await sql("select public.cimento_load() as dados")).rows[0].dados;
  const salvar = (rev, changes) => sql("select public.cimento_save($1,$2)", [rev, changes]);
  const antes = await carregar();
  const antigo = antes.state.customers[0];
  for (const upserts of invalidos) {
    for (const customers of [{ upserts }, [antigo, ...upserts]]) {
      await assert.rejects(salvar(antes.revision, { customers, drivers: ["Motorista"] }), {
        code: "22023",
      });
    }
  }
  for (const changes of [
    { customers: [{ ...antigo, name: "Alterado" }] },
    { customers: { upserts: [cliente] }, deletedCustomerKeys: ["12345678901"] },
    { drivers: ["Carlos", "CARLOS"] },
    { paymentTerms: [" "] },
    { paymentMethods: [{}] },
    { salespeople: ["José", "jose"] },
  ]) {
    await assert.rejects(salvar(antes.revision, changes), { code: "22023" });
  }
  const depois = await carregar();
  assert.equal(depois.revision, antes.revision);
  assert.deepEqual(depois.state.customers, [antigo]);
  assert.deepEqual(depois.state.drivers, antes.state.drivers);
  await salvar(antes.revision, { customers: [antigo, cliente] });
  const salvo = await carregar();
  assert.deepEqual(salvo.state.customers[0], antigo);
  assert.equal(salvo.state.customers[1].document, "12345678901");
  assert.deepEqual(salvo.state.customers[1].lastPrices, cliente.lastPrices);
  await salvar(salvo.revision, {
    customers: {
      upserts: [
        { ...cliente, name: "Editado" },
        { name: "Empresa", document: "01.234.567/0001-99" },
      ],
    },
  });
  const final = await carregar();
  assert.equal(final.state.customers.length, 3);
  assert.deepEqual(final.state.customers[0], antigo);
  assert.equal(final.state.customers[1].name, "Editado");
  assert.equal(final.state.customers[2].document, "01234567000199");
});
