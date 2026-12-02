const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { loadApplication } = require("../tests/helpers/modules.cjs");
const { stockFixture } = require("../tests/helpers/fixtures.cjs");

async function main() {
  const app = await loadApplication();
  const fixture = stockFixture();
  Object.assign(app.state, fixture);
  const ledger = await app.load("estoque/razao.js"),
    indexed = await app.load("estoque/saldos.js");
  const previous = () =>
    app.state.stock.map((product) => [
      ledger.buildStockLedger(product.id, "Divinopolis").balance,
      ledger.buildStockLedger(product.id, "Arcos").balance,
    ]);
  const current = () => indexed.calculateStockBalances();
  // Aquecimento e mediana reduzem a influência de compilação e coleta de lixo.
  previous();
  current();
  function median(fn) {
    const samples = Array.from({ length: 7 }, () => {
      const start = performance.now();
      fn();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    return samples[3];
  }
  const previousMs = median(previous),
    currentMs = median(current);
  const report = {
    measuredAt: new Date().toISOString(),
    node: process.version,
    cpu: os.cpus()[0].model,
    data: {
      fictitious: true,
      products: fixture.stock.length,
      entries: fixture.stockEntries.length,
      orders: fixture.orders.length,
      itemsPerOrder: 2,
    },
    measurement:
      "Cálculo de todos os saldos; razão por produto/local versus agregação indexada em lote. Sem rede, DOM ou renderização.",
    medianOf: 7,
    previousMs,
    currentMs,
    speedup: previousMs / currentMs,
  };
  await fs.writeFile(
    path.join(__dirname, "../docs/desempenho-local.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
