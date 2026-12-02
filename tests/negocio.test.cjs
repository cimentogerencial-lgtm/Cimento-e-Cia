const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadApplication } = require("./helpers/modules.cjs");
const plain = (value) => JSON.parse(JSON.stringify(value));

function product(id = "cimento", quantity = 100) {
  return {
    id,
    product: id,
    factory: "Fábrica teste",
    batch: "teste",
    qty: quantity,
    locations: { Divinopolis: quantity, Arcos: 0 },
  };
}

test("pedido com vários itens gera parcelas sem perder centavos e não baixa estoque antes da entrega", async () => {
  const app = await loadApplication();
  const rules = await app.load("pedidos/regras.js");
  const emission = await app.load("pedidos/emissao.js");
  const logistics = await app.load("logistica/regras.js");
  const finance = await app.load("financeiro/regras.js");
  const p = product(),
    p2 = product("argamassa", 50);
  app.state.stock.push(p, p2);
  const items = rules.buildStandardOrderItems(p, 3, 10, "Divinopolis", [
    { productId: p2.id, qty: 1, price: 0.01 },
  ]);
  const order = {
    id: "PV-01",
    productId: p.id,
    product: p.product,
    items,
    qty: 4,
    value: 30.01,
    date: "2026-12-01",
    paymentTerm: "7/14/21",
    stockLocation: "Divinopolis",
    directLoad: false,
  };
  emission.postPreparedOrder(order, { product: p, stockQtyBeforeOrder: 100 });
  assert.equal(p.locations.Divinopolis, 100);
  assert.equal(order.deliveryStatus, "Pedido");
  assert.deepEqual(
    plain(app.state.receivables.map((item) => item.value)),
    [10, 10, 10.01],
  );
  assert.deepEqual(plain(app.state.receivables.map((item) => item.due)), [
    "2026-12-08",
    "2026-12-15",
    "2026-12-22",
  ]);
  assert.equal(logistics.transitionOrderStage(order, "Entregue").ok, true);
  assert.equal(p.locations.Divinopolis, 97);
  assert.equal(p2.locations.Divinopolis, 49);
  logistics.transitionOrderStage(order, "Entregue");
  assert.equal(
    p.locations.Divinopolis,
    97,
    "entrega repetida não pode baixar duas vezes",
  );
  assert.equal(app.state.movements.length, 2);
  assert.equal(
    logistics.transitionOrderStage(order, "Pedido").stockReversed,
    true,
  );
  assert.equal(p.locations.Divinopolis, 100);
  logistics.transitionOrderStage(order, "Pedido");
  assert.equal(p.locations.Divinopolis, 100);
  app.state.financialAccounts[0].balance = 0;
  const installment = app.state.receivables[0];
  assert.equal(
    finance.receiveReceivableValue(installment, 4, "2026-12-08"),
    true,
  );
  assert.equal(finance.orderFinancialStatus(order), "Parcial");
  assert.equal(finance.orderHasFinancialPayment(order.id), true);
  finance.receiveReceivableValue(installment, 999, "2026-12-08");
  assert.equal(installment.paidValue, 10);
  assert.equal(app.state.financialAccounts[0].balance, 10);
  assert.equal(finance.receiveReceivableValue(installment, 1), false);
});

test("itens repetidos e crédito de edição são conferidos em conjunto antes de alterar saldo", async () => {
  const app = await loadApplication();
  const stock = await app.load("estoque/regras.js");
  const p = product("cimento", 10);
  app.state.stock.push(p);
  const items = [
    { productId: p.id, qty: 6 },
    { productId: p.id, qty: 6 },
  ];
  assert.equal(stock.hasStockForOrderItems(items, "Divinopolis").ok, false);
  const delivered = {
    stockPosted: true,
    stockLocation: "Divinopolis",
    items: [{ productId: p.id, qty: 2 }],
  };
  assert.equal(
    stock.hasStockForOrderItems(items, "Divinopolis", {
      creditOrder: delivered,
    }).ok,
    true,
  );
  assert.equal(
    stock.hasStockForOrderItems(items, "Arcos", { creditOrder: delivered }).ok,
    false,
  );
  assert.equal(p.locations.Divinopolis, 10);
});

test("entrega sem saldo ou em período bloqueado preserva pedido, estoque e movimentos", async () => {
  const app = await loadApplication();
  const logistics = await app.load("logistica/regras.js");
  app.state.stock.push(product("cimento", 5));
  const order = {
    id: "PV-01",
    date: "2026-12-01",
    deliveryStatus: "Pedido",
    stockLocation: "Divinopolis",
    items: [{ productId: "cimento", qty: 6 }],
  };
  const before = plain(order);
  assert.equal(
    logistics.transitionOrderStage(order, "Entregue").reason,
    "stock",
  );
  assert.deepEqual(plain(order), before);
  order.items[0].qty = 1;
  app.state.stockLockDate = "2026-12-01";
  assert.equal(
    logistics.transitionOrderStage(order, "Entregue").reason,
    "locked",
  );
  assert.equal(order.deliveryStatus, "Pedido");
  assert.equal(app.state.movements.length, 0);
});

