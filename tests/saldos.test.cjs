const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadApplication } = require("./helpers/modules.cjs");
const { stockFixture } = require("./helpers/fixtures.cjs");

test("saldos calculados em lote coincidem com o razão por produto e local", async () => {
  const app = await loadApplication();
  Object.assign(app.state, stockFixture());
  const ledger = await app.load("estoque/razao.js");
  const indexed = await app.load("estoque/saldos.js");
  const balances = indexed.calculateStockBalances();
  for (const product of app.state.stock)
    for (const location of ["Arcos", "Divinopolis"])
      assert.equal(
        balances.get(product)[location],
        ledger.buildStockLedger(product.id, location).balance,
        `${product.id}/${location}`,
      );
  indexed.syncStockBalances();
  for (const product of app.state.stock)
    assert.equal(
      product.qty,
      product.locations.Divinopolis + product.locations.Arcos,
    );
});

test("um lançamento que corresponde por ID e nome só conta uma vez e nomes equivalentes preservam o critério legado", async () => {
  const app = await loadApplication();
  app.state.stock.push(
    { id: "A", product: "Cimento - Divinopolis" },
    { id: "B", product: "Cimento" },
  );
  app.state.stockEntries.push(
    {
      productId: "A",
      product: "Cimento",
      quantity: 10,
      location: "Divinopolis",
      date: "2026-12-01",
    },
    {
      productId: "A",
      product: "Outro",
      quantity: 5,
      location: "Local inválido",
      date: "2026-12-01",
    },
  );
  const ledger = await app.load("estoque/razao.js");
  const indexed = await app.load("estoque/saldos.js");
  const balances = indexed.calculateStockBalances();
  for (const product of app.state.stock) {
    assert.equal(balances.get(product).Divinopolis, 10);
    assert.equal(
      balances.get(product).Divinopolis,
      ledger.buildStockLedger(product.id, "Divinopolis").balance,
    );
  }
});
