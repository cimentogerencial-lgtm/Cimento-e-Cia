import { cleanDriverName } from "../configuracoes/configuracoes.js";
import { isInvoiceStockEntry } from "../dashboard/dashboard.js";
import {
  assertStockDateUnlocked,
  changeProductLocationQty,
  ensureStockProduct,
  findStockLocationInText,
  findStockProductByName,
  findStockProductForEntry,
  isStockDateLocked,
  normalizeLocation,
  normalizeStockLocationOrBlank,
  productAvailableQty,
  selectedStockProductId,
  stockLocations,
} from "./estoque.js";
import { renderStockLedger } from "./movimentacoes.js";
import { cleanOvNumber } from "../notas/notas.js";
import {
  distributionDraft,
  editingOrderId,
  renderSaleProductOptions,
  resetSaleForm,
  setSaleExtraItemsVisible,
  updateDirectLoadItemTotals,
} from "../pedidos/formulario.js";
import { invoiceOrderFilter, renderOrders } from "../pedidos/pedidos.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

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
      <span class="status ${stockEntryDestinationClass(entry)}">${stockEntryDestinationLabel(entry)}</span>
      ${
        complete
          ? ""
          : `
        <select class="table-select" data-stock-entry-destination="${entry.id}">
          <option value=""></option>
          ${stockLocations.map((location) => `<option value="${location}">${location}</option>`).join("")}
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
          <strong>${entry.product}</strong>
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
          ${entries.length > 1 ? `<strong>${entry.product}</strong>` : ""}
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
          <button class="danger-btn" type="button" data-reverse-stock-entry="${entry.id}">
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
          ${entries.length > 1 ? `<strong>${entry.product}</strong>` : ""}
          <span class="tag">Saldo ${formatQty(entryRemainingQuantity(entry))}</span>
          <button class="stage-btn" type="button" data-direct-order-entry="${entry.id}">
            Criar pedido deste produto
          </button>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

export function entryAllocations(entry) {
  if (!Array.isArray(entry.allocations)) entry.allocations = [];
  return entry.allocations;
}

function entryAllocatedQuantity(entry) {
  return entryAllocations(entry).reduce(
    (sum, allocation) => sum + Number(allocation.qty || 0),
    0,
  );
}

export function entryRemainingQuantity(entry) {
  return Math.max(
    0,
    Number(entry.quantity || 0) - entryAllocatedQuantity(entry),
  );
}

function invoiceLinkedOrderIds(entry) {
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

export function renderInvoiceDestinationsSummary() {
  const container = qs("#invoice-destinations-summary");
  if (!container) return;
  const entry = state.stockEntries.find(
    (item) => item.id === invoiceOrderFilter.entryId,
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
            <select class="table-select" data-unit-destination-select="${item.id}:${allocation.id}">
              ${stockLocations.map((location) => `<option value="${location}" ${location === allocation.location ? "selected" : ""}>${location}</option>`).join("")}
            </select>
            <strong>${formatQty(allocation.qty)}</strong>
            <button class="print-btn" type="button" data-update-unit-destination="${item.id}:${allocation.id}">Alterar</button>
          </span>
        `);
      }
    });
    if (!item.distributionStarted && stockLocations.includes(item.location)) {
      destinations.push(`
        <span class="unit-destination-control">
          <strong>Estoque</strong>
          <select class="table-select" data-unit-destination-select="${item.id}:legacy">
            ${stockLocations.map((location) => `<option value="${location}" ${location === item.location ? "selected" : ""}>${location}</option>`).join("")}
          </select>
          <strong>${formatQty(item.quantity)}</strong>
          <button class="print-btn" type="button" data-update-unit-destination="${item.id}:legacy">Alterar</button>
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
  invoiceOrderFilter.entryId = entry.id;
  invoiceOrderFilter.orderIds = orderIds;
  qs("#orders-date-start-filter").value = "";
  qs("#orders-date-end-filter").value = "";
  qs("#orders-customer-filter").value = "";
  qs("#orders-finance-filter").value = "";
  qs('[data-view="pedidos"]').click();
  renderOrders();
  qs("#orders-table")
    ?.closest(".panel")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    orderIds.length
      ? `${orderIds.length} pedido(s) e os destinos da NF ${entry.invoice}.`
      : `Destinos da NF ${entry.invoice}. Nenhum pedido vinculado.`,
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
      <td>${entry.date.split("-").reverse().join("/")}</td>
      <td>
        <button class="invoice-link-btn" type="button" title="Ver pedidos desta nota" data-stock-entry-orders="${entry.id}">
          ${entry.invoice}
        </button>
      </td>
      <td>${cleanOvNumber(entry.factoryOrder) || entry.factoryOrder || "-"}</td>
      <td>${renderStockEntryGroupDestinations(group.entries)}</td>
      <td>${renderStockEntryProducts(group.entries)}</td>
      <td>${brands}</td>
      <td>${drivers}</td>
      <td class="right">${formatQty(group.totalQty)}</td>
      <td>${suppliers}</td>
      <td>${renderStockEntryGroupActions(group.entries)}</td>
    </tr>
  `;
    })
    .join("");
}

