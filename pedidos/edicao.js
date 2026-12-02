import { orderItems } from "./regras.js";
import {
  changeOrderItemsStock,
  hasStockForOrderItems,
} from "../estoque/regras.js";
import {
  orderHasFinancialPayment,
  replaceOpenReceivablesForOrder,
} from "../financeiro/regras.js";
import { entryAllocations } from "../estoque/quantidades.js";
import { updateInvoiceDistributionStatus } from "../estoque/alocacoes.js";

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
  },
) {
  if (orderHasFinancialPayment(order.id))
    return { ok: false, reason: "financial" };
  const editingDirectLoad = Boolean(order.directLoad || order.sourceEntryId);
  const originalDirectItems = editingDirectLoad ? orderItems(order) : [];
  const originalDirectProductId = order.productId;
  const originalDirectProduct = order.product;
  const originalDirectLoadItems = Array.isArray(order.directLoadItems)
    ? order.directLoadItems.map((item) => ({ ...item }))
    : [];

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
  if (editingDirectLoad) {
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

  if (order.directLoad && sourceEntry) {
    const allocation = entryAllocations(sourceEntry).find(
      (item) => item.orderId === order.id,
    );
    if (allocation) allocation.qty = qty;
    updateInvoiceDistributionStatus(sourceEntry);
  }

  replaceOpenReceivablesForOrder(order);

  return { ok: true };
}
