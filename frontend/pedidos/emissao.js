import { state } from "../shared/store.js";
import { normalizeSearch } from "../shared/format.js";
import { makeEmptyLocations, syncProductTotal } from "../estoque/regras.js";
import {
  beginEntryDistribution,
  updateInvoiceDistributionStatus,
} from "../estoque/alocacoes.js";
import {
  entryAllocations,
  entryRemainingQuantity,
} from "../estoque/quantidades.js";
import { buildReceivablesForOrder } from "../financeiro/regras.js";

// Recebe o pedido já validado pela tela. Não lê formulário nem dispara persistência.
export function postPreparedOrder(
  order,
  {
    product,
    stockQtyBeforeOrder,
    sourceEntry = null,
    sourceEntryGroup = [],
    groupedDirectItems = [],
  } = {},
) {
  if (state.orders.some((item) => item.id === order.id))
    throw new Error("Número de pedido já utilizado.");
  const { id, qty, stockLocation, directLoad: isDirectLoad } = order;
  state.orders.unshift(order);
  if (!isDirectLoad) {
    product.locations = product.locations || makeEmptyLocations();
    product.locations[stockLocation] = stockQtyBeforeOrder;
    syncProductTotal(product);
    order.stockPosted = false;
    order.deliveryStatus = "Pedido";
  }
  if (sourceEntry) {
    const allocationEntries = sourceEntryGroup.length
      ? sourceEntryGroup
      : [sourceEntry];
    const groupedItemByEntryId = new Map(
      groupedDirectItems.map((item) => [item.sourceEntryId, item]),
    );
    allocationEntries.forEach((entry) => {
      const allocationQty = groupedItemByEntryId.has(entry.id)
        ? Number(groupedItemByEntryId.get(entry.id).qty || 0)
        : sourceEntryGroup.length
          ? entryRemainingQuantity(entry)
          : Math.min(qty, entryRemainingQuantity(entry));
      if (allocationQty <= 0.009) return;
      beginEntryDistribution(entry);
      entryAllocations(entry).push({
        id: `ALOC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        type: "order",
        orderId: id,
        qty: allocationQty,
        customer: order.customer,
        customerDoc: order.customerDoc,
        sourceEntryId: entry.id,
        sourceInvoice: entry.invoice || "",
        sourceFactoryOrder: entry.factoryOrder || "",
        product: entry.product || "",
        createdAt: new Date().toISOString(),
      });
      entry.generatedOrderId = id;
      entry.linkedOrderId = id;
      state.notes.forEach((note) => {
        if (
          note.number === entry.invoice &&
          normalizeSearch(note.supplier) === normalizeSearch(entry.supplier)
        ) {
          note.linkedOrderIds = Array.isArray(note.linkedOrderIds)
            ? note.linkedOrderIds
            : [];
          if (!note.linkedOrderIds.includes(id)) note.linkedOrderIds.push(id);
          note.linkedOrderId = id;
        }
      });
      updateInvoiceDistributionStatus(entry);
    });
  }
  state.receivables.unshift(...buildReceivablesForOrder(order));
}