export function setSaleProductLocked(locked = false) {
  const productInput = qs("#sale-product");
  if (!productInput) return;
  productInput.disabled = Boolean(locked);
  productInput.title = locked
    ? "Produto bloqueado porque este pedido esta vinculado a nota fiscal."
    : "";
}

function saleCustomerHasDestination() {
  const documentValue = cleanDocument(qs("#customer-document")?.value || "");
  const customerName = String(qs("#customer-name")?.value || "").trim();
  // Para distribuicao de carga, o campo de busca pode ficar com texto antigo.
  // O destino deve ser considerado cliente somente quando CPF/CNPJ ou nome estiverem preenchidos.
  return Boolean(documentValue || customerName);
}

export function directLoadStockDestination() {
  const hasDirectLoad = !qs("#direct-load-info")?.hidden;
  const distributionActive = Boolean(
    distributionDraft.enabled ||
    currentDirectLoadEntries().some((entry) => entry.distributionStarted),
  );
  if (!hasDirectLoad || !distributionActive) return "";
  if (saleCustomerHasDestination()) return "";
  const location = normalizeLocation(
    qs("#sale-stock-location")?.value || "Divinopolis",
  );
  return stockLocations.includes(location) ? location : "Divinopolis";
}

export function currentDirectLoadEntries(entry = null) {
  const grouped = distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((item) => item.id === entryId))
    .filter(Boolean);
  if (grouped.length) return grouped;
  if (entry) return [entry];
  if (distributionDraft.entryId) {
    const sourceEntry = state.stockEntries.find(
      (item) => item.id === distributionDraft.entryId,
    );
    return sourceEntry ? [sourceEntry] : [];
  }
  return [];
}

