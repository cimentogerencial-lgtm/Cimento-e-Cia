const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");
const {
  runRelationalMigration,
} = require("../scripts/migrar-dados-relacional.cjs");

function fixture(base) {
  const product = (id, product, factory = "Teste") => ({
    id,
    product,
    factory,
    qty: 999,
    min: 0,
    locations: { Divinopolis: 999, Arcos: 0 },
  });
  const entry = (id, productId, product, quantity, location) => ({
    id,
    productId,
    product,
    quantity,
    location,
    date: "2026-12-01",
    allocations: [],
  });
  const order = (id, productId, product, qty, extra = {}) => ({
    id,
    productId,
    product,
    qty,
    price: 10,
    value: qty * 10,
    customerDoc: "11111111111",
    customer: "Cliente Condicao",
    date: "2026-12-01",
    deliveryStatus: "Entregue",
    stockPosted: true,
    stockLocation: "Divinopolis",
    ...extra,
  });
  return {
    ...structuredClone(base),
    stock: [
      product("p", "Cimento"),
      product("areia", "Areia"),
      product("p-outra-fabrica", "Cimento", "Outra fabrica"),
      product("apagado", "Produto excluido"),
    ],
    deletedProductKeys: ["apagado"],
    customers: [
      {
        document: "11111111111",
        name: "Cliente Condicao",
        payment: "Boleto",
        paymentTerm: "14",
        lastPrices: { p: 10 },
      },
      {
        document: "33333333333",
        name: "Cliente Por Nome",
        payment: "Pix",
        paymentTerm: "7",
      },
      {
        document: "22222222222",
        name: "Cliente excluido",
        lastPrices: { p: 15 },
      },
    ],
    deletedCustomerKeys: ["22222222222"],
    paymentRules: [
      {
        type: "customer",
        document: "111.111.111-11",
        reference: "Cliente Condicao",
        payment: "Pix",
        term: "28",
      },
      {
        type: "customer",
        reference: "cliente   por   nome",
        payment: "Boleto",
        term: "21/28",
      },
      {
        type: "customer",
        reference: "Cliente Por Nome",
        payment: "Pix",
        term: "99",
      },
    ],
    deletedPaymentRuleKeys: ["customer||cliente por nome|pix|99"],
    stockEntries: [
      entry("E1", "p", "Cimento", 10, "Divinopolis"),
      entry("E2", "p", "Cimento", -1, "Arcos"),
      {
        ...entry("E3", "p", "Cimento", 20, ""),
        distributionStarted: true,
        allocations: [
          { id: "A1", type: "stock", location: "Arcos", qty: 3 },
          { id: "A2", type: "order", orderId: "PVN-03", qty: 17 },
        ],
      },
      entry("E4", "areia", "Areia", 7, "Divinopolis"),
      entry("E5", "apagado", "Produto excluido", 5, "Divinopolis"),
    ],
    orders: [
      order("PV-01", "p", "Cimento", 2),
      order("PV-02", "areia", "Areia", 3, {
        items: [
          {
            productId: "areia",
            product: "Areia",
            qty: 2,
            price: 10,
            stockLocation: "Divinopolis",
          },
          {
            productId: "areia",
            product: "Areia",
            qty: 1,
            price: 10,
            stockLocation: "Arcos",
          },
        ],
      }),
      order("PVN-03", "p", "Cimento", 17, {
        directLoad: true,
        sourceEntryId: "E3",
      }),
      order("PV-04", "apagado", "Produto excluido", 1, {
        customerDoc: "22222222222",
        customer: "Cliente excluido",
      }),
    ],
  };
}

