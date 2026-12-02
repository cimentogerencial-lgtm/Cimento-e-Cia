import { syncStockBalances } from "./saldos.js";
import { isInvoiceStockEntry } from "../dashboard/cargas.js";
import { entryAllocations } from "./quantidades.js";
import {
  normalizeLocation,
  normalizeStockLocationOrBlank,
  sameProductName,
  stockLocations,
} from "./regras.js";
import { orderItems, orderStockDate } from "../pedidos/regras.js";
import { normalizeSearch } from "../shared/format.js";
import { state } from "../shared/store.js";

export function buildStockLedger(productId, selectedLocation = "") {
  const product = state.stock.find((item) => item.id === productId);
  if (!product)
    return { product: null, rows: [], entries: 0, exits: 0, balance: 0 };
  const entries = state.stockEntries
    .filter((entry) => {
      const sameProductId = entry.productId && entry.productId === product.id;
      const sameProductNameMatch = sameProductName(
        entry.product,
        product.product,
      );
      return sameProductId || sameProductNameMatch;
    })
    .flatMap((entry) => {
      if (entry.distributionStarted) {
        return entryAllocations(entry)
          .filter((allocation) => {
            if (allocation.type !== "stock") return false;
            const allocationLocation = normalizeStockLocationOrBlank(
              allocation.location,
            );
            return (
              allocationLocation &&
              (!selectedLocation || allocationLocation === selectedLocation)
            );
          })
          .map((allocation) => {
            const allocationLocation = normalizeStockLocationOrBlank(
              allocation.location,
            );
            return {
              date: entry.date,
              type: "Entrada distribuida",
              document: entry.invoice,
              party: `${entry.supplier || entry.loadedBy || "-"} / ${allocationLocation}`,
              location: allocationLocation,
              sourceEntryId: entry.id,
              allocationId: allocation.id,
              canReverseStockAllocation: true,
              manualEntryId: "",
              isManualMovement: false,
              entry: Number(allocation.qty || 0),
              exit: 0,
            };
          });
      }
      const quantity = Number(entry.quantity || 0);
      const location = normalizeStockLocationOrBlank(entry.location);
      if (!location) return [];
      if (selectedLocation && location !== selectedLocation) return [];
      const isTransferEntry =
        String(entry.invoice || "").startsWith("TR-") &&
        (normalizeSearch(entry.supplier).includes("origem") ||
          normalizeSearch(entry.supplier).includes("destino"));
      return [
        {
          date: entry.date,
          type:
            entry.movementType === "entrada"
              ? "Entrada manual"
              : entry.movementType === "saida"
                ? "Saida manual"
                : entry.movementType === "ajuste"
                  ? "Ajuste manual"
                  : isTransferEntry
                    ? quantity < 0
                      ? "Transferencia saida"
                      : "Transferencia entrada"
                    : quantity < 0
                      ? "Ajuste de saida"
                      : "Entrada",
          document: entry.invoice,
          party: `${entry.supplier || entry.loadedBy || "-"} / ${location}`,
          location,
          sourceEntryId: entry.id,
          canReverseStockEntry:
            isInvoiceStockEntry(entry) &&
            quantity > 0 &&
            stockLocations.includes(
              normalizeStockLocationOrBlank(entry.location),
            ),
          canReverseStockTransfer: isTransferEntry,
          transferDocument: entry.invoice,
          manualEntryId: entry.movementType ? entry.id : "",
          isManualMovement: Boolean(entry.movementType),
          entry: quantity > 0 ? quantity : 0,
          exit: quantity < 0 ? Math.abs(quantity) : 0,
        },
      ];
    });

  const exits = state.orders
    .filter(
      (order) =>
        order.deliveryStatus === "Entregue" &&
        order.stockPosted &&
        !order.directLoad,
    )
    .flatMap((order) =>
      orderItems(order)
        .filter(
          (item) =>
            item.productId === productId ||
            sameProductName(item.product, product.product),
        )
        .filter(
          (item) =>
            !selectedLocation ||
            normalizeLocation(item.stockLocation || order.stockLocation) ===
              selectedLocation,
        )
        .map((item) => {
          const location = normalizeLocation(
            item.stockLocation || order.stockLocation,
          );
          return {
            date: orderStockDate(order),
            type: "Pedido entregue",
            document: order.id,
            party: `${order.customer} / ${location}`,
            location,
            entry: 0,
            exit: Number(item.qty || 0),
          };
        }),
    );

  const rows = [...entries, ...exits].sort((a, b) => {
    const dateCompare = a.date.localeCompare(b.date);
    if (dateCompare !== 0) return dateCompare;
    return a.type.localeCompare(b.type);
  });

  let balance = 0;
  rows.forEach((row) => {
    balance += row.entry - row.exit;
    row.balance = balance;
  });

  return {
    product,
    rows,
    entries: entries.reduce((sum, row) => sum + row.entry, 0),
    exits: exits.reduce((sum, row) => sum + row.exit, 0),
    balance,
    selectedLocation,
  };
}

export function syncProductBalanceFromLedger(product) {
  if (!product) return { Divinopolis: 0, Arcos: 0, total: 0 };
  return syncStockBalances([product]).get(product);
}
