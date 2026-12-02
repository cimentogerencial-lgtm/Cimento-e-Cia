import { state } from "../shared/store.js";
import { orderItems } from "../pedidos/regras.js";
import { entryAllocations } from "./quantidades.js";
import {
  makeEmptyLocations,
  normalizeLocation,
  normalizeProductKey,
  normalizeStockLocationOrBlank,
  stockLocations,
} from "./regras.js";

// Mesmo critério do razão: ID ou nome normalizado. Um registro só conta uma vez
// por produto, mesmo quando atende aos dois critérios.
export function calculateStockBalances(products = state.stock) {
  const byId = new Map(),
    byName = new Map(),
    balances = new Map();
  for (const product of products) {
    const name = normalizeProductKey(product.product);
    if (!byId.has(product.id)) byId.set(product.id, []);
    byId.get(product.id).push(product);
    if (name) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(product);
    }
    balances.set(product, makeEmptyLocations());
  }
  function matching(id, name, useId = true) {
    return new Set([
      ...(useId ? byId.get(id) || [] : []),
      ...(byName.get(normalizeProductKey(name)) || []),
    ]);
  }
  for (const entry of state.stockEntries) {
    const targets = matching(
      entry.productId,
      entry.product,
      Boolean(entry.productId),
    );
    if (entry.distributionStarted) {
      for (const allocation of entryAllocations(entry)) {
        if (allocation.type !== "stock") continue;
        const location = normalizeStockLocationOrBlank(allocation.location);
        if (location)
          for (const product of targets)
            balances.get(product)[location] += Number(allocation.qty || 0);
      }
    } else {
      const location = normalizeStockLocationOrBlank(entry.location);
      if (location)
        for (const product of targets)
          balances.get(product)[location] += Number(entry.quantity || 0);
    }
  }
  for (const order of state.orders) {
    if (
      order.deliveryStatus !== "Entregue" ||
      !order.stockPosted ||
      order.directLoad
    )
      continue;
    for (const item of orderItems(order)) {
      const location = normalizeLocation(
        item.stockLocation || order.stockLocation,
      );
      for (const product of matching(item.productId, item.product))
        balances.get(product)[location] -= Number(item.qty || 0);
    }
  }
  return balances;
}

export function syncStockBalances(products = state.stock) {
  const balances = calculateStockBalances(products);
  for (const [product, locations] of balances) {
    product.locations = { ...product.locations, ...locations };
    product.qty = stockLocations.reduce(
      (sum, location) => sum + locations[location],
      0,
    );
    balances.set(product, { ...locations, total: product.qty });
  }
  return balances;
}
