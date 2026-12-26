import { orderItems, orderStockDate } from "./regras.js";
import {
  changeOrderItemsStock,
  hasStockForOrderItems,
  isStockDateLocked,
} from "../estoque/regras.js";
import {
  orderHasFinancialPayment,
  replaceOpenReceivablesForOrder,
} from "../financeiro/regras.js";
import { entryAllocations, entryRemainingQuantity } from "../estoque/quantidades.js";
import { updateInvoiceDistributionStatus } from "../estoque/alocacoes.js";
import { state } from "../shared/store.js";

export function applyPreparedOrderEdit(
  order,
  {
    customer,
    product,
    qty,
    price,
    standardOrderItems,
    standardProductsLabel,
    stockLocation,
    orderUnitPrice,
    value,
    orderPayment,
    orderPaymentTerm,
    orderSalesperson,
    driver,
    freightType,
    pickupOrder,
    observation,
    sourceEntry,
    editingGroupedDirect = false,
    editedDirectItems = [],
  },
) {
  if (orderHasFinancialPayment(order.id))
    return { ok: false, reason: "financial" };
  const editingDirectLoad = Boolean(order.directLoad || order.sourceEntryId);
  const isEditingGroupedDirect = Boolean(
    editingGroupedDirect && editingDirectLoad,
  );
  const originalDirectItems = editingDirectLoad ? orderItems(order) : [];
  const originalDirectProductId = order.productId;
  const originalDirectProduct = order.product;
  const originalDirectLoadItems = Array.isArray(order.directLoadItems)
    ? order.directLoadItems.map((item) => ({ ...item }))
    : [];

  if (isEditingGroupedDirect) {
    if (
      !Array.isArray(editedDirectItems) ||
      !editedDirectItems.length ||
      editedDirectItems.some(
        (item) =>
          !Number.isFinite(item.price) ||
          item.price <= 0 ||
          !Number.isFinite(item.value),
      )
    ) {
      return { ok: false, reason: "direct-price" };
    }
  }

  if (editingDirectLoad && sourceEntry && !isEditingGroupedDirect) {
    const existingAllocation = entryAllocations(sourceEntry).find(
      (item) => item.orderId === order.id,
    );
    const availableQty =
      entryRemainingQuantity(sourceEntry) + Number(existingAllocation?.qty || 0);
    if (qty > availableQty + 0.009) {
      return { ok: false, reason: "direct-stock", availableQty };
    }
  }

  if (order.stockPosted && !order.directLoad) {
    const stockCheck = hasStockForOrderItems(
      standardOrderItems,
      stockLocation,
      { creditOrder: order },
    );
    if (!stockCheck.ok) return { ok: false, reason: "stock", stockCheck };
    changeOrderItemsStock(order, 1, "Estorno de ajuste de pedido");
    changeOrderItemsStock(
      { ...order, items: standardOrderItems, stockLocation },
      -1,
      "Ajuste de pedido",
    );
  }

  order.customerDoc = customer.document;
  order.customer = customer.name;
  order.address = customer.address;
  order.phone = customer.phone;
  if (isEditingGroupedDirect) {
    const groupedQty = editedDirectItems.reduce(
      (sum, item) => sum + Number(item.qty),
      0,
    );
    order.items = editedDirectItems.map((item) => ({ ...item }));
    order.qty = groupedQty;
    order.value =
      Math.round(
        editedDirectItems.reduce((sum, item) => sum + item.value, 0) * 100,
      ) / 100;
    order.price = groupedQty ? order.value / groupedQty : 0;
    order.directLoadItems = originalDirectLoadItems.map((item) => {
      const edited =
        editedDirectItems.find(
          (row) => row.sourceEntryId && row.sourceEntryId === item.sourceEntryId,
        ) ||
        editedDirectItems.find(
          (row) =>
            row.productId === item.productId &&
            row.product === item.product &&
            Number(row.qty) === Number(item.qty),
        );
      return edited
        ? { ...item, price: edited.price, value: edited.value }
        : item;
    });
  } else if (editingDirectLoad) {
    const directValue = qty * price;
    order.productId = originalDirectProductId || product.id;
    order.product = originalDirectProduct || product.product;
    order.qty = qty;
    order.price = price;
    order.value = directValue;
    if (originalDirectItems.length === 1) {
      order.items = [
        {
          ...originalDirectItems[0],
          qty,
          price,
          value: directValue,
        },
      ];
    } else if (originalDirectItems.length > 1) {
      order.items = order.items || [];
    } else {
      order.items = [];
    }
    order.directLoadItems = originalDirectLoadItems;
  } else {
    order.productId = product.id;
    order.product = standardProductsLabel || product.product;
    order.qty = qty;
    order.price = orderUnitPrice;
    order.value = value;
    order.items = standardOrderItems;
  }
  order.payment = orderPayment;
  order.paymentTerm = orderPaymentTerm;
  order.salesperson = orderSalesperson;
  order.driver = driver;
  order.freightType = freightType;
  order.pickupOrder = pickupOrder;
  order.observation = observation;
  order.stockLocation = editingDirectLoad ? order.stockLocation : stockLocation;
  order.updatedAt = new Date().toISOString();

  if (order.directLoad && sourceEntry && !isEditingGroupedDirect) {
    const allocation = entryAllocations(sourceEntry).find(
      (item) => item.orderId === order.id,
    );
    if (allocation) allocation.qty = qty;
    updateInvoiceDistributionStatus(sourceEntry);
  }

  replaceOpenReceivablesForOrder(order);

  return { ok: true };
}

