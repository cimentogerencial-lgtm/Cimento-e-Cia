import { orderItems, cityFromOrder } from "../pedidos/regras.js";
import { normalizeSearch } from "../shared/format.js";
import { freightRateFor } from "../fretes/regras.js";

export function projectReportOrders(
  orders,
  { product = "", start = "", end = "" } = {},
) {
  const key = normalizeSearch(product);
  return orders
    .filter(
      (order) =>
        (!start || String(order.date || "") >= start) &&
        (!end || String(order.date || "") <= end),
    )
    .map((order) => {
      const reportItems = orderItems(order).filter(
        (item) => !key || normalizeSearch(item.product || "") === key,
      );
      if (key && !reportItems.length) return null;
      return {
        ...order,
        reportItems,
        reportQty: key
          ? reportItems.reduce((sum, item) => sum + Number(item.qty || 0), 0)
          : Number(order.qty || 0),
        reportValue: key
          ? reportItems.reduce(
              (sum, item) =>
                sum +
                Number(
                  item.value || Number(item.qty || 0) * Number(item.price || 0),
                ),
              0,
            )
          : Number(order.value || 0),
      };
    })
    .filter(Boolean);
}

export function weightedAverageRows(
  orders,
  { city = "", products = "", start = "", end = "" } = {},
) {
  const cityKey = normalizeSearch(city);
  const productKeys = String(products)
    .split(/[;,]/)
    .map(normalizeSearch)
    .filter(Boolean);
  return orders
    .filter((order) => order.pickupOrder !== true)
    .flatMap((order) => {
      const city = cityFromOrder(order);
      return orderItems(order).map((item) => {
        const qty = Number(item.qty || 0),
          unitPrice = Number(item.price || 0);
        const total = Number(item.value || qty * unitPrice || 0);
        const freightType = order.freightType || "entrega";
        return {
          date: order.date || "",
          city,
          product: item.product || order.product || "-",
          qty,
          unitPrice: unitPrice || (qty ? total / qty : 0),
          total,
          freightType,
          freight: Number(freightRateFor(freightType, city)?.value || 0),
        };
      });
    })
    .filter(
      (row) =>
        row.qty > 0 &&
        (!start || row.date >= start) &&
        (!end || row.date <= end) &&
        (!cityKey || normalizeSearch(row.city).includes(cityKey)) &&
        (!productKeys.length ||
          productKeys.includes(normalizeSearch(row.product))),
    );
}

export function weightedAverageSummaryRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${normalizeSearch(row.city)}|${normalizeSearch(row.product)}`;
    const item = groups.get(key) || {
      city: row.city,
      product: row.product,
      qty: 0,
      total: 0,
      freight: 0,
    };
    item.qty += row.qty;
    item.total += row.total;
    item.freight = item.freight || row.freight || 0;
    groups.set(key, item);
  }
  return [...groups.values()]
    .map((row) => ({ ...row, average: row.qty ? row.total / row.qty : 0 }))
    .sort(
      (a, b) =>
        a.city.localeCompare(b.city, "pt-BR") ||
        a.product.localeCompare(b.product, "pt-BR"),
    );
}
