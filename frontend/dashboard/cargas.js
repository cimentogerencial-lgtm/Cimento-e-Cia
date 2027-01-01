import { cleanDriverName } from "../configuracoes/regras.js";
import { stockLocations } from "../estoque/regras.js";
import { cleanOvNumber } from "../notas/regras.js";
import { orderItems } from "../pedidos/regras.js";
import { formatQty, normalizeSearch } from "../shared/format.js";

export function isInvoiceStockEntry(entry) {
  const invoice = String(entry.invoice || "");
  return (
    invoice &&
    invoice !== "CADASTRO" &&
    !invoice.startsWith("AJ-") &&
    !invoice.startsWith("MAN-") &&
    !invoice.startsWith("TR-")
  );
}

export function dailyLoadPrimaryEntry(load) {
  return load?.entries?.[0] || load;
}

export function hasDailyLoadSlot(entry) {
  return entry.dailyLoadSlot !== "" && entry.dailyLoadSlot !== undefined && entry.dailyLoadSlot !== null;
}

export function dailyLoadGroupId(entry) {
  if (entry.isWarehouseOrder) return entry.id;
  return [
    "nota",
    entry.invoice || "",
    normalizeSearch(entry.supplier || ""),
    cleanOvNumber(entry.factoryOrder) || normalizeSearch(entry.factoryOrder || ""),
    normalizeSearch(cleanDriverName(entry.loadedBy)),
  ].join("|");
}

export function isWarehouseLoadOrder(order) {
  return (
    !order.directLoad &&
    stockLocations.includes(order.stockLocation) &&
    Boolean(cleanDriverName(order.driver))
  );
}

export function warehouseOrderPanelDate(order) {
  return order.panelDate || order.deliveryForecast || order.date;
}

export function buildWarehouseOrderLoad(order) {
  return {
    id: `order-${order.id}`,
    isWarehouseOrder: true,
    orderId: order.id,
    date: order.deliveryForecast || order.date,
    panelDate: order.panelDate,
    factoryOrder: order.id,
    products: orderItems(order).map(
      (item) => `${item.product || "-"} (${formatQty(Number(item.qty || 0))})`,
    ),
    quantity: Number(order.qty || 0),
    loadedBy: order.driver,
    location: order.stockLocation,
    dailyLoadSlot: order.dailyLoadSlot,
  };
}

export function buildDailyLoadGroups(entries) {
  const groups = new Map();
  entries.forEach((entry) => {
    const groupId = dailyLoadGroupId(entry);
    if (!groups.has(groupId)) {
      groups.set(groupId, {
        id: groupId,
        entries: [],
        date: entry.date,
        panelDate: entry.panelDate,
        issueDateTime: entry.issueDateTime,
        importedAt: entry.importedAt,
        invoice: entry.invoice,
        factoryOrder: entry.factoryOrder,
        generatedOrderId: entry.generatedOrderId,
        linkedOrderId: entry.linkedOrderId,
        loadedBy: entry.loadedBy,
        location: entry.location,
        supplier: entry.supplier,
        dailyLoadSlot: entry.dailyLoadSlot,
      });
    }
    groups.get(groupId).entries.push(entry);
  });
  return Array.from(groups.values()).map((group) => {
    const firstWithSlot = group.entries.find((entry) => hasDailyLoadSlot(entry));
    group.dailyLoadSlot = firstWithSlot?.dailyLoadSlot ?? group.dailyLoadSlot;
    group.products = group.entries.map(
      (entry) => `${entry.product || "-"} (${formatQty(Number(entry.quantity || 0))})`,
    );
    group.quantity = group.entries.reduce((sum, entry) => sum + Number(entry.quantity || 0), 0);
    return group;
  });
}
