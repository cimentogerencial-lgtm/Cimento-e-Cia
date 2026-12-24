import { customerCityText, destinationCity } from "../clientes/consulta.js";
import { cleanDocument, normalizeSearch, today } from "../shared/format.js";
import { state } from "../shared/store.js";

export function orderItems(order) {
  if (Array.isArray(order?.items) && order.items.length) return order.items;
  if (Array.isArray(order?.directLoadItems) && order.directLoadItems.length) {
    return order.directLoadItems.map((item) => ({
      productId: item.productId || "",
      product: item.product,
      qty: Number(item.qty || 0),
      price: Number(item.price || 0),
      value: Number(item.value || 0),
      stockLocation: order.stockLocation || "",
    }));
  }
  return [
    {
      productId: order?.productId || "",
      product: order?.product || "",
      qty: Number(order?.qty || 0),
      price: Number(order?.price || 0),
      value: Number(order?.value || 0),
      stockLocation: order?.stockLocation || "",
    },
  ];
}

export function buildStandardOrderItems(
  mainProduct,
  mainQty,
  mainPrice,
  stockLocation,
  extraItems = [],
) {
  const items = [
    {
      productId: mainProduct.id,
      product: mainProduct.product,
      qty: Number(mainQty || 0),
      price: Number(mainPrice || 0),
      stockLocation,
    },
  ];
  extraItems.forEach((draft) => {
    const product = state.stock.find((item) => item.id === draft.productId);
    if (!product) return;
    items.push({
      productId: product.id,
      product: product.product,
      qty: Number(draft.qty || 0),
      price: Number(draft.price || 0),
      stockLocation,
    });
  });
  return items.map((item) => ({
    ...item,
    value: Number(item.qty || 0) * Number(item.price || 0),
  }));
}

export function orderStockDate(order) {
  return order?.deliveryForecast || order?.date || today;
}

export function customerFromOrder(order) {
  const cleanDoc = cleanDocument(order.customerDoc || order.document || "");
  if (cleanDoc) {
    const byDocument = state.customers.find(
      (customer) => cleanDocument(customer.document) === cleanDoc,
    );
    if (byDocument) return byDocument;
  }
  const orderName = normalizeSearch(order.customer || "");
  return (
    state.customers.find(
      (customer) => normalizeSearch(customer.name || "") === orderName,
    ) || null
  );
}

export function cityFromOrder(order) {
  const customer = customerFromOrder(order);
  const customerCity = customer ? customerCityText(customer) : "";
  if (customerCity) return customerCity;
  const city = destinationCity(customer, order.address || "");
  return city && city !== "-"
    ? city.replace(/\s*\/\s*[A-Z]{2}$/i, "")
    : "NAO INFORMADO";
}

export function nextOrderId(prefix = "PV", minimum = 0) {
  const usedOrderIds = state.orders.map((order) => order.id).filter(Boolean);
  const deletedOrderIds = (state.deletedOrders || [])
    .map((record) => record.orderId || record.id)
    .filter(Boolean);
  const reusableId = (state.reusableOrderIds || [])
    .filter((id) =>
      String(id || "")
        .toUpperCase()
        .startsWith(`${prefix.toUpperCase()}-`),
    )
    .filter((id) => !usedOrderIds.includes(id))
    .filter((id) => !deletedOrderIds.includes(id))
    .sort(
      (a, b) =>
        Number(String(a).split("-").pop()) - Number(String(b).split("-").pop()),
    )[0];
  if (reusableId) return reusableId;
  const orderIdsForSequence = [...usedOrderIds, ...deletedOrderIds];
  const maxNumber = orderIdsForSequence.reduce((max, orderId) => {
    const id = String(orderId || "");
    if (!/^PVN?-\d+$/i.test(id)) return max;
    const number = Number(id.split("-").pop());
    return Number.isFinite(number) ? Math.max(max, number) : max;
  }, minimum);
  return `${prefix}-${String(maxNumber + 1).padStart(2, "0")}`;
}