test(
  "preservação de condições, exclusões e razão na migração",
  { timeout: 180000 },
  async (t) => {
    const browser = await loadApplication();
    const source = fixture(browser.state);
    const db = await startPostgres(source);
    t.after(() => db.stop());
    Object.assign(browser.state, structuredClone(source));
    const { initializeLocalState } = await browser.load("shared/state.js");
    initializeLocalState({ useCache: false, seedDefaults: false });
    const { calculateStockBalances } = await browser.load("estoque/saldos.js");
    const expectedBalances = calculateStockBalances();
    const query = (sql, args) => db.admin.query(sql, args);
    const verify = async (estado = source) =>
      (
        await query(
          "select cimento_core.validar_integridade_migracao($1::jsonb) as report",
          [estado],
        )
      ).rows[0].report;

    await t.test(
      "regras por documento e nome preservam pagamento e prazo sem reaplicar regra excluída",
      async () => {
        const actual = (
          await query(
            "select documento,forma_pagamento_nome,prazo_pagamento from cimento_core.clientes where ativo order by documento",
          )
        ).rows;
        assert.equal(actual.length, browser.state.customers.length);
        for (const customer of browser.state.customers) {
          const row = actual.find((r) => r.documento === customer.document);
          assert.equal(row.forma_pagamento_nome, customer.payment);
          assert.equal(row.prazo_pagamento, customer.paymentTerm);
        }
        assert.equal(actual[0].forma_pagamento_nome, "Pix");
        assert.equal(actual[0].prazo_pagamento, "28");
        assert.equal(actual[1].prazo_pagamento, "21/28");
        assert.equal((await verify()).integridade_ok, true);
      },
    );

    await t.test(
      "cadastros excluídos ficam inativos e preservam referências históricas",
      async () => {
        const customers = (
          await query(
            "select documento,ativo from cimento_core.clientes order by documento",
          )
        ).rows;
        const products = (
          await query("select codigo_legado,ativo from cimento_core.produtos")
        ).rows;
        assert.equal(
          customers.find((r) => r.documento === "22222222222").ativo,
          false,
        );
        assert.equal(
          products.find((r) => r.codigo_legado === "apagado").ativo,
          false,
        );
        assert.equal(
          (
            await query(
              "select cliente_id from cimento_core.pedidos where codigo='PV-04'",
            )
          ).rows[0].cliente_id,
          null,
        );
        assert.equal(
          (
            await query(
              "select * from cimento_core.consultar_saldos_estoque() where codigo_legado='apagado'",
            )
          ).rowCount,
          0,
        );
        const report = await verify();
        assert.equal(report.contagens.clientes.lidos, 3);
        assert.equal(report.contagens.clientes.esperados, 2);
        assert.equal(report.inativos_preservados.clientes, 1);
        assert.equal(report.inativos_preservados.produtos, 1);
        assert.equal(report.integridade_ok, true);
      },
    );

    await t.test(
      "saldos por produto e unidade coincidem com o razão apesar de cache desatualizado",
      async () => {
        const rows = (
          await query("select * from cimento_core.consultar_saldos_estoque()")
        ).rows;
        assert.equal(rows.length, expectedBalances.size * 2);
        for (const [product, balances] of expectedBalances) {
          for (const location of ["Divinopolis", "Arcos"]) {
            const row = rows.find(
              (r) =>
                r.codigo_legado === product.id && r.unidade_codigo === location,
            );
            assert.equal(
              Number(row.quantidade),
              balances[location],
              `${product.id}/${location}`,
            );
          }
        }
        assert.equal(
          Number(
            rows.find(
              (r) =>
                r.codigo_legado === "p" && r.unidade_codigo === "Divinopolis",
            ).quantidade,
          ),
          8,
        );
        assert.equal((await verify()).estoque_divergencias, 0);
      },
    );

    await t.test(
      "divergência por unidade reprova integridade mesmo preservando a soma global",
      async () => {
        await query("begin");
        try {
          await query(`update cimento_core.estoque_saldos es set quantidade=quantidade +
        case when u.codigo='Divinopolis' then 1 else -1 end
        from cimento_core.unidades_estoque u,cimento_core.produtos p
        where es.unidade_estoque_id=u.id and es.produto_id=p.id and p.codigo_legado='p'`);
          const report = await verify();
          assert.equal(report.totais.estoque_quantidade.bate, true);
          assert.equal(report.estoque_divergencias, 2);
          assert.equal(report.integridade_ok, false);
        } finally {
          await query("rollback");
        }
      },
    );

    await t.test(
      "reaplicação e simulação preservam saldos, condições e contagens",
      async () => {
        const before = await verify();
        for (const mode of ["aplicar", "aplicar", "simular"]) {
          const result = await runRelationalMigration(db.admin, {
            mode,
            raw: JSON.stringify(source),
          });
          assert.equal(result.integridade_ok, true);
          assert.deepEqual(result.contagens, before.contagens);
          assert.deepEqual(result.totais, before.totais);
          assert.equal(result.revertido, mode === "simular");
        }
      },
    );
  },
);