export function deletePreparedOrder(
  orderId,
  reasonValue = "",
  deletedBy = "Operador do sistema",
) {
  const reason = String(reasonValue || "").trim();
  if (!reason) return { ok: false, reason: "reason" };
  const orderIndex = state.orders.findIndex((item) => item.id === orderId);
  if (orderIndex < 0) return { ok: false, reason: "not-found" };
  const order = state.orders[orderIndex];
  if (orderHasFinancialPayment(order.id))
    return { ok: false, reason: "financial" };
  if (
    order.stockPosted &&
    !order.directLoad &&
    isStockDateLocked(orderStockDate(order))
  ) {
    return { ok: false, reason: "locked", stockDate: orderStockDate(order) };
  }

  if (order.stockPosted && !order.directLoad) {
    changeOrderItemsStock(order, 1, "Exclusao de pedido");
    order.stockPosted = false;
  }

  state.deletedOrders.unshift({
    id: `EXC-${Date.now()}`,
    orderId: order.id,
    orderDate: order.date,
    customer: order.customer,
    value: Number(order.value || 0),
    reason,
    deletedAt: new Date().toISOString(),
    deletedBy: deletedBy || "Operador do sistema",
    order: { ...order },
  });
  state.orders.splice(orderIndex, 1);
  state.stockEntries.forEach((entry) => {
    if (Array.isArray(entry.allocations)) {
      entry.allocations = entry.allocations.filter(
        (allocation) => allocation.orderId !== orderId,
      );
      const firstOrderAllocation = entry.allocations.find(
        (allocation) => allocation.type === "order",
      );
      if (entry.generatedOrderId === orderId)
        entry.generatedOrderId = firstOrderAllocation?.orderId || "";
      if (entry.linkedOrderId === orderId)
        entry.linkedOrderId = firstOrderAllocation?.orderId || "";
      if (
        entry.sourceEntryId === order.sourceEntryId ||
        entry.id === order.sourceEntryId
      ) {
        updateInvoiceDistributionStatus(entry);
      }
    }
    if (entry.generatedOrderId === orderId) entry.generatedOrderId = "";
    if (entry.linkedOrderId === orderId) entry.linkedOrderId = "";
  });
  state.notes.forEach((note) => {
    if (Array.isArray(note.linkedOrderIds)) {
      note.linkedOrderIds = note.linkedOrderIds.filter((id) => id !== orderId);
    }
    if (note.linkedOrderId === orderId) {
      note.linkedOrderId = note.linkedOrderIds?.[0] || "";
    }
  });
  state.receivables = state.receivables.filter(
    (item) => item.origin !== orderId,
  );
  return { ok: true, order };
}