test("distribuição parcial de nota mantém saldo e vínculos; carga direta não baixa estoque de novo", async () => {
  const app = await loadApplication();
  const allocation = await app.load("estoque/alocacoes.js");
  const quantity = await app.load("estoque/quantidades.js");
  const emission = await app.load("pedidos/emissao.js");
  const logistics = await app.load("logistica/regras.js");
  const p = product();
  app.state.stock.push(p);
  const entry = {
    id: "ENT-1",
    invoice: "100",
    supplier: "Fábrica teste",
    productId: p.id,
    product: p.product,
    quantity: 100,
    date: "2026-12-01",
    location: "Divinopolis",
  };
  app.state.stockEntries.push(entry);
  const note = { number: "100", supplier: "Fábrica teste" };
  app.state.notes.push(note);
  const order = {
    id: "PVN-01",
    date: "2026-12-01",
    directLoad: true,
    stockPosted: true,
    deliveryStatus: "Entregue",
    qty: 40,
    value: 400,
    customer: "Cliente teste",
    customerDoc: "123",
    payment: "Pix",
  };
  emission.postPreparedOrder(order, { product: p, sourceEntry: entry });
  assert.equal(
    p.locations.Divinopolis,
    0,
    "a entrada deixa o saldo comum ao iniciar distribuição",
  );
  assert.equal(quantity.entryRemainingQuantity(entry), 60);
  assert.equal(note.status, "Distribuição pendente");
  assert.deepEqual(plain(note.linkedOrderIds), ["PVN-01"]);
  assert.equal(app.state.receivables[0].value, 400);
  const movements = app.state.movements.length;
  logistics.transitionOrderStage(order, "Entregue");
  assert.equal(app.state.movements.length, movements);
  entry.allocations.push({ type: "stock", location: "Arcos", qty: 60 });
  allocation.updateInvoiceDistributionStatus(entry);
  assert.equal(quantity.entryRemainingQuantity(entry), 0);
  assert.equal(note.status, "Distribuição concluida");
  assert.throws(() => emission.postPreparedOrder(order), /já utilizado/);
  assert.equal(app.state.orders.length, 1);
});

test("numeração respeita pedidos excluídos e IDs reutilizáveis", async () => {
  const app = await loadApplication();
  const { nextOrderId } = await app.load("pedidos/regras.js");
  app.state.orders.push({ id: "PV-09" }, { id: "PVN-11" });
  app.state.deletedOrders.push({ orderId: "PV-20" });
  app.state.reusableOrderIds.push("PV-20", "PV-09", "PV-03");
  assert.equal(nextOrderId(), "PV-03");
  app.state.reusableOrderIds = [];
  assert.equal(nextOrderId(), "PV-21");
});

test("edição entregue valida antes de estornar; baixa financeira bloqueia nova edição", async () => {
  const app = await loadApplication();
  const { applyPreparedOrderEdit } = await app.load("pedidos/edicao.js");
  const p = product("cimento", 5);
  app.state.stock.push(p);
  const order = {
    id: "PV-01",
    date: "2026-12-01",
    productId: p.id,
    product: p.product,
    qty: 5,
    price: 10,
    value: 50,
    stockPosted: true,
    deliveryStatus: "Entregue",
    stockLocation: "Divinopolis",
    items: [
      { productId: p.id, product: p.product, qty: 5, price: 10, value: 50 },
    ],
  };
  app.state.orders.push(order);
  const customer = {
    document: "123",
    name: "Cliente",
    address: "Rua",
    phone: "",
  };
  const changes = {
    customer,
    product: p,
    qty: 11,
    price: 10,
    standardOrderItems: [{ productId: p.id, qty: 11, price: 10, value: 110 }],
    stockLocation: "Divinopolis",
    orderUnitPrice: 10,
    value: 110,
    orderPayment: "Pix",
    orderPaymentTerm: "7",
    orderSalesperson: "Edmilson",
  };
  assert.equal(applyPreparedOrderEdit(order, changes).reason, "stock");
  assert.equal(p.locations.Divinopolis, 5);
  assert.equal(
    app.state.movements.length,
    0,
    "tentativa recusada não cria estorno e reaplicação artificiais",
  );
  changes.qty = 8;
  changes.value = 80;
  changes.standardOrderItems[0].qty = 8;
  changes.standardOrderItems[0].value = 80;
  assert.equal(applyPreparedOrderEdit(order, changes).ok, true);
  assert.equal(p.locations.Divinopolis, 2);
  assert.equal(order.value, 80);
  assert.equal(app.state.receivables[0].value, 80);
  app.state.receivables[0].paidValue = 1;
  assert.equal(
    applyPreparedOrderEdit(order, { ...changes, qty: 1 }).reason,
    "financial",
  );
  assert.equal(order.qty, 8);
});

test("consultas de relatórios preservam filtros por item, valores, retiradas e média ponderada", async () => {
  const app = await loadApplication();
  const reports = await app.load("relatorios/consultas.js");
  app.state.customers.push({ document: "123", city: "Divinópolis" });
  app.state.freightRates.push({
    type: "entrega",
    city: "Divinópolis",
    value: 2,
  });
  const orders = [
    {
      id: "1",
      date: "2026-12-01",
      customerDoc: "123",
      qty: 3,
      value: 50,
      items: [
        { product: "Cimento", qty: 2, price: 10, value: 20 },
        { product: "Areia", qty: 1, price: 30, value: 30 },
      ],
    },
    {
      id: "2",
      date: "2026-12-02",
      customerDoc: "123",
      qty: 2,
      value: 40,
      product: "Cimento",
      price: 20,
    },
    {
      id: "3",
      date: "2026-12-03",
      pickupOrder: true,
      qty: 10,
      value: 100,
      product: "Cimento",
      price: 10,
    },
  ];
  const projected = reports.projectReportOrders(orders, {
    product: "cimento",
    end: "2026-12-02",
  });
  assert.equal(projected.length, 2);
  assert.equal(projected[0].reportQty, 2);
  assert.equal(projected[0].reportValue, 20);
  const rows = reports.weightedAverageRows(orders, {
    products: "cimento",
    city: "divinopolis",
  });
  assert.equal(rows.length, 2);
  const summary = reports.weightedAverageSummaryRows(rows);
  assert.equal(summary[0].qty, 4);
  assert.equal(summary[0].average, 15);
  assert.equal(summary[0].freight, 2);
});
