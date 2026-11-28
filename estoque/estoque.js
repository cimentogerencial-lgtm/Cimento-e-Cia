import {
  entryAllocations,
  renderStockEntries,
  reverseStockEntryAllocation,
  reverseStockEntryToAvailable,
  updateInvoiceDistributionStatus,
} from "./distribuicao.js";
import {
  renderStockLedger,
  reverseStockTransfer,
  syncProductBalanceFromLedger,
} from "./movimentacoes.js";
import {
  applyLastPrice,
  renderSaleProductOptions,
} from "../pedidos/formulario.js";
import { orderItems, orderStockDate } from "../pedidos/pedidos.js";
import { forgetDeletedProduct, makeProductId } from "../produtos/produtos.js";
import { qs, showToast } from "../shared/dom.js";
import { saveState, saveStateToCloudNow } from "../shared/firebase.js";
import {
  cleanDocument,
  formatDateBR,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { state } from "../shared/state.js";

export let selectedStockProductId = "";

export const stockLocations = ["Divinopolis", "Arcos"];

export function makeEmptyLocations() {
  return stockLocations.reduce((locations, location) => {
    locations[location] = 0;
    return locations;
  }, {});
}

export function normalizeLocation(value) {
  const normalized = normalizeSearch(value);
  return (
    stockLocations.find(
      (location) => normalizeSearch(location) === normalized,
    ) || "Divinopolis"
  );
}

export function normalizeStockLocationOrBlank(value) {
  const normalized = normalizeSearch(value);
  return (
    stockLocations.find(
      (location) => normalizeSearch(location) === normalized,
    ) || ""
  );
}

export function findStockLocationInText(value) {
  const normalized = normalizeSearch(value);
  if (!normalized) return "";
  return (
    stockLocations.find((location) =>
      normalized.includes(normalizeSearch(location)),
    ) || ""
  );
}

function stripStockLocationSuffixFromProductName(value) {
  let productName = String(value || "").trim();
  stockLocations.forEach((location) => {
    const escapedLocation = location.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    productName = productName.replace(
      new RegExp(`\\s*-\\s*${escapedLocation}\\s*$`, "i"),
      "",
    );
  });
  return productName.trim();
}

export function normalizeStockProductsAndEntries(targetState = state) {
  let changed = false;
  const stockList = Array.isArray(targetState.stock) ? targetState.stock : [];
  const idRedirects = new Map();
  const mergedStock = [];
  const byKey = new Map();

  stockList.forEach((product) => {
    const cleanProductName = stripStockLocationSuffixFromProductName(
      product.product,
    );
    if (cleanProductName && product.product !== cleanProductName) {
      product.product = cleanProductName;
      changed = true;
    }
    product.locations = product.locations || makeEmptyLocations();
    syncProductTotal(product);
    const key = `${normalizeProductKey(product.product)}|${normalizeSearch(product.factory || "")}`;
    if (!normalizeProductKey(product.product)) {
      mergedStock.push(product);
      return;
    }
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, product);
      mergedStock.push(product);
      return;
    }
    if (product.id && existing.id && product.id !== existing.id)
      idRedirects.set(product.id, existing.id);
    existing.locations = existing.locations || makeEmptyLocations();
    stockLocations.forEach((location) => {
      existing.locations[location] =
        Number(existing.locations[location] || 0) +
        Number(product.locations[location] || 0);
    });
    if (!existing.batch && product.batch) existing.batch = product.batch;
    if (!existing.factory && product.factory)
      existing.factory = product.factory;
    syncProductTotal(existing);
    changed = true;
  });

  if (mergedStock.length !== stockList.length) {
    targetState.stock = mergedStock;
    changed = true;
  }

  (targetState.stockEntries || []).forEach((entry) => {
    if (entry.productId && idRedirects.has(entry.productId)) {
      entry.productId = idRedirects.get(entry.productId);
      changed = true;
    }
    const cleanEntryProduct = stripStockLocationSuffixFromProductName(
      entry.product,
    );
    if (cleanEntryProduct && entry.product !== cleanEntryProduct) {
      entry.product = cleanEntryProduct;
      changed = true;
    }
  });

  (targetState.orders || []).forEach((order) => {
    if (order.productId && idRedirects.has(order.productId)) {
      order.productId = idRedirects.get(order.productId);
      changed = true;
    }
    const cleanOrderProduct = stripStockLocationSuffixFromProductName(
      order.product,
    );
    if (cleanOrderProduct && order.product !== cleanOrderProduct) {
      order.product = cleanOrderProduct;
      changed = true;
    }
    (order.items || []).forEach((item) => {
      if (item.productId && idRedirects.has(item.productId)) {
        item.productId = idRedirects.get(item.productId);
        changed = true;
      }
      const cleanItemProduct = stripStockLocationSuffixFromProductName(
        item.product,
      );
      if (cleanItemProduct && item.product !== cleanItemProduct) {
        item.product = cleanItemProduct;
        changed = true;
      }
    });
  });

  (targetState.movements || []).forEach((movement) => {
    if (movement.productId && idRedirects.has(movement.productId)) {
      movement.productId = idRedirects.get(movement.productId);
      changed = true;
    }
    const cleanMovementProduct = stripStockLocationSuffixFromProductName(
      movement.product,
    );
    if (cleanMovementProduct && movement.product !== cleanMovementProduct) {
      movement.product = cleanMovementProduct;
      changed = true;
    }
  });

  return changed;
}