function renderDirectLoadDistributionLedger(entries = []) {
  const container = qs("#direct-load-distribution-ledger");
  if (!container) return;
  const validEntries = entries.filter(Boolean);
  if (!validEntries.length) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }
  const rows = [];
  validEntries.forEach((entry) => {
    entryAllocations(entry).forEach((allocation) => {
      if (allocation.type === "stock") {
        rows.push({
          product: entry.product,
          destination: `Estoque ${allocation.location || "-"}`,
          qty: allocation.qty,
        });
        return;
      }
      const order = state.orders.find((item) => item.id === allocation.orderId);
      rows.push({
        product: entry.product,
        destination: `${allocation.orderId || "Pedido"} - ${order?.customer || allocation.customer || "Cliente"}`,
        qty: allocation.qty,
      });
    });
  });
  const totalQty = validEntries.reduce(
    (sum, entry) => sum + Number(entry.quantity || 0),
    0,
  );
  const allocatedQty = validEntries.reduce(
    (sum, entry) => sum + entryAllocatedQuantity(entry),
    0,
  );
  const remainingQty = validEntries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );
  const productSummaryHtml = validEntries
    .map(
      (entry) => `
    <div>
      <strong>${escapeHtml(entry.product || "-")}:</strong>
      total ${formatQty(entry.quantity)} |
      salvo ${formatQty(entryAllocatedQuantity(entry))} |
      saldo ${formatQty(entryRemainingQuantity(entry))}
    </div>
  `,
    )
    .join("");
  const rowsHtml = rows.length
    ? rows
        .map(
          (row) => `
        <tr>
          <td>${escapeHtml(row.product || "-")}</td>
          <td>${escapeHtml(row.destination || "-")}</td>
          <td class="right">${formatQty(row.qty)}</td>
        </tr>
      `,
        )
        .join("")
    : `<tr><td colspan="3">Nenhuma parte salva ainda.</td></tr>`;

  container.hidden = false;
  container.innerHTML = `
    <strong>Distribuicao da nota</strong>
    <div class="direct-load-distribution-summary">
      Total da nota: ${formatQty(totalQty)} |
      Salvo: ${formatQty(allocatedQty)} |
      Saldo restante: ${formatQty(remainingQty)}
      ${validEntries.length > 1 ? `<div class="direct-load-product-summary">${productSummaryHtml}</div>` : ""}
    </div>
    ${
      rows.length && remainingQty > 0.009
        ? `
      <div class="direct-load-distribution-guidance">
        Parte salva. Informe o proximo cliente ou deixe o cliente em branco para enviar o saldo para Arcos/Divinopolis.
      </div>
    `
        : ""
    }
    <table>
      <thead>
        <tr>
          <th>Produto</th>
          <th>Destino salvo</th>
          <th>Quantidade</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function setFieldRequired(selector, required) {
  const field = qs(selector);
  if (field) field.required = Boolean(required);
}

function setFieldLabelVisible(selector, visible) {
  const field = qs(selector);
  const label = field?.closest("label");
  if (label) label.hidden = !visible;
}

export function updateDirectLoadDestinationMode() {
  const hasDirectLoad = !qs("#direct-load-info")?.hidden;
  const distributionActive = Boolean(
    distributionDraft.enabled ||
    currentDirectLoadEntries().some((entry) => entry.distributionStarted),
  );
  const stockLocation =
    hasDirectLoad && distributionActive ? directLoadStockDestination() : "";
  const isStock = Boolean(stockLocation);
  const customerSection = qs(".sale-customer-section");
  if (customerSection) customerSection.hidden = isStock && !distributionActive;
  setFieldLabelVisible('[name="price"]', !isStock);
  setFieldLabelVisible('[name="payment"]', !isStock);
  setFieldLabelVisible('[name="salesperson"]', !isStock);
  setFieldLabelVisible('[name="driver"]', !isStock);
  qs("#toggle-freight-return")?.toggleAttribute("hidden", isStock);
  qs(".last-sale-info")?.toggleAttribute("hidden", isStock);
  setFieldRequired('[name="document"]', !isStock);
  setFieldRequired('[name="customer"]', !isStock);
  setFieldRequired('[name="salesperson"]', !isStock);
  setFieldRequired('[name="price"]', !isStock);
  const priceInput = qs('[name="price"]');
  if (priceInput) {
    priceInput.disabled = isStock;
    if (isStock) priceInput.value = "0.00";
  }
  const paymentInput = qs('[name="payment"]');
  if (paymentInput) paymentInput.disabled = isStock;
  const salespersonInput = qs('[name="salesperson"]');
  if (salespersonInput) salespersonInput.disabled = isStock;
  const stockSelect = qs("#sale-stock-location");
  if (stockSelect) {
    if (hasDirectLoad && distributionActive) {
      stockSelect.disabled = !isStock;
      stockSelect.title = isStock
        ? "Selecione a unidade que recebera o saldo da carga."
        : "Unidade bloqueada porque esta parte esta destinada a cliente.";
    } else if (hasDirectLoad) {
      stockSelect.disabled = true;
      stockSelect.title = "Unidade bloqueada em carga direta sem distribuicao.";
    } else {
      stockSelect.disabled = false;
      stockSelect.title = "";
    }
    if (isStock) stockSelect.value = stockLocation;
  }
  const submit = qs("#sale-submit-btn");
  if (submit && hasDirectLoad && !editingOrderId) {
    submit.textContent = distributionActive
      ? "Salvar parte"
      : "Salvar pedido vinculado";
  }
}

export function sendDirectLoadQuantityToStock(stockLocation, qty) {
  const sourceEntry = distributionDraft.entryId
    ? state.stockEntries.find((entry) => entry.id === distributionDraft.entryId)
    : null;
  const sourceEntryGroup = distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((entry) => entry.id === entryId))
    .filter(Boolean);
  const entries = sourceEntryGroup.length
    ? sourceEntryGroup
    : sourceEntry
      ? [sourceEntry]
      : [];
  if (!entries.length) {
    showToast("Nota vinculada nao encontrada.");
    return false;
  }
  if (entries.some((entry) => isStockDateLocked(entry.date))) {
    showToast(
      `Estoque travado ate ${formatDateBR(state.stockLockDate)}. Nao e possivel mandar esta carga ao estoque nessa data.`,
    );
    return false;
  }
  const groupedRows =
    sourceEntryGroup.length > 1 ? directLoadGroupedRows() : [];
  const allocationItems =
    sourceEntryGroup.length > 1
      ? groupedRows.filter((item) => item.qty > 0.009)
      : [];
  const totalAvailable = entries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );
  if (!qty || qty <= 0) {
    showToast("Informe uma quantidade maior que zero.");
    return false;
  }
  if (sourceEntryGroup.length > 1 && !allocationItems.length) {
    showToast("Informe a quantidade de pelo menos um produto da nota.");
    return false;
  }
  const invalidGroupedQty = groupedRows.find(
    (item) => item.qty < 0 || item.qty > item.remaining + 0.009,
  );
  if (invalidGroupedQty) {
    showToast(
      `Quantidade invalida para ${invalidGroupedQty.product}. Saldo disponivel: ${formatQty(invalidGroupedQty.remaining)}.`,
    );
    return false;
  }
  if (!sourceEntryGroup.length && qty > totalAvailable + 0.009) {
    showToast(
      `Quantidade maior que o saldo disponivel da nota: ${formatQty(totalAvailable)}.`,
    );
    return false;
  }
  const allocations = allocationItems.length
    ? allocationItems.map((item) => ({
        entry: entries.find((entry) => entry.id === item.sourceEntryId),
        qty: item.qty,
      }))
    : [
        {
          entry: entries[0],
          qty: Math.min(qty, entryRemainingQuantity(entries[0])),
        },
      ];

  for (const item of allocations) {
    if (!item.entry || item.qty <= 0) continue;
    if (item.qty > entryRemainingQuantity(item.entry) + 0.009) {
      showToast(
        `Quantidade maior que o saldo disponivel para ${item.entry.product}: ${formatQty(entryRemainingQuantity(item.entry))}.`,
      );
      return false;
    }
  }

  allocations.forEach((item) => {
    if (!item.entry || item.qty <= 0.009) return;
    beginEntryDistribution(item.entry);
    const allocationId = `ALOC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    let product =
      findStockProductForEntry(item.entry) ||
      findStockProductByName(item.entry.product);
    if (!product)
      product = ensureStockProduct(
        item.entry.product,
        item.entry.supplier || item.entry.brand || "Fornecedor importado",
        item.entry.invoice,
      );
    changeProductLocationQty(product, stockLocation, item.qty);
    entryAllocations(item.entry).push({
      id: allocationId,
      type: "stock",
      location: stockLocation,
      qty: item.qty,
      sourceEntryId: item.entry.id,
      sourceInvoice: item.entry.invoice || "",
      sourceFactoryOrder: item.entry.factoryOrder || "",
      product: item.entry.product || "",
      supplier: item.entry.supplier || "",
      createdAt: new Date().toISOString(),
    });
    state.movements.unshift({
      date: today,
      op: `Distribuicao NF ${item.entry.invoice} para estoque ${stockLocation}`,
      product: item.entry.product,
      qty: item.qty,
      sourceEntryId: item.entry.id,
      sourceInvoice: item.entry.invoice || "",
      sourceFactoryOrder: item.entry.factoryOrder || "",
      allocationId,
    });
    updateInvoiceDistributionStatus(item.entry);
  });

  const remainingIds = entries
    .filter((entry) => entryRemainingQuantity(entry) > 0.009)
    .map((entry) => entry.id);
  resetSaleForm();
  saveState();
  renderAll();
  if (remainingIds.length > 1) {
    createDirectOrderFromEntryGroup(remainingIds.join(","));
    showToast(
      `Quantidade enviada para ${stockLocation}. Continue distribuindo o saldo restante.`,
    );
  } else if (remainingIds.length === 1) {
    createDirectOrderFromEntry(remainingIds[0]);
    showToast(
      `Quantidade enviada para ${stockLocation}. Continue distribuindo o saldo restante.`,
    );
  } else {
    showToast(
      `Quantidade enviada para o estoque de ${stockLocation}. Distribuicao concluida.`,
    );
  }
  return true;
}

