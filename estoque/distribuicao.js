import {
  createDirectOrderFromEntry,
  createDirectOrderFromEntryGroup,
} from "../pedidos/carga-direta.js";
import { orderList } from "../pedidos/workflow.js";
import { stockView } from "./view-state.js";
import { assertStockDateUnlocked } from "./guards.js";
import {
  beginEntryDistribution,
  updateInvoiceDistributionStatus,
  invoiceLinkedOrderIds,
} from "./alocacoes.js";
import { entryAllocations, entryRemainingQuantity } from "./quantidades.js";
import { cleanDriverName } from "../configuracoes/regras.js";
import { isInvoiceStockEntry } from "../dashboard/cargas.js";
import {
  changeProductLocationQty,
  ensureStockProduct,
  findStockLocationInText,
  findStockProductByName,
  findStockProductForEntry,
  normalizeLocation,
  normalizeStockLocationOrBlank,
  productAvailableQty,
  stockLocations,
} from "./regras.js";
import { renderStockLedger } from "./movimentacoes.js";
import { cleanOvNumber } from "../notas/regras.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import {
  escapeAttr,
  escapeHtml,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

const updatingDestinationEntryIds = new Set();

function getStockEntryFilters() {
  const dateInput = qs("#stock-entry-date-filter");
  if (dateInput && !dateInput.value) dateInput.value = today;
  return {
    date: dateInput?.value || today,
    driver: normalizeSearch(qs("#stock-entry-driver-filter")?.value || ""),
    invoice: normalizeSearch(qs("#stock-entry-invoice-filter")?.value || ""),
    order: normalizeSearch(qs("#stock-entry-order-filter")?.value || ""),
    link: qs("#stock-entry-link-filter")?.value || "",
    general: normalizeSearch(qs("#stock-entry-general-filter")?.value || ""),
  };
}

function stockEntryDestinationLabel(entry) {
  const allocations = entryAllocations(entry);
  if (allocations.length) {
    const labels = allocations.map((allocation) => {
      if (allocation.type === "stock")
        return `Estoque ${allocation.location}: ${formatQty(allocation.qty)}`;
      const order = state.orders.find((item) => item.id === allocation.orderId);
      return `${allocation.orderId || "Pedido"} ${order?.customer || ""}: ${formatQty(allocation.qty)}`.trim();
    });
    const remaining = entryRemainingQuantity(entry);
    if (remaining > 0.009)
      labels.push(`Saldo sem destino: ${formatQty(remaining)}`);
    return labels.join(" | ");
  }
  const linkedOrderId = entry.generatedOrderId || entry.linkedOrderId;
  if (linkedOrderId) return `Pedido ${linkedOrderId}`;
  if (stockLocations.includes(entry.location))
    return `Estoque ${entry.location}`;
  return "Sem destino";
}

function stockEntryDestinationClass(entry) {
  if (entry.distributionStarted)
    return entryRemainingQuantity(entry) <= 0.009 ? "ok" : "danger";
  if (entry.generatedOrderId || entry.linkedOrderId) return "ok";
  if (stockLocations.includes(entry.location)) return "warn";
  return "danger";
}

function renderStockEntryDestination(entry) {
  const remaining = entryRemainingQuantity(entry);
  const complete = entry.distributionStarted && remaining <= 0.009;

  return `
    <div class="entry-destination">
      <span class="status ${stockEntryDestinationClass(entry)}">${escapeHtml(stockEntryDestinationLabel(entry))}</span>
      ${
        complete
          ? ""
          : `
        <select class="table-select" data-stock-entry-destination="${escapeAttr(entry.id)}">
          <option value=""></option>
          ${stockLocations.map((location) => `<option value="${escapeAttr(location)}">${escapeHtml(location)}</option>`).join("")}
        </select>
      `
      }
    </div>
  `;
}