export function manualStockEntryDeleteKey(entry) {
  if (!entry?.movementType) return "";
  const baseKey = [
    "manual",
    entry.date || "",
    normalizeProductKey(entry.product || ""),
    normalizeLocation(entry.location || entry.unit || ""),
    normalizeSearch(entry.movementType || ""),
    Number(entry.quantity || 0),
    normalizeSearch(entry.observation || ""),
  ].join("|");
  const uniqueMarker = String(
    entry.manualToken || entry.createdAt || "",
  ).trim();
  return uniqueMarker ? `${baseKey}|${uniqueMarker}` : baseKey;
}

export function isDeletedManualStockEntry(
  entry,
  deletedKeys = state.deletedManualStockEntryIds,
) {
  if (!entry) return false;
  const deletedSet = new Set(Array.isArray(deletedKeys) ? deletedKeys : []);
  return (
    deletedSet.has(entry.id) || deletedSet.has(manualStockEntryDeleteKey(entry))
  );
}

export function syncProductTotal(product) {
  product.locations = product.locations || makeEmptyLocations();
  stockLocations.forEach((location) => {
    const matchingKeys = Object.keys(product.locations).filter(
      (key) => normalizeSearch(key) === normalizeSearch(location),
    );
    product.locations[location] = matchingKeys.reduce(
      (sum, key) => sum + Number(product.locations[key] || 0),
      0,
    );
  });
  Object.keys(product.locations).forEach((key) => {
    if (
      !stockLocations.some(
        (location) => normalizeSearch(location) === normalizeSearch(key),
      )
    )
      return;
    const cleanLocation = normalizeLocation(key);
    if (key !== cleanLocation) delete product.locations[key];
  });
  product.qty = stockLocations.reduce(
    (sum, location) => sum + product.locations[location],
    0,
  );
}

export function productAvailableQty(product, locationValue) {
  if (!product) return 0;
  syncProductTotal(product);
  return Number(product.locations?.[normalizeLocation(locationValue)] || 0);
}

export function repairPendingOrderStockPostings() {
  let repaired = false;
  state.orders.forEach((order) => {
    if (
      order.directLoad ||
      order.deliveryStatus === "Entregue" ||
      !order.stockPosted
    )
      return;
    changeOrderItemsStock(order, 1, "Reparo de baixa pendente");
    order.stockPosted = false;
    repaired = true;
  });
  if (repaired) saveState();
}

export function normalizeDirectLoadDeliveries() {
  let changed = false;
  state.orders.forEach((order) => {
    if (!order.directLoad) return;
    if (order.deliveryStatus !== "Entregue" || !order.stockPosted) {
      order.deliveryStatus = "Entregue";
      order.stockPosted = true;
      changed = true;
    }
  });
  if (changed) saveState();
}

