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

test("exclusão de pedido bloqueia baixa financeira e período travado, e estorna estoque quando liberado", async () => {
  const app = await loadApplication();
  const { deletePreparedOrder } = await app.load("pedidos/edicao.js");
  const p = product("cimento", 10);
  app.state.stock.push(p);
  const deliveredOrder = {
    id: "PV-01",
    date: "2026-12-01",
    customer: "Cliente Teste",
    value: 100,
    stockPosted: true,
    deliveryStatus: "Entregue",
    stockLocation: "Divinopolis",
    items: [{ productId: p.id, product: p.product, qty: 4 }],
  };
  app.state.orders.push(deliveredOrder);
  app.state.receivables.push({
    id: "PV-01-P1",
    origin: "PV-01",
    value: 100,
    paidValue: 10,
    status: "Parcial",
  });

  assert.equal(deletePreparedOrder("PV-01", "Teste").reason, "financial");
  assert.equal(app.state.orders.length, 1);

  app.state.receivables[0].paidValue = 0;
  app.state.receivables[0].status = "Aberto";
  app.state.stockLockDate = "2026-12-01";
  assert.equal(deletePreparedOrder("PV-01", "Teste").reason, "locked");
  assert.equal(app.state.orders.length, 1);

  app.state.stockLockDate = "";
  const deleted = deletePreparedOrder("PV-01", "Cancelamento", "Admin");
  assert.equal(deleted.ok, true);
  assert.equal(app.state.orders.length, 0);
  assert.equal(app.state.receivables.length, 0);
  assert.equal(p.locations.Divinopolis, 14);
  assert.equal(app.state.deletedOrders.length, 1);
  assert.equal(app.state.deletedOrders[0].deletedBy, "Admin");
});

