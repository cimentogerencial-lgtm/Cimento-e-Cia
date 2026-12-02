function stockFixture({ products = 12, entries = 1160, orders = 3047 } = {}) {
  const stock = Array.from({ length: products }, (_, i) => ({
    id: `P${i}`,
    product: `Produto ${i}`,
    factory: "Teste",
    batch: "Fictício",
    qty: 0,
    locations: { Divinopolis: 0, Arcos: 0 },
  }));
  const stockEntries = Array.from({ length: entries }, (_, i) => {
    const product = stock[i % products];
    return {
      id: `E${i}`,
      productId: i % 5 ? product.id : "",
      product: product.product,
      date: "2026-12-01",
      invoice: String(1000 + i),
      supplier: "Teste",
      quantity: i % 7 ? 100 : -3,
      location: i % 2 ? "Divinopolis" : "Arcos",
      distributionStarted: i % 4 === 0,
      allocations: [
        { type: "stock", location: "Arcos", qty: 40 },
        { type: "order", qty: 60, orderId: "direta" },
      ],
    };
  });
  const sales = Array.from({ length: orders }, (_, i) => ({
    id: `PV-${i}`,
    date: "2026-12-01",
    deliveryStatus: i % 5 ? "Entregue" : "Pedido",
    stockPosted: i % 5 !== 0,
    directLoad: i % 9 === 0,
    stockLocation: i % 2 ? "Divinopolis" : "Arcos",
    customer: "Cliente fictício",
    items: [0, 1].map((offset) => {
      const product = stock[(i + offset) % products];
      return {
        productId: i % 3 ? product.id : "",
        product: product.product,
        qty: 1 + (i % 3),
        price: 10,
      };
    }),
  }));
  return { stock, stockEntries, orders: sales };
}
module.exports = { stockFixture };