export function migrateLegacyEntryAllocations() {
  let changed = false;
  state.stockEntries.forEach((entry) => {
    if (entryAllocations(entry).length) return;
    const orderId = entry.generatedOrderId || entry.linkedOrderId;
    const order = orderId
      ? state.orders.find((item) => item.id === orderId)
      : null;
    if (!order?.directLoad) return;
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
    }
    entry.location = "";
    entry.distributionStarted = true;
    entry.allocations.push({
      id: `ALOC-LEGADO-${order.id}`,
      type: "order",
      orderId: order.id,
      qty: Math.min(Number(order.qty || 0), Number(entry.quantity || 0)),
    });
    updateInvoiceDistributionStatus(entry);
    changed = true;
  });
  if (changed) saveState();
}

export function changeProductLocationQty(product, locationValue, quantity) {
  const location = normalizeLocation(locationValue);
  product.locations = product.locations || makeEmptyLocations();
  product.locations[location] =
    Number(product.locations[location] || 0) + quantity;
  syncProductTotal(product);
  product.updatedAt = new Date().toISOString();
}

export function isStockDateLocked(dateValue) {
  const lockDate = String(state.stockLockDate || "");
  const date = String(dateValue || today);
  return Boolean(lockDate && date && date <= lockDate);
}

export function assertStockDateUnlocked(
  dateValue,
  actionText = "alterar o estoque",
) {
  if (!isStockDateLocked(dateValue)) return true;
  showToast(
    `Estoque travado ate ${formatDateBR(state.stockLockDate)}. Nao e possivel ${actionText} nessa data.`,
  );
  return false;
}

export function renderStockLockSettings() {
  const input = qs("#stock-lock-date");
  const status = qs("#stock-lock-status");
  const clearButton = qs("#clear-stock-lock-btn");
  if (!input || !status) return;
  if (!input.value) input.value = state.stockLockDate || today;
  status.textContent = state.stockLockDate
    ? `Travado ate ${formatDateBR(state.stockLockDate)}`
    : "Destravado";
  if (clearButton) clearButton.disabled = !state.stockLockDate;
}

function saveStockLockDate() {
  const input = qs("#stock-lock-date");
  const date = input?.value || "";
  if (!date) {
    showToast("Informe uma data para travar o estoque.");
    return;
  }
  state.stockLockDate = date;
  saveState();
  saveStateToCloudNow();
  renderStockLockSettings();
  showToast(`Estoque travado ate ${formatDateBR(date)}.`);
}

function clearStockLockDate() {
  state.stockLockDate = "";
  const input = qs("#stock-lock-date");
  if (input) input.value = today;
  saveState();
  saveStateToCloudNow();
  renderStockLockSettings();
  showToast("Trava de estoque removida.");
}

export function renderStock() {
  const term = qs("#stock-search").value.trim().toLowerCase();
  const locationFilter = qs("#stock-location-filter").value;
  const stockBody = qs("#stock-table");
  const stockHeader = stockBody.closest("table")?.querySelector("thead tr");
  const rows = state.stock.filter((item) => {
    const balance = syncProductBalanceFromLedger(item);
    const matchesTerm = [item.product, item.factory, item.batch].some((field) =>
      field.toLowerCase().includes(term),
    );
    const matchesLocation =
      !locationFilter || Number(balance[locationFilter] || 0) > 0;
    return matchesTerm && matchesLocation;
  });

  if (stockHeader) {
    stockHeader.innerHTML = locationFilter
      ? `
      <th>Produto</th>
      <th>Fabrica</th>
      <th class="right">${locationFilter}</th>
      <th></th>
    `
      : `
      <th>Produto</th>
      <th>Fabrica</th>
      <th class="right">Divinopolis</th>
      <th class="right">Arcos</th>
      <th class="right">Total</th>
      <th></th>
    `;
  }

  stockBody.innerHTML = rows
    .map((item) => {
      const balance = syncProductBalanceFromLedger(item);
      const selectedQty = locationFilter
        ? Number(balance[locationFilter] || 0)
        : balance.total;
      if (locationFilter) {
        return `
        <tr>
          <td><strong>${item.product}</strong></td>
          <td>${item.factory}</td>
          <td class="right">${formatQty(selectedQty)}</td>
          <td class="right"><button class="stock-detail-btn" type="button" data-stock-ledger="${item.id}">Detalhar</button></td>
        </tr>
      `;
      }

      return `
      <tr>
        <td><strong>${item.product}</strong></td>
        <td>${item.factory}</td>
        <td class="right">${formatQty(balance.Divinopolis)}</td>
        <td class="right">${formatQty(balance.Arcos)}</td>
        <td class="right">${formatQty(balance.total)}</td>
        <td class="right"><button class="stock-detail-btn" type="button" data-stock-ledger="${item.id}">Detalhar</button></td>
      </tr>
    `;
    })
    .join("");

  if (!selectedStockProductId && state.stock.length) {
    selectedStockProductId = state.stock[0].id;
  }

  renderSaleProductOptions();
  renderStockLedger(selectedStockProductId);
  renderStockEntries();
  applyLastPrice();
}