export function showDirectLoadInfo(
  invoice = "",
  factoryOrder = "",
  entry = null,
) {
  const panel = qs("#direct-load-info");
  if (!panel) return;
  const hasDirectLoad = Boolean(invoice || factoryOrder);
  panel.hidden = !hasDirectLoad;
  setSaleProductLocked(hasDirectLoad);
  qs("#direct-load-invoice").value = invoice || "Nao informado";
  qs("#direct-load-factory-order").value = factoryOrder || "Nao informado";
  const distributionButton = qs("#enable-load-distribution");
  const distributionStatus = qs("#direct-load-distribution-status");
  const directEntries = currentDirectLoadEntries(entry);
  const distributionActive = Boolean(
    distributionDraft.enabled ||
    directEntries.some((item) => item.distributionStarted),
  );
  const totalRemaining = directEntries.reduce(
    (sum, item) => sum + entryRemainingQuantity(item),
    0,
  );
  if (distributionButton) {
    distributionButton.hidden = !hasDirectLoad;
    distributionButton.disabled = distributionActive;
    distributionButton.textContent = distributionActive
      ? "Distribuicao ativada"
      : "Distribuir carga";
  }
  if (distributionStatus) {
    distributionStatus.textContent = distributionActive
      ? `Distribuicao ativa. Informe cliente, quantidade e valor; ou deixe cliente em branco e selecione Arcos/Divinopolis para mandar ao estoque. Saldo disponivel: ${formatQty(totalRemaining)}.`
      : "O pedido utilizara todo o saldo restante da nota.";
  }
  renderDirectLoadDistributionLedger(hasDirectLoad ? directEntries : []);
  updateDirectLoadDestinationMode();
}

