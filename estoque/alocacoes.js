import { entryAllocations, entryRemainingQuantity } from "./quantidades.js";
import {
  changeProductLocationQty,
  findStockProductForEntry,
  normalizeStockLocationOrBlank,
  stockLocations,
} from "./regras.js";
import { normalizeSearch, today } from "../shared/format.js";
import { state } from "../shared/store.js";

export function invoiceLinkedOrderIds(entry) {
  const supplier = normalizeSearch(entry.supplier);
  const ids = state.stockEntries
    .filter(
      (item) =>
        item.invoice === entry.invoice &&
        normalizeSearch(item.supplier) === supplier,
    )
    .flatMap((item) => [
      ...entryAllocations(item)
        .filter((allocation) => allocation.type === "order")
        .map((allocation) => allocation.orderId),
      item.generatedOrderId,
      item.linkedOrderId,
    ])
    .filter(Boolean);

  return Array.from(new Set(ids)).filter((orderId) =>
    state.orders.some((order) => order.id === orderId),
  );
}

export function beginEntryDistribution(entry) {
  if (entry.distributionStarted) return;
  const oldLocation = stockLocations.includes(entry.location)
    ? entry.location
    : "";
  const product = findStockProductForEntry(entry);
  if (oldLocation && product) {
    changeProductLocationQty(
      product,
      oldLocation,
      -Number(entry.quantity || 0),
    );
    state.movements.unshift({
      date: today,
      op: `Inicio da distribuição NF ${entry.invoice}`,
      product: entry.product,
      qty: -Number(entry.quantity || 0),
    });
  }
  entry.location = "";
  entry.distributionStarted = true;
  entry.updatedAt = new Date().toISOString();
}

export function updateInvoiceDistributionStatus(entry) {
  // A sincronização usa updatedAt para escolher a revisão da entrada.
  const updatedAt = new Date().toISOString();
  entry.updatedAt = updatedAt;
  const supplier = normalizeSearch(entry.supplier);
  const invoiceEntries = state.stockEntries.filter(
    (item) =>
      item.invoice === entry.invoice &&
      normalizeSearch(item.supplier) === supplier,
  );
  const complete =
    invoiceEntries.length > 0 &&
    invoiceEntries.every(
      (item) =>
        item.distributionStarted && entryRemainingQuantity(item) <= 0.009,
    );
  const hasDestination = invoiceEntries.some((item) => {
    const allocations = entryAllocations(item);
    return (
      allocations.some(
        (allocation) =>
          allocation.type === "order" || allocation.type === "stock",
      ) ||
      Boolean(item.generatedOrderId || item.linkedOrderId) ||
      (!item.distributionStarted &&
        stockLocations.includes(normalizeStockLocationOrBlank(item.location)))
    );
  });
  state.notes.forEach((note) => {
    if (
      note.number === entry.invoice &&
      normalizeSearch(note.supplier) === supplier
    ) {
      note.status = complete
        ? "Distribuição concluida"
        : hasDestination
          ? "Distribuição pendente"
          : "Importada";
      note.location = "";
      note.updatedAt = new Date().toISOString();
    }
  });
}