function findStockProductForOrderItem(item) {
  return (
    state.stock.find((product) => product.id === item.productId) ||
    findStockProductByName(item.product)
  );
}

export function findStockProductForEntry(entry) {
  if (!entry) return null;
  return (
    state.stock.find((product) => product.id === entry.productId) ||
    findStockProductByName(entry.product)
  );
}

export function hasStockForOrderItems(items, location) {
  const requestedByProduct = new Map();
  items.forEach((item) => {
    const product = findStockProductForOrderItem(item);
    if (!product) {
      requestedByProduct.set(`missing:${item.product}`, {
        product,
        qty: Number(item.qty || 0),
        name: item.product || "produto",
      });
      return;
    }
    const current = requestedByProduct.get(product.id) || {
      product,
      qty: 0,
      name: product.product,
    };
    current.qty += Number(item.qty || 0);
    requestedByProduct.set(product.id, current);
  });
  for (const item of requestedByProduct.values()) {
    const availableQty = productAvailableQty(item.product, location);
    if (!item.product || availableQty < item.qty) {
      return { ok: false, product: item.name, availableQty };
    }
  }
  return { ok: true };
}

export function changeOrderItemsStock(order, multiplier, movementLabel) {
  const location = normalizeLocation(order.stockLocation);
  orderItems(order).forEach((item) => {
    const product = findStockProductForOrderItem(item);
    if (!product) return;
    const quantity = Number(item.qty || 0) * multiplier;
    changeProductLocationQty(product, location, quantity);
    state.movements.unshift({
      date: orderStockDate(order),
      op: `${movementLabel} ${location}`,
      product: product.product,
      qty: quantity,
    });
  });
}

export function ensureStockProduct(
  productName,
  factory = "Fornecedor importado",
  batch = "",
) {
  forgetDeletedProduct({ product: productName, factory });
  let product = findStockProductByName(productName);
  if (!product) {
    product = {
      id: makeProductId(productName, factory),
      product: productName,
      factory,
      batch,
      qty: 0,
      locations: makeEmptyLocations(),
      min: 100,
    };
    state.stock.push(product);
  } else {
    product.factory = product.factory || factory;
    product.batch = product.batch || batch;
    product.locations = product.locations || makeEmptyLocations();
    syncProductTotal(product);
  }
  return product;
}

function importedStockDuplicateKey(entry) {
  if (
    !entry ||
    entry.movementType ||
    entry.generatedOrderId ||
    entry.linkedOrderId
  )
    return "";
  if (entryAllocations(entry).length) return "";
  return [
    cleanDocument(entry.invoice || entry.number || ""),
    normalizeSearch(entry.supplier || ""),
    normalizeSearch(entry.product || ""),
    Number(entry.quantity || 0),
    entry.date || "",
    normalizeLocation(entry.location || ""),
    normalizeSearch(entry.factoryOrder || ""),
    normalizeSearch(entry.loadedBy || ""),
  ].join("|");
}

export function cleanupDuplicateImportedStockEntries() {
  if (!Array.isArray(state.stockEntries) || !state.stockEntries.length)
    return false;
  const seen = new Set();
  let changed = false;
  const cleanedEntries = [];

  state.stockEntries.forEach((entry) => {
    const duplicateKey = importedStockDuplicateKey(entry);
    if (!duplicateKey || !seen.has(duplicateKey)) {
      if (duplicateKey) seen.add(duplicateKey);
      cleanedEntries.push(entry);
      return;
    }

    const product = findStockProductForEntry(entry);
    const quantity = Number(entry.quantity || 0);
    if (product && quantity > 0) {
      changeProductLocationQty(
        product,
        normalizeLocation(entry.location),
        -quantity,
      );
    }
    changed = true;
  });

  if (changed) {
    state.stockEntries = cleanedEntries;
    (state.notes || []).forEach((note) => {
      if (!Array.isArray(note.linkedOrderIds)) return;
      note.linkedOrderIds = Array.from(new Set(note.linkedOrderIds));
    });
  }
  return changed;
}

