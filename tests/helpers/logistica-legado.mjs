// Referência independente para comparar a regra anterior com a transação SQL.
import {
  changeOrderItemsStock,
  hasStockForOrderItems,
  isStockDateLocked,
  normalizeLocation,
} from "../../frontend/estoque/regras.js";
import { orderItems, orderStockDate } from "../../frontend/pedidos/regras.js";

export function transitionOrderStage(order, requestedStage) {
  const nextStage = ["Em carregamento", "Saiu para entrega"].includes(requestedStage)
    ? "Pedido"
    : requestedStage;
  if (!order || !["Pedido", "Nao entregue", "Entregue"].includes(nextStage))
    return { ok: false, reason: "stage" };
  const reverse = order.stockPosted && nextStage !== "Entregue" && !order.directLoad;
  const deliver = nextStage === "Entregue" && !order.stockPosted && !order.directLoad;
  if ((reverse || deliver) && isStockDateLocked(orderStockDate(order)))
    return { ok: false, reason: "locked", nextStage };
  if (deliver) {
    const stockCheck = hasStockForOrderItems(orderItems(order), normalizeLocation(order.stockLocation));
    if (!stockCheck.ok) return { ok: false, reason: "stock", stockCheck };
  }
  if (reverse) {
    changeOrderItemsStock(order, 1, "Estorno de entrega");
    order.stockPosted = false;
  }
  if (deliver) {
    changeOrderItemsStock(order, -1, "Entrega");
    order.stockPosted = true;
  }
  if (nextStage === "Entregue" && order.directLoad) order.stockPosted = true;
  order.deliveryStatus = nextStage;
  order.updatedAt = new Date().toISOString();
  return { ok: true, nextStage, stockReversed: Boolean(reverse) };
}