export function renderDirectLoadItems(entries = []) {
  const panel = qs("#direct-load-items-panel");
  const table = qs("#direct-load-items-table");
  if (!panel || !table) return;
  const items = entries.filter(
    (entry) => entry && entryRemainingQuantity(entry) > 0.009,
  );
  panel.hidden = items.length <= 1;
  if (items.length <= 1) {
    table.innerHTML = "";
    return;
  }
  table.innerHTML = items
    .map((entry) => {
      const qty = entryRemainingQuantity(entry);
      const distributionActive = Boolean(
        distributionDraft.enabled ||
        items.some((item) => item.distributionStarted),
      );
      const defaultQty = distributionActive ? 0 : qty;
      return `
      <tr>
        <td>${escapeHtml(entry.product)}</td>
        <td>
          <input class="direct-load-item-qty" type="number" min="0" max="${qty}" step="1" value="${defaultQty}" data-direct-item-qty-input="${escapeAttr(entry.id)}" />
        </td>
        <td>
          <input class="direct-load-item-price" type="number" min="0.01" step="0.01" value="0.00" data-direct-item-price="${escapeAttr(entry.id)}" />
        </td>
        <td class="right" data-direct-item-total="${escapeAttr(entry.id)}">R$ 0,00</td>
      </tr>
    `;
    })
    .join("");
}

export function directLoadGroupedRows() {
  return distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((entry) => entry.id === entryId))
    .filter((entry) => entry && entryRemainingQuantity(entry) > 0.009)
    .map((entry) => {
      const remaining = entryRemainingQuantity(entry);
      const qtyInput = qs(
        `[data-direct-item-qty-input="${CSS.escape(entry.id)}"]`,
      );
      const input = qs(`[data-direct-item-price="${CSS.escape(entry.id)}"]`);
      const qty = Number(qtyInput?.value || 0);
      const price = Number(input?.value || 0);
      const product = findStockProductForEntry(entry);
      return {
        sourceEntryId: entry.id,
        productId: product?.id || "",
        product: entry.product,
        qty,
        remaining,
        price,
        value: qty * price,
      };
    });
}

export function directLoadGroupedItems() {
  return directLoadGroupedRows().filter((item) => item.qty > 0.009);
}