function normalizeProductKey(value) {
  return normalizeSearch(stripStockLocationSuffixFromProductName(value))
    .replace(/\b\d+(?:[.,]\d+)?\s*sacos?\b/g, "")
    .replace(/\btonelada\b/g, "ton")
    .replace(/tona/g, "ton")
    .replace(/[^a-z0-9]/g, "");
}

export function sameProductName(first, second) {
  const firstKey = normalizeProductKey(first);
  const secondKey = normalizeProductKey(second);
  return Boolean(firstKey && secondKey && firstKey === secondKey);
}

export function findStockProductByName(productName) {
  const cleanProductName = stripStockLocationSuffixFromProductName(productName);
  return (
    state.stock.find((product) =>
      sameProductName(product.product, cleanProductName),
    ) ||
    state.stock.find(
      (product) =>
        normalizeSearch(
          stripStockLocationSuffixFromProductName(product.product),
        ) === normalizeSearch(cleanProductName),
    )
  );
}

export function bindStockEvents() {
  qs("#stock-search").addEventListener("input", renderStock);
  qs("#stock-lock-date")?.addEventListener("input", renderStockLockSettings);
  qs("#save-stock-lock-btn")?.addEventListener("click", saveStockLockDate);
  qs("#clear-stock-lock-btn")?.addEventListener("click", clearStockLockDate);
  qs("#stock-location-filter").addEventListener("change", renderStock);
  ["#stock-ledger-start-date-filter", "#stock-ledger-end-date-filter"].forEach(
    (selector) => {
      qs(selector).addEventListener("input", () =>
        renderStockLedger(selectedStockProductId),
      );
    },
  );
  qs("#clear-stock-ledger-filter").addEventListener("click", () => {
    qs("#stock-ledger-start-date-filter").value = today;
    qs("#stock-ledger-end-date-filter").value = today;
    renderStockLedger(selectedStockProductId);
  });
  [
    "#stock-entry-date-filter",
    "#stock-entry-driver-filter",
    "#stock-entry-invoice-filter",
    "#stock-entry-order-filter",
    "#stock-entry-link-filter",
    "#stock-entry-general-filter",
  ].forEach((selector) => {
    qs(selector).addEventListener("input", renderStockEntries);
    qs(selector).addEventListener("change", renderStockEntries);
  });
  qs("#clear-stock-entry-filter").addEventListener("click", () => {
    [
      "#stock-entry-date-filter",
      "#stock-entry-driver-filter",
      "#stock-entry-invoice-filter",
      "#stock-entry-order-filter",
      "#stock-entry-link-filter",
      "#stock-entry-general-filter",
    ].forEach((selector) => {
      qs(selector).value = "";
    });
    qs("#stock-entry-date-filter").value = today;
    renderStockEntries();
  });
  qs("#stock-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-stock-ledger]");
    if (!button) return;
    selectedStockProductId = button.dataset.stockLedger;
    renderStockLedger(selectedStockProductId);
  });
  qs("#stock-ledger-table").addEventListener("click", (event) => {
    const button = event.target.closest(
      "[data-stock-ledger-reversal], [data-stock-ledger-entry-reversal], [data-stock-ledger-transfer-reversal]",
    );
    if (!button) return;
    event.stopPropagation();
    if (button.dataset.stockLedgerTransferReversal) {
      reverseStockTransfer(button.dataset.stockLedgerTransferReversal);
      return;
    }
    if (button.dataset.stockLedgerEntryReversal) {
      reverseStockEntryToAvailable(button.dataset.stockLedgerEntryReversal);
      return;
    }
    const [entryId, allocationId] =
      button.dataset.stockLedgerReversal.split(":");
    reverseStockEntryAllocation(entryId, allocationId);
  });
}