function stockEntryGroupKey(entry) {
  return [
    entry.date || "",
    entry.invoice || "",
    normalizeSearch(entry.supplier || ""),
    cleanOvNumber(entry.factoryOrder) ||
      normalizeSearch(entry.factoryOrder || ""),
    normalizeSearch(cleanDriverName(entry.loadedBy || "")),
  ].join("|");
}

function groupStockEntries(entries) {
  const groups = [];
  const byKey = new Map();

  entries.forEach((entry) => {
    const key = stockEntryGroupKey(entry);
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        main: entry,
        entries: [],
        totalQty: 0,
      });
      groups.push(byKey.get(key));
    }
    const group = byKey.get(key);
    group.entries.push(entry);
    group.totalQty += Number(entry.quantity || 0);
  });

  return groups;
}

function uniqueCleanValues(values) {
  const seen = new Set();
  return values
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .filter((value) => {
      const key = normalizeSearch(value);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function renderStockEntryProducts(entries) {
  return `
    <div class="entry-products-list">
      ${entries
        .map(
          (entry) => `
        <div>
          <strong>${escapeHtml(entry.product)}</strong>
          <span>${formatQty(entry.quantity)}</span>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function renderStockEntryGroupDestinations(entries) {
  return `
    <div class="entry-group-destinations">
      ${entries
        .map(
          (entry) => `
        <div class="entry-group-destination-item">
          ${entries.length > 1 ? `<strong>${escapeHtml(entry.product)}</strong>` : ""}
          ${renderStockEntryDestination(entry)}
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function stockEntryReversibleStockAllocations(entry) {
  if (!isInvoiceStockEntry(entry)) return [];
  const allocations = entryAllocations(entry);
  const stockAllocations = allocations
    .filter((allocation) => allocation.type === "stock")
    .map((allocation) => ({
      id: allocation.id,
      direct: false,
      location:
        normalizeStockLocationOrBlank(allocation.location) ||
        findStockLocationInText(allocation.destination),
      qty: Number(allocation.qty || 0),
    }))
    .filter((allocation) => allocation.location && allocation.qty > 0);

  if (stockAllocations.length) return stockAllocations;

  const directLocation =
    normalizeStockLocationOrBlank(entry.location) ||
    findStockLocationInText(entry.destination) ||
    findStockLocationInText(entry.destino) ||
    findStockLocationInText(entry.unit) ||
    findStockLocationInText(entry.stockLocation);
  const directQty = Number(entry.quantity || 0);
  const hasOrderAllocation = allocations.some(
    (allocation) => allocation.type === "order",
  );
  if (directLocation && directQty > 0 && !hasOrderAllocation) {
    return [
      {
        id: "",
        direct: true,
        location: directLocation,
        qty: directQty,
      },
    ];
  }
  return [];
}

function renderStockEntryGroupActions(entries) {
  const reversibleEntries = entries.filter(
    (entry) => stockEntryReversibleStockAllocations(entry).length,
  );
  const pending = entries.filter((entry) => {
    if (entryRemainingQuantity(entry) <= 0.009) return false;
    const isWarehouseOnly =
      !entryAllocations(entry).length &&
      stockEntryReversibleStockAllocations(entry).some(
        (allocation) => allocation.direct,
      );
    return !isWarehouseOnly;
  });
  if (!pending.length) {
    return `
      <div class="entry-distribution-actions">
        <span class="status ok">Distribuição concluida</span>
        ${reversibleEntries
          .map(
            (entry) => `
          <button class="danger-btn" type="button" data-reverse-stock-entry="${escapeAttr(entry.id)}">
            Estornar unidade
          </button>
        `,
          )
          .join("")}
      </div>
    `;
  }
  const groupIds = pending.map((entry) => entry.id).join(",");
  const showSingleOrderOption = pending.length > 1;

  return `
    <div class="entry-distribution-actions">
      ${
        showSingleOrderOption
          ? `
        <button class="stage-btn" type="button" data-direct-order-group="${escapeAttr(groupIds)}">
          Criar pedido unico
        </button>
        <span class="muted small">Ou distribua por produto abaixo</span>
      `
          : ""
      }
      ${pending
        .map(
          (entry) => `
        <div class="entry-action-line">
          ${entries.length > 1 ? `<strong>${escapeHtml(entry.product)}</strong>` : ""}
          <span class="tag">Saldo ${formatQty(entryRemainingQuantity(entry))}</span>
          <button class="stage-btn" type="button" data-direct-order-entry="${escapeAttr(entry.id)}">
            Criar pedido deste produto
          </button>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

export function renderInvoiceDestinationsSummary() {
  const container = qs("#invoice-destinations-summary");
  if (!container) return;
  const entry = state.stockEntries.find(
    (item) => item.id === orderList.invoiceOrderFilter.entryId,
  );
  if (!entry) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  const supplier = normalizeSearch(entry.supplier);
  const invoiceEntries = state.stockEntries.filter(
    (item) =>
      item.invoice === entry.invoice &&
      normalizeSearch(item.supplier) === supplier,
  );
  const destinations = [];

  invoiceEntries.forEach((item) => {
    entryAllocations(item).forEach((allocation) => {
      if (allocation.type === "stock" && allocation.location) {
        destinations.push(`
          <span class="unit-destination-control">
            <strong>Estoque</strong>
            <select class="table-select" data-unit-destination-select="${escapeAttr(item.id)}:${escapeAttr(allocation.id)}">
              ${stockLocations.map((location) => `<option value="${escapeAttr(location)}" ${location === allocation.location ? "selected" : ""}>${escapeHtml(location)}</option>`).join("")}
            </select>
            <strong>${formatQty(allocation.qty)}</strong>
            <button class="print-btn" type="button" data-update-unit-destination="${escapeAttr(item.id)}:${escapeAttr(allocation.id)}">Alterar</button>
          </span>
        `);
      }
    });
    if (!item.distributionStarted && stockLocations.includes(item.location)) {
      destinations.push(`
        <span class="unit-destination-control">
          <strong>Estoque</strong>
          <select class="table-select" data-unit-destination-select="${escapeAttr(item.id)}:legacy">
            ${stockLocations.map((location) => `<option value="${escapeAttr(location)}" ${location === item.location ? "selected" : ""}>${escapeHtml(location)}</option>`).join("")}
          </select>
          <strong>${formatQty(item.quantity)}</strong>
          <button class="print-btn" type="button" data-update-unit-destination="${escapeAttr(item.id)}:legacy">Alterar</button>
        </span>
      `);
    }
  });

  container.hidden = !destinations.length;
  container.innerHTML = destinations.length
    ? `<div class="invoice-destination-list">${destinations.join("")}</div>`
    : "";
}

function updateInvoiceUnitDestination(entryId, allocationId, nextLocation) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry || !stockLocations.includes(nextLocation)) return;

  const isLegacy = allocationId === "legacy";
  const allocation = isLegacy
    ? null
    : entryAllocations(entry).find(
        (item) => item.id === allocationId && item.type === "stock",
      );
  if (!isLegacy && !allocation) {
    showToast("Entrada da unidade nao encontrada.");
    return;
  }

  const oldLocation = isLegacy ? entry.location : allocation.location;
  const quantity = Number(isLegacy ? entry.quantity : allocation.qty) || 0;
  if (oldLocation === nextLocation) {
    showToast("A entrada ja esta nesta unidade.");
    return;
  }
  if (!assertStockDateUnlocked(entry.date, "alterar esta entrada de unidade")) {
    renderInvoiceDestinationsSummary();
    return;
  }

  const product = findStockProductForEntry(entry);
  if (!product) {
    showToast("Produto da nota nao encontrado no estoque.");
    return;
  }
  if (Number(product.locations?.[oldLocation] || 0) < quantity) {
    showToast(
      `Nao e possivel alterar: parte deste estoque de ${oldLocation} ja foi utilizada.`,
    );
    renderInvoiceDestinationsSummary();
    return;
  }

  changeProductLocationQty(product, oldLocation, -quantity);
  changeProductLocationQty(product, nextLocation, quantity);
  if (isLegacy) entry.location = nextLocation;
  else allocation.location = nextLocation;
  saveState();
  renderAll();
  showToast(`Entrada transferida de ${oldLocation} para ${nextLocation}.`);
}

function openInvoiceOrders(entryId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) return;
  const orderIds = invoiceLinkedOrderIds(entry);
  orderList.invoiceOrderFilter.entryId = entry.id;
  orderList.invoiceOrderFilter.orderIds = orderIds;
  qs("#orders-date-start-filter").value = "";
  qs("#orders-date-end-filter").value = "";
  qs("#orders-customer-filter").value = "";
  qs("#orders-finance-filter").value = "";
  qs('[data-view="pedidos"]').click();
  orderList.renderOrders();
  qs("#orders-table")
    ?.closest(".panel")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    orderIds.length
      ? `${orderIds.length} pedido(s) e os destinos da NF ${entry.invoice}.`
      : `Destinos da NF ${entry.invoice}. Nenhum pedido vinculado.`,
  );
}

export function renderStockEntries() {
  const filters = getStockEntryFilters();
  const entries = state.stockEntries
    .filter(isInvoiceStockEntry)
    .filter((entry) => {
      const driver = normalizeSearch(cleanDriverName(entry.loadedBy));
      const invoice = normalizeSearch(entry.invoice);
      const order = normalizeSearch(
        [entry.factoryOrder, entry.ovNumber].filter(Boolean).join(" "),
      );
      const general = normalizeSearch(
        [
          entry.date,
          entry.product,
          entry.brand,
          entry.loadedBy,
          entry.invoice,
          entry.factoryOrder,
          entry.ovNumber,
          entry.location,
          stockEntryDestinationLabel(entry),
          entry.supplier,
        ].join(" "),
      );

      const dateMatches = !filters.date || entry.date === filters.date;
      const driverMatches = !filters.driver || driver.includes(filters.driver);
      const invoiceMatches =
        !filters.invoice || invoice.includes(filters.invoice);
      const orderMatches = !filters.order || order.includes(filters.order);
      const generalMatches =
        !filters.general || general.includes(filters.general);
      const allocations = entryAllocations(entry);
      const hasOrder =
        allocations.some((allocation) => allocation.type === "order") ||
        Boolean(entry.generatedOrderId || entry.linkedOrderId);
      const hasLocation =
        allocations.some((allocation) => allocation.type === "stock") ||
        (!entry.distributionStarted && stockLocations.includes(entry.location));
      const linkMatches =
        !filters.link ||
        (filters.link === "no-order" && !hasOrder) ||
        (filters.link === "no-location" && !hasLocation) ||
        (filters.link === "pending" && !hasOrder && !hasLocation) ||
        (filters.link === "stock" && !hasOrder && hasLocation) ||
        (filters.link === "linked" && hasOrder);

      return (
        dateMatches &&
        driverMatches &&
        invoiceMatches &&
        orderMatches &&
        generalMatches &&
        linkMatches
      );
    });

  const groups = groupStockEntries(entries);
  qs("#stock-entries-count").textContent = `${groups.length} entradas`;
  qs("#stock-entries-table").innerHTML = groups
    .map((group) => {
      const entry = group.main;
      const brands =
        uniqueCleanValues(group.entries.map((item) => item.brand)).join(
          " / ",
        ) || "-";
      const drivers =
        uniqueCleanValues(
          group.entries.map((item) => cleanDriverName(item.loadedBy)),
        ).join(" / ") || "-";
      const suppliers =
        uniqueCleanValues(group.entries.map((item) => item.supplier)).join(
          " / ",
        ) || "-";
      return `
    <tr>
      <td>${escapeHtml(entry.date.split("-").reverse().join("/"))}</td>
      <td>
        <button class="invoice-link-btn" type="button" title="Ver pedidos desta nota" data-stock-entry-orders="${escapeAttr(entry.id)}">
          ${escapeHtml(entry.invoice)}
        </button>
      </td>
      <td>${escapeHtml(cleanOvNumber(entry.factoryOrder) || entry.factoryOrder || "-")}</td>
      <td>${renderStockEntryGroupDestinations(group.entries)}</td>
      <td>${renderStockEntryProducts(group.entries)}</td>
      <td>${escapeHtml(brands)}</td>
      <td>${escapeHtml(drivers)}</td>
      <td class="right">${formatQty(group.totalQty)}</td>
      <td>${escapeHtml(suppliers)}</td>
      <td>${renderStockEntryGroupActions(group.entries)}</td>
    </tr>
  `;
    })
    .join("");
}

async function updateStockEntryDestination(
  entryId,
  nextLocationValue,
  select = null,
) {
  if (!entryId || updatingDestinationEntryIds.has(entryId)) return;
  updatingDestinationEntryIds.add(entryId);
  if (select) select.disabled = true;
  try {
    const entry = state.stockEntries.find((item) => item.id === entryId);
    if (!entry) return;
    if (!nextLocationValue || !stockLocations.includes(nextLocationValue)) {
      renderStockEntries();
      return;
    }
    const remaining = entryRemainingQuantity(entry);
    if (remaining <= 0.009) {
      showToast("A quantidade desta nota ja foi totalmente distribuida.");
      renderStockEntries();
      return;
    }
    if (!assertStockDateUnlocked(entry.date, "lancar esta nota no estoque")) {
      renderStockEntries();
      return;
    }

    beginEntryDistribution(entry);
    let product = findStockProductForEntry(entry);
    if (product) {
      changeProductLocationQty(product, nextLocationValue, remaining);
    } else {
      product = ensureStockProduct(
        entry.product,
        entry.supplier || entry.brand || "Fornecedor importado",
        entry.invoice,
      );
      changeProductLocationQty(product, nextLocationValue, remaining);
    }
    entryAllocations(entry).push({
      id: `ALOC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      type: "stock",
      location: nextLocationValue,
      qty: remaining,
    });
    state.movements.unshift({
      date: today,
      op: `Saldo da NF ${entry.invoice} para ${nextLocationValue}`,
      product: entry.product,
      qty: remaining,
    });
    updateInvoiceDistributionStatus(entry);
    entry.updatedAt = new Date().toISOString();

    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_SUPABASE?.enabled && !cloudSaved) {
      showCloudError(
        "Entrada de estoque mantida neste computador e aguardando confirmação do Supabase. Não feche esta página.",
      );
      showToast("Entrada ainda não confirmada pelo Supabase.");
      return;
    }
    showToast(
      `Saldo de ${formatQty(remaining)} lancado no estoque de ${nextLocationValue}.`,
    );
  } finally {
    updatingDestinationEntryIds.delete(entryId);
    if (select) select.disabled = false;
  }
}

export function reverseStockEntryToAvailable(entryId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) {
    showToast("Nota fiscal nao encontrada para estorno.");
    return;
  }
  const quantity = Number(entry.quantity || 0);
  const location = normalizeStockLocationOrBlank(entry.location);
  if (
    !isInvoiceStockEntry(entry) ||
    entry.distributionStarted ||
    !location ||
    quantity <= 0
  ) {
    showToast("Esta entrada nao esta disponivel para estorno direto.");
    return;
  }
  if (!assertStockDateUnlocked(entry.date, "estornar esta entrada")) return;

  const product =
    findStockProductForEntry(entry) || findStockProductByName(entry.product);
  if (product && productAvailableQty(product, location) < quantity) {
    showToast("Saldo insuficiente na unidade para estornar esta entrada.");
    return;
  }
  if (
    !window.confirm(
      `Estornar ${formatQty(quantity)} da NF ${entry.invoice} no estoque de ${location}?`,
    )
  ) {
    return;
  }

  if (product) changeProductLocationQty(product, location, -quantity);
  const oldLocation = location;
  entry.location = "";
  entry.generatedOrderId = "";
  entry.linkedOrderId = "";
  entry.stockPosted = false;
  entry.destination = "";
  entry.distributionStarted = false;
  entry.allocations = [];
  state.movements.unshift({
    date: today,
    op: `Estorno da NF ${entry.invoice} do estoque ${oldLocation}`,
    product: entry.product,
    qty: -quantity,
    sourceEntryId: entry.id,
    sourceInvoice: entry.invoice || "",
  });
  updateInvoiceDistributionStatus(entry);
  const entryDateFilter = qs("#stock-entry-date-filter");
  if (entryDateFilter) entryDateFilter.value = entry.date || today;
  const entryLinkFilter = qs("#stock-entry-link-filter");
  if (entryLinkFilter) entryLinkFilter.value = "";

  saveState();
  saveStateToCloudNow();
  renderAll();
  if (stockView.selectedProductId)
    renderStockLedger(stockView.selectedProductId);
  showToast(
    `Estorno realizado. NF ${entry.invoice} voltou para entradas disponiveis.`,
  );
}

export function reverseStockEntryAllocation(entryId, allocationId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) {
    showToast("Nota fiscal nao encontrada para estorno.");
    return;
  }
  const allocations = entryAllocations(entry);
  const allocationIndex = allocations.findIndex(
    (item) => item.id === allocationId && item.type === "stock",
  );
  if (allocationIndex < 0) {
    showToast("Entrada em unidade nao encontrada para estorno.");
    return;
  }
  const allocation = allocations[allocationIndex];
  const quantity = Number(allocation.qty || 0);
  const location = normalizeLocation(allocation.location);
  if (!quantity || quantity <= 0 || !stockLocations.includes(location)) {
    showToast("Entrada invalida para estorno.");
    return;
  }
  if (!assertStockDateUnlocked(entry.date, "estornar esta entrada")) return;
  if (
    !window.confirm(
      `Estornar ${formatQty(quantity)} da NF ${entry.invoice} no estoque de ${location}?`,
    )
  ) {
    return;
  }

  let product =
    findStockProductForEntry(entry) || findStockProductByName(entry.product);
  if (product) {
    changeProductLocationQty(product, location, -quantity);
  }
  allocations.splice(allocationIndex, 1);
  if (!allocations.length) {
    entry.distributionStarted = false;
    entry.location = "";
    entry.generatedOrderId = "";
    entry.linkedOrderId = "";
  }
  state.movements.unshift({
    date: today,
    op: `Estorno da NF ${entry.invoice} do estoque ${location}`,
    product: entry.product,
    qty: -quantity,
    sourceEntryId: entry.id,
    sourceInvoice: entry.invoice || "",
    allocationId,
  });
  updateInvoiceDistributionStatus(entry);
  const entryDateFilter = qs("#stock-entry-date-filter");
  if (entryDateFilter) entryDateFilter.value = entry.date || today;
  const entryLinkFilter = qs("#stock-entry-link-filter");
  if (entryLinkFilter) entryLinkFilter.value = "";

  saveState();
  saveStateToCloudNow();
  renderAll();
  if (stockView.selectedProductId)
    renderStockLedger(stockView.selectedProductId);
  showToast(
    `Estorno realizado. Saldo da NF ${entry.invoice} voltou a ficar disponivel.`,
  );
}

function reverseStockEntryWarehouseDestination(entryId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) {
    showToast("Nota fiscal nao encontrada para estorno.");
    return;
  }
  const stockAllocations = stockEntryReversibleStockAllocations(entry);
  if (!stockAllocations.length) {
    showToast("Esta nota nao tem entrada em unidade para estornar.");
    return;
  }
  if (!assertStockDateUnlocked(entry.date, "estornar esta entrada")) return;

  const totalQty = stockAllocations.reduce(
    (sum, allocation) => sum + Number(allocation.qty || 0),
    0,
  );
  const locationsText = [
    ...new Set(stockAllocations.map((allocation) => allocation.location)),
  ].join(", ");
  if (
    !window.confirm(
      `Estornar ${formatQty(totalQty)} da NF ${entry.invoice} no estoque de ${locationsText}?`,
    )
  ) {
    return;
  }

  const product =
    findStockProductForEntry(entry) || findStockProductByName(entry.product);
  stockAllocations.forEach((allocation) => {
    if (!product) return;
    const availableQty = productAvailableQty(product, allocation.location);
    const qtyToRemove = Math.min(availableQty, Number(allocation.qty || 0));
    if (qtyToRemove > 0)
      changeProductLocationQty(product, allocation.location, -qtyToRemove);
  });

  if (stockAllocations.some((allocation) => allocation.direct)) {
    entry.location = "";
    entry.generatedOrderId = "";
    entry.linkedOrderId = "";
    entry.stockPosted = false;
    entry.destination = "";
    entry.distributionStarted = false;
    entry.allocations = [];
  } else {
    const allocationIds = new Set(
      stockAllocations.map((allocation) => allocation.id),
    );
    entry.allocations = entryAllocations(entry).filter((allocation) => {
      if (allocation.type !== "stock") return true;
      return !allocationIds.has(allocation.id);
    });
    if (!entry.allocations.length) {
      entry.distributionStarted = false;
      entry.location = "";
      entry.generatedOrderId = "";
      entry.linkedOrderId = "";
      entry.stockPosted = false;
      entry.destination = "";
    }
  }

  updateInvoiceDistributionStatus(entry);
  const entryDateFilter = qs("#stock-entry-date-filter");
  if (entryDateFilter) entryDateFilter.value = entry.date || today;
  const entryLinkFilter = qs("#stock-entry-link-filter");
  if (entryLinkFilter) entryLinkFilter.value = "";

  saveState();
  saveStateToCloudNow();
  renderAll();
  if (stockView.selectedProductId)
    renderStockLedger(stockView.selectedProductId);
  showToast(
    `Estorno realizado. NF ${entry.invoice} voltou para entradas disponiveis.`,
  );
}

export function bindDistributionEvents() {
  qs("#stock-entries-table").addEventListener("click", (event) => {
    const invoiceButton = event.target.closest("[data-stock-entry-orders]");
    if (invoiceButton) {
      openInvoiceOrders(invoiceButton.dataset.stockEntryOrders);
      return;
    }
    const groupButton = event.target.closest("[data-direct-order-group]");
    if (groupButton) {
      createDirectOrderFromEntryGroup(groupButton.dataset.directOrderGroup);
      return;
    }

    const reverseEntryButton = event.target.closest(
      "[data-reverse-stock-entry]",
    );
    if (reverseEntryButton) {
      reverseStockEntryWarehouseDestination(
        reverseEntryButton.dataset.reverseStockEntry,
      );
      return;
    }
    const button = event.target.closest("[data-direct-order-entry]");
    if (!button) return;
    createDirectOrderFromEntry(button.dataset.directOrderEntry);
  });
  qs("#stock-entries-table").addEventListener("change", (event) => {
    const select = event.target.closest("[data-stock-entry-destination]");
    if (!select) return;
    updateStockEntryDestination(
      select.dataset.stockEntryDestination,
      select.value,
      select,
    );
  });
  qs("#invoice-destinations-summary").addEventListener("click", (event) => {
    const button = event.target.closest("[data-update-unit-destination]");
    if (!button) return;
    const [entryId, allocationId] =
      button.dataset.updateUnitDestination.split(":");
    const select = qs(
      `[data-unit-destination-select="${CSS.escape(`${entryId}:${allocationId}`)}"]`,
    );
    updateInvoiceUnitDestination(entryId, allocationId, select?.value || "");
  });
}