export function createDirectOrderFromEntry(entryId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) return;
  const remaining = entryRemainingQuantity(entry);
  if (remaining <= 0.009) {
    showToast("A quantidade desta nota ja foi totalmente distribuida.");
    return;
  }
  const product =
    findStockProductForEntry(entry) ||
    findStockProductByName(entry.product) ||
    ensureStockProduct(
      entry.product,
      entry.supplier || entry.brand || "Fornecedor importado",
      entry.invoice || "",
    );
  entry.productId = product.id;

  resetSaleForm();
  distributionDraft.entryId = entry.id;
  distributionDraft.enabled = Boolean(entry.distributionStarted);
  setSaleExtraItemsVisible(false);
  qs('[data-view="pedidos"]').click();
  qs("#sale-product").value = product.id;
  setSaleProductLocked(true);
  qs("#sale-stock-location").value = "Divinopolis";
  qs("#sale-stock-location").disabled = true;
  qs('[name="driver"]').value = cleanDriverName(entry.loadedBy) || "";
  qs('[name="quantity"]').value = remaining;
  qs('[name="quantity"]').max = remaining;
  qs('[name="price"]').value = "0.00";
  qs("#sale-form-title").textContent = `Novo pedido pela NF-e ${entry.invoice}`;
  qs("#sale-edit-tag").textContent = "Vinculado a nota";
  qs("#sale-submit-btn").textContent = "Salvar pedido vinculado";
  showDirectLoadInfo(entry.invoice || "", entry.factoryOrder || "", entry);
  renderSaleProductOptions();
  qs("#sale-product").value = product.id;
  setSaleProductLocked(true);
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    `Pedido aberto como carga direta. Saldo disponivel: ${formatQty(remaining)}.`,
  );
}

export function createDirectOrderFromEntryGroup(entryIdsValue) {
  const entries = String(entryIdsValue || "")
    .split(",")
    .map((entryId) => state.stockEntries.find((item) => item.id === entryId))
    .filter((entry) => entry && entryRemainingQuantity(entry) > 0.009);
  if (!entries.length) {
    showToast("A quantidade desta nota ja foi totalmente distribuida.");
    return;
  }
  const firstEntry = entries[0];
  entries.forEach((entry) => {
    const product =
      findStockProductForEntry(entry) ||
      findStockProductByName(entry.product) ||
      ensureStockProduct(
        entry.product,
        entry.supplier || entry.brand || "Fornecedor importado",
        entry.invoice || "",
      );
    entry.productId = product.id;
  });
  const firstProduct = findStockProductForEntry(firstEntry);
  const totalRemaining = entries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );

  resetSaleForm();
  distributionDraft.entryId = firstEntry.id;
  distributionDraft.entryIds = entries.map((entry) => entry.id);
  distributionDraft.enabled = entries.some(
    (entry) => entry.distributionStarted,
  );
  setSaleExtraItemsVisible(false);
  qs('[data-view="pedidos"]').click();
  qs("#sale-product").value = firstProduct.id;
  setSaleProductLocked(true);
  qs("#sale-stock-location").value = "Divinopolis";
  qs("#sale-stock-location").disabled = true;
  qs('[name="driver"]').value = cleanDriverName(firstEntry.loadedBy) || "";
  qs('[name="quantity"]').value = totalRemaining;
  qs('[name="quantity"]').max = totalRemaining;
  qs('[name="price"]').value = "0.00";
  qs("#sale-form-title").textContent =
    `Novo pedido unico pela NF-e ${firstEntry.invoice}`;
  qs("#sale-edit-tag").textContent = "Vinculado a nota";
  qs("#sale-submit-btn").textContent = "Salvar pedido unico";
  showDirectLoadInfo(
    firstEntry.invoice || "",
    firstEntry.factoryOrder || "",
    firstEntry,
  );
  renderDirectLoadItems(entries);
  updateDirectLoadItemTotals();
  renderSaleProductOptions();
  qs("#sale-product").value = firstProduct.id;
  setSaleProductLocked(true);
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    `Pedido unico aberto com ${entries.length} produto(s). Saldo total: ${formatQty(totalRemaining)}.`,
  );
}

async function updateStockEntryDestination(entryId, nextLocationValue) {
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
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      "Entrada de estoque mantida neste computador e aguardando confirmação do Firebase. Não feche esta página.",
    );
    showToast("Entrada ainda não confirmada pelo Firebase.");
    return;
  }
  showToast(
    `Saldo de ${formatQty(remaining)} lancado no estoque de ${nextLocationValue}.`,
  );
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
  if (selectedStockProductId) renderStockLedger(selectedStockProductId);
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
  if (selectedStockProductId) renderStockLedger(selectedStockProductId);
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
  if (selectedStockProductId) renderStockLedger(selectedStockProductId);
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