test("edição de carga direta valida saldo disponível da nota e reemissão de parcelas preserva centavos exatos", async () => {
  const app = await loadApplication();
  const { applyPreparedOrderEdit } = await app.load("pedidos/edicao.js");
  const { replaceOpenReceivablesForOrder } = await app.load(
    "financeiro/regras.js",
  );
  const p = product("cimento", 0);
  app.state.stock.push(p);
  const entry = {
    id: "ENT-1",
    invoice: "100",
    supplier: "Fabrica",
    productId: p.id,
    product: p.product,
    quantity: 50,
    distributionStarted: true,
    allocations: [{ id: "A-1", type: "order", orderId: "PVN-01", qty: 30 }],
  };
  app.state.stockEntries.push(entry);
  const order = {
    id: "PVN-01",
    date: "2026-12-01",
    directLoad: true,
    sourceEntryId: "ENT-1",
    productId: p.id,
    product: p.product,
    qty: 30,
    price: 10,
    value: 300,
    payment: "Boleto",
    paymentTerm: "7/14/21",
  };
  app.state.orders.push(order);

  const rejected = applyPreparedOrderEdit(order, {
    customer: { document: "123", name: "Cliente", address: "Rua", phone: "" },
    product: p,
    qty: 55,
    price: 10,
    standardOrderItems: [],
    stockLocation: "Divinopolis",
    orderUnitPrice: 10,
    value: 550,
    orderPayment: "Boleto",
    orderPaymentTerm: "7/14/21",
    orderSalesperson: "Edmilson",
    sourceEntry: entry,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "direct-stock");
  assert.equal(order.qty, 30);

  app.state.receivables.push(
    {
      id: "PVN-01-P1",
      origin: "PVN-01",
      value: 0.1,
      paidValue: 0.1,
      status: "Recebido",
    },
    {
      id: "PVN-01-P2",
      origin: "PVN-01",
      value: 0.2,
      paidValue: 0.2,
      status: "Recebido",
    },
  );
  order.value = 0.3;
  replaceOpenReceivablesForOrder(order);
  assert.deepEqual(
    plain(app.state.receivables.map((item) => item.paidValue)),
    [0.1, 0.1, 0.1],
  );
  assert.deepEqual(
    plain(app.state.receivables.map((item) => item.status)),
    ["Recebido", "Recebido", "Recebido"],
  );
});

test("edição de carga direta agrupada atualiza preços por item, directLoadItems e parcelas sem alterar alocações da nota", async () => {
  const app = await loadApplication();
  const { applyPreparedOrderEdit } = await app.load("pedidos/edicao.js");
  const p1 = product("cp2", 0);
  const p2 = product("cp3", 0);
  app.state.stock.push(p1, p2);
  const entry1 = {
    id: "ENT-1",
    invoice: "500",
    supplier: "Fabrica",
    productId: p1.id,
    product: p1.product,
    quantity: 100,
    distributionStarted: true,
    allocations: [{ id: "A-1", type: "order", orderId: "PVN-10", qty: 100 }],
  };
  const entry2 = {
    id: "ENT-2",
    invoice: "500",
    supplier: "Fabrica",
    productId: p2.id,
    product: p2.product,
    quantity: 50,
    distributionStarted: true,
    allocations: [{ id: "A-2", type: "order", orderId: "PVN-10", qty: 50 }],
  };
  app.state.stockEntries.push(entry1, entry2);
  const order = {
    id: "PVN-10",
    date: "2026-12-01",
    directLoad: true,
    sourceEntryId: "ENT-1",
    sourceEntryIds: ["ENT-1", "ENT-2"],
    productId: p1.id,
    product: "cp2 100 R$ 30,00 / cp3 50 R$ 40,00",
    qty: 150,
    price: 5000 / 150,
    value: 5000,
    payment: "Boleto",
    paymentTerm: "28",
    items: [
      { productId: p1.id, product: p1.product, qty: 100, price: 30, value: 3000 },
      { productId: p2.id, product: p2.product, qty: 50, price: 40, value: 2000 },
    ],
    directLoadItems: [
      {
        sourceEntryId: "ENT-1",
        productId: p1.id,
        product: p1.product,
        qty: 100,
        price: 30,
        value: 3000,
      },
      {
        sourceEntryId: "ENT-2",
        productId: p2.id,
        product: p2.product,
        qty: 50,
        price: 40,
        value: 2000,
      },
    ],
  };
  app.state.orders.push(order);

  const basePayload = {
    customer: { document: "123", name: "Cliente", address: "Rua", phone: "" },
    product: p1,
    qty: 150,
    price: 5000 / 150,
    standardOrderItems: [],
    stockLocation: "",
    orderUnitPrice: 5000 / 150,
    value: 5000,
    orderPayment: "Boleto",
    orderPaymentTerm: "28",
    orderSalesperson: "Edmilson",
    sourceEntry: entry1,
    editingGroupedDirect: true,
  };

  const invalid = applyPreparedOrderEdit(order, {
    ...basePayload,
    editedDirectItems: [
      { productId: p1.id, product: p1.product, qty: 100, price: 0, value: 0 },
      { productId: p2.id, product: p2.product, qty: 50, price: 42, value: 2100 },
    ],
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, "direct-price");
  assert.equal(order.value, 5000);

  const edited = applyPreparedOrderEdit(order, {
    ...basePayload,
    editedDirectItems: [
      {
        productId: p1.id,
        product: p1.product,
        qty: 100,
        price: 36.5,
        value: 3650,
      },
      {
        productId: p2.id,
        product: p2.product,
        qty: 50,
        price: 42.25,
        value: 2112.5,
      },
    ],
  });
  assert.equal(edited.ok, true);
  assert.equal(order.qty, 150);
  assert.equal(order.value, 5762.5);
  assert.equal(order.price, 5762.5 / 150);
  assert.deepEqual(
    plain(order.items.map((item) => ({ price: item.price, value: item.value }))),
    [
      { price: 36.5, value: 3650 },
      { price: 42.25, value: 2112.5 },
    ],
  );
  assert.deepEqual(
    plain(
      order.directLoadItems.map((item) => ({
        sourceEntryId: item.sourceEntryId,
        price: item.price,
        value: item.value,
      })),
    ),
    [
      { sourceEntryId: "ENT-1", price: 36.5, value: 3650 },
      { sourceEntryId: "ENT-2", price: 42.25, value: 2112.5 },
    ],
  );
  assert.equal(entry1.allocations[0].qty, 100);
  assert.equal(entry2.allocations[0].qty, 50);
  assert.equal(app.state.receivables.length, 1);
  assert.equal(app.state.receivables[0].value, 5762.5);
});

test("isAdministratorUser não concede acesso administrativo por chave ou e-mail legado", async () => {
  const app = await loadApplication();
  const { isAdministratorUser } = await app.load("shared/users.js");
  assert.equal(
    isAdministratorUser({
      user: "ana",
      email: "fiscal@cimentocompanhia.com.br",
      name: "Ana Luisa",
      role: "Usuario",
    }),
    false,
  );
  assert.equal(
    isAdministratorUser({ user: "x", role: "Administrador" }),
    true,
  );
});
