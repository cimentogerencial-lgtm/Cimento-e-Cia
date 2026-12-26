import { buildStockLedger } from "./razao.js";
import { stockView } from "./view-state.js";
import { assertStockDateUnlocked } from "./guards.js";
import {
  changeProductLocationQty,
  findStockProductByName,
  findStockProductForEntry,
  manualStockEntryDeleteKey,
  normalizeLocation,
  normalizeStockLocationOrBlank,
  productAvailableQty,
  sameProductName,
  syncProductTotal,
} from "./regras.js";
import { getLoggedUser } from "../shared/session.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

let savingStockAdjustment = false;
const reversingTransferDocs = new Set();

export function renderStockAdjustmentOptions() {
  const adjustmentOptions = state.stock.length
    ? state.stock
        .map((item) => {
          syncProductTotal(item);
          return `<option value="${item.id}">${item.product} - Total: ${formatQty(item.qty)}</option>`;
        })
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
  const manualOptions = state.stock.length
    ? state.stock
        .map((item) => `<option value="${item.id}">${item.product}</option>`)
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
  const adjustmentSelect = qs("#adjust-stock-product");
  const manualSelect = qs("#manual-stock-product");
  if (adjustmentSelect) adjustmentSelect.innerHTML = adjustmentOptions;
  if (manualSelect) manualSelect.innerHTML = manualOptions;
  const originSelect = qs("#adjust-stock-origin");
  const destinationSelect = qs("#adjust-stock-destination");
  if (
    originSelect &&
    destinationSelect &&
    originSelect.value === destinationSelect.value
  ) {
    destinationSelect.value =
      originSelect.value === "Divinopolis" ? "Arcos" : "Divinopolis";
  }
}

export function renderManualStockSettings() {
  const entries = state.stockEntries
    .filter((entry) => entry.movementType)
    .sort(
      (a, b) =>
        String(b.date || "").localeCompare(String(a.date || "")) ||
        String(b.id || "").localeCompare(String(a.id || "")),
    );
  const count = qs("#manual-stock-count");
  const table = qs("#manual-stock-settings-table");
  if (count) count.textContent = `${entries.length} lançamentos`;
  if (!table) return;
  table.innerHTML = entries.length
    ? entries
        .map((entry) => {
          const typeLabel =
            entry.movementType === "entrada"
              ? "Entrada"
              : entry.movementType === "saida"
                ? "Saida"
                : "Ajuste de saldo";
          const displayedQuantity =
            entry.movementType === "ajuste"
              ? Number(
                  entry.requestedQuantity ??
                    Math.abs(Number(entry.quantity || 0)),
                )
              : Math.abs(Number(entry.quantity || 0));
          return `
      <tr>
        <td>${escapeHtml(formatDateBR(entry.date))}</td>
        <td><strong>${escapeHtml(entry.product || "-")}</strong></td>
        <td>${escapeHtml(normalizeLocation(entry.location))}</td>
        <td>${escapeHtml(typeLabel)}</td>
        <td class="right">${formatQty(displayedQuantity)}</td>
        <td>${escapeHtml(entry.supplier || "-")}</td>
        <td class="right"><button class="danger-btn" type="button" data-delete-manual-stock="${escapeAttr(entry.id)}">Excluir</button></td>
      </tr>
    `;
        })
        .join("")
    : `
    <tr><td colspan="7" class="center muted">Nenhum lançamento manual cadastrado.</td></tr>
  `;
}

export function renderStockLedger(productId) {
  const ledger = buildStockLedger(
    productId,
    qs("#stock-location-filter")?.value || "",
  );
  if (!ledger.product) {
    qs("#stock-ledger-title").textContent = "Composicao do saldo";
    qs("#stock-ledger-balance").textContent = "Selecione um produto";
    qs("#stock-ledger-table").innerHTML = "";
    return;
  }

  const locationLabel = ledger.selectedLocation || "Todas as unidades";
  qs("#stock-ledger-title").textContent =
    `Composicao do saldo - ${ledger.product.product} - ${locationLabel}`;
  const ledgerStartDateInput = qs("#stock-ledger-start-date-filter");
  const ledgerEndDateInput = qs("#stock-ledger-end-date-filter");
  if (ledgerStartDateInput && !ledgerStartDateInput.value)
    ledgerStartDateInput.value = today;
  if (ledgerEndDateInput && !ledgerEndDateInput.value)
    ledgerEndDateInput.value = today;
  const startDate = ledgerStartDateInput?.value || today;
  const endDate = ledgerEndDateInput?.value || today;
  const periodStart =
    startDate && endDate && startDate > endDate ? endDate : startDate;
  const periodEnd =
    startDate && endDate && startDate > endDate ? startDate : endDate;
  const rows = ledger.rows.filter(
    (row) =>
      (!periodStart || row.date >= periodStart) &&
      (!periodEnd || row.date <= periodEnd),
  );
  const previousBalance = ledger.rows
    .filter((row) => !periodStart || row.date < periodStart)
    .reduce((sum, row) => sum + row.entry - row.exit, 0);
  const finalBalance =
    previousBalance + rows.reduce((sum, row) => sum + row.entry - row.exit, 0);
  const displayRows = [
    {
      date: periodStart || rows[0]?.date || today,
      type: "Saldo anterior",
      document: "-",
      party: "-",
      entry: 0,
      exit: 0,
      balance: previousBalance,
    },
    ...rows,
    {
      date: periodEnd || rows[rows.length - 1]?.date || today,
      type: "Saldo final",
      document: "-",
      party: "-",
      entry: 0,
      exit: 0,
      balance: finalBalance,
    },
  ];
  qs("#stock-ledger-balance").textContent =
    `Saldo anterior ${formatQty(previousBalance)} | Saldo final ${formatQty(finalBalance)} | ${rows.length} movimentações`;
  qs("#stock-ledger-table").innerHTML = displayRows.length
    ? displayRows
        .map(
          (row) => `
    <tr class="${row.isManualMovement ? "manual-adjustment-row" : ""}">
      <td>${escapeHtml(row.date.split("-").reverse().join("/"))}</td>
      <td>${escapeHtml(row.type)}</td>
      <td>${stockLedgerDocumentCell(row)}</td>
      <td>${escapeHtml(row.party || "-")}</td>
      <td class="right">${row.entry ? formatQty(row.entry) : "-"}</td>
      <td class="right">${row.exit ? formatQty(row.exit) : "-"}</td>
      <td class="right">${formatQty(row.balance)}</td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="7">Nenhuma movimentação encontrada para este produto neste período.</td>
    </tr>
  `;
}

function stockLedgerDocumentCell(row) {
  const documentLabel = escapeHtml(row.document || "-");
  if (row.canReverseStockTransfer && row.transferDocument) {
    return `
      <button class="ledger-doc-action" type="button"
        data-stock-ledger-transfer-reversal="${escapeAttr(row.transferDocument)}">
        ${documentLabel}
      </button>
    `;
  }
  if (row.canReverseStockEntry && row.sourceEntryId) {
    return `
      <button class="ledger-doc-action" type="button"
        data-stock-ledger-entry-reversal="${escapeAttr(row.sourceEntryId)}">
        ${documentLabel}
      </button>
    `;
  }
  if (
    !row.canReverseStockAllocation ||
    !row.sourceEntryId ||
    !row.allocationId
  ) {
    return `<strong>${documentLabel}</strong>`;
  }
  return `
    <button class="ledger-doc-action" type="button"
      data-stock-ledger-reversal="${escapeAttr(row.sourceEntryId)}:${escapeAttr(row.allocationId)}">
      ${documentLabel}
    </button>
  `;
}

function manualStockEntries() {
  return (state.stockEntries || []).filter((entry) => entry.movementType);
}

function manualStockNumber(invoice) {
  const match = String(invoice || "").match(/^MAN-(\d+)$/i);
  return match ? Number(match[1]) : 0;
}

function formatManualStockDocument(number) {
  return `MAN-${String(Math.max(1, Number(number || 1))).padStart(2, "0")}`;
}

function syncManualStockSequence() {
  const maxNumber = manualStockEntries().reduce(
    (max, entry) => Math.max(max, manualStockNumber(entry.invoice)),
    0,
  );
  state.manualStockSequence = Math.max(
    Number(state.manualStockSequence || 0),
    maxNumber,
  );
}

export function applyManualStockNumberMigration() {
  state.manualStockSequence = Number(state.manualStockSequence || 0);
  if (state.manualStockNumberVersion === "manual-stock-seq-v1") {
    syncManualStockSequence();
    return;
  }
  const entries = manualStockEntries()
    .slice()
    .sort(
      (a, b) =>
        String(a.date || "").localeCompare(String(b.date || "")) ||
        String(a.id || "").localeCompare(String(b.id || "")),
    );
  entries.forEach((entry, index) => {
    entry.invoice = formatManualStockDocument(index + 1);
  });
  state.manualStockSequence = entries.length;
  state.manualStockNumberVersion = "manual-stock-seq-v1";
  if (entries.length) saveState();
}

function nextManualStockDocument() {
  syncManualStockSequence();
  state.manualStockSequence += 1;
  return formatManualStockDocument(state.manualStockSequence);
}

function handleManualStockMovement(event) {
  event.preventDefault();
  const date = qs("#manual-stock-date").value || today;
  const product = state.stock.find(
    (item) => item.id === qs("#manual-stock-product").value,
  );
  const location = normalizeLocation(qs("#manual-stock-location").value);
  const type = qs("#manual-stock-type").value;
  const quantity = Number(qs("#manual-stock-quantity").value);
  const reason = qs("#manual-stock-reason").value.trim() || "Lançamento manual";

  if (!product) {
    showToast("Selecione um produto cadastrado.");
    return;
  }
  if (!["entrada", "saida"].includes(type)) {
    showToast("Selecione entrada ou saida.");
    return;
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    showToast("Informe uma quantidade valida.");
    return;
  }
  if (!assertStockDateUnlocked(date, "salvar lancamento manual")) return;

  const currentQuantity = Number(product.locations?.[location] || 0);
  const signedQuantity = type === "entrada" ? quantity : -quantity;

  if (type === "saida" && currentQuantity < quantity) {
    showToast(
      `Saldo insuficiente em ${location}. Disponivel: ${formatQty(currentQuantity)}.`,
    );
    return;
  }

  changeProductLocationQty(product, location, signedQuantity);
  const document = nextManualStockDocument();
  const entryId = `ENT-${document}-${Math.random().toString(16).slice(2, 6)}`;
  const createdAt = new Date().toISOString();
  const movementLabel = type === "entrada" ? "Entrada manual" : "Saida manual";
  state.stockEntries.unshift({
    id: entryId,
    createdAt,
    manualToken: `${entryId}-${createdAt}`,
    date,
    invoice: document,
    factoryOrder: reason,
    product: product.product,
    quantity: signedQuantity,
    requestedQuantity: quantity,
    movementType: type,
    brand: product.factory || "Lançamento manual",
    loadedBy: getLoggedUser()?.name || "Operador do sistema",
    supplier: reason,
    location,
  });
  state.movements.unshift({
    sourceId: entryId,
    date,
    op: `${movementLabel} ${location}`,
    product: product.product,
    qty: signedQuantity,
  });

  qs("#manual-stock-form").reset();
  qs("#manual-stock-date").value = today;
  qs("#manual-stock-panel").hidden = true;
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast(`${movementLabel} salvo.`);
}

function deleteManualStockMovement(entryId) {
  const entry = state.stockEntries.find(
    (item) => item.id === entryId && item.movementType,
  );
  if (!entry) return;
  const product = findStockProductForEntry(entry);
  if (!product) {
    showToast("Produto do lançamento nao encontrado.");
    return;
  }
  const location = normalizeLocation(entry.location);
  const quantity = Number(entry.quantity || 0);
  const currentQuantity = Number(product.locations?.[location] || 0);
  if (!assertStockDateUnlocked(entry.date, "excluir lancamento manual")) return;
  if (quantity > 0 && currentQuantity < quantity) {
    showToast("Nao e possivel excluir: o estorno deixaria o estoque negativo.");
    return;
  }
  if (!window.confirm(`Excluir o lançamento ${entry.invoice}?`)) return;

  changeProductLocationQty(product, location, -quantity);
  state.deletedManualStockEntryIds = Array.isArray(
    state.deletedManualStockEntryIds,
  )
    ? state.deletedManualStockEntryIds
    : [];
  const deletedManualKey = manualStockEntryDeleteKey(entry);
  if (!state.deletedManualStockEntryIds.includes(entryId))
    state.deletedManualStockEntryIds.push(entryId);
  if (
    deletedManualKey &&
    !state.deletedManualStockEntryIds.includes(deletedManualKey)
  )
    state.deletedManualStockEntryIds.push(deletedManualKey);
  state.stockEntries = state.stockEntries.filter(
    (item) =>
      item.id !== entryId &&
      manualStockEntryDeleteKey(item) !== deletedManualKey,
  );
  const movementIndex = state.movements.findIndex(
    (movement) =>
      movement.sourceId === entryId ||
      (!movement.sourceId &&
        movement.date === entry.date &&
        sameProductName(movement.product, entry.product) &&
        Number(movement.qty || 0) === quantity &&
        normalizeSearch(movement.op).includes("manual")),
  );
  if (movementIndex >= 0) state.movements.splice(movementIndex, 1);
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Lançamento excluído e saldo estornado.");
}

export function stockMovementSyncKey(item) {
  return (
    item?.id ||
    item?.sourceId ||
    `${item?.sourceInvoice || ""}-${item?.allocationId || ""}-${item?.date || ""}-${normalizeSearch(item?.op)}-${normalizeSearch(item?.product)}-${item?.qty || ""}`
  );
}

async function handleStockAdjustment(event) {
  event.preventDefault();
  if (savingStockAdjustment) return;
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  savingStockAdjustment = true;
  if (submitButton) submitButton.disabled = true;
  try {
    const productId = qs("#adjust-stock-product").value;
    const product = state.stock.find((item) => item.id === productId);
    if (!product) {
      showToast("Selecione um produto para transferir.");
      return;
    }

    const origin = normalizeLocation(qs("#adjust-stock-origin").value);
    const destination = normalizeLocation(
      qs("#adjust-stock-destination").value,
    );
    const quantity = Number(qs("#adjust-stock-quantity").value || 0);
    const transferDate = qs("#adjust-stock-date").value || today;
    const reason =
      qs("#adjust-stock-reason").value.trim() || "Transferencia entre unidades";
    if (quantity <= 0) {
      showToast("Informe uma quantidade maior que zero.");
      return;
    }
    if (origin === destination) {
      showToast("A origem e o destino precisam ser diferentes.");
      return;
    }
    if (
      !assertStockDateUnlocked(transferDate, "salvar transferencia de estoque")
    )
      return;

    if (Number(product.locations?.[origin] || 0) < quantity) {
      showToast(
        "Saldo insuficiente na unidade de origem para fazer a transferencia.",
      );
      return;
    }

    changeProductLocationQty(product, origin, -quantity);
    changeProductLocationQty(product, destination, quantity);
    const document = `TR-${Date.now().toString().slice(-6)}`;
    const operator = getLoggedUser()?.name || "Operador do sistema";
    state.stockEntries.unshift(
      {
        id: `ENT-${document}-DEST-${Math.random().toString(16).slice(2, 6)}`,
        date: transferDate,
        invoice: document,
        factoryOrder: reason,
        product: product.product,
        quantity,
        brand: product.factory || "Transferencia",
        loadedBy: operator,
        supplier: `${reason} / Origem ${origin}`,
        location: destination,
      },
      {
        id: `ENT-${document}-ORIG-${Math.random().toString(16).slice(2, 6)}`,
        date: transferDate,
        invoice: document,
        factoryOrder: reason,
        product: product.product,
        quantity: -quantity,
        brand: product.factory || "Transferencia",
        loadedBy: operator,
        supplier: `${reason} / Destino ${destination}`,
        location: origin,
      },
    );
    state.movements.unshift({
      date: transferDate,
      sourceInvoice: document,
      op: `Transferencia ${origin} para ${destination}`,
      product: product.product,
      qty: quantity,
    });

    form.reset();
    qs("#adjust-stock-date").value = today;
    qs("#stock-adjustment-panel").hidden = true;
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_SUPABASE?.enabled && !cloudSaved) {
      showCloudError(
        "A transferencia foi registrada localmente, mas ainda nao foi confirmada pelo Supabase.",
      );
      return;
    }
    showToast("Transferencia de estoque salva.");
  } finally {
    savingStockAdjustment = false;
    if (submitButton) submitButton.disabled = false;
  }
}

export async function reverseStockTransfer(documentNumber) {
  if (!documentNumber || reversingTransferDocs.has(documentNumber)) return;
  reversingTransferDocs.add(documentNumber);
  try {
    const transferEntries = state.stockEntries.filter(
      (entry) => entry.invoice === documentNumber,
    );
    if (transferEntries.length < 2) {
      showToast("Transferencia nao encontrada para estorno.");
      return;
    }

    const destinationEntry = transferEntries.find(
      (entry) => Number(entry.quantity || 0) > 0,
    );
    const originEntry = transferEntries.find(
      (entry) => Number(entry.quantity || 0) < 0,
    );
    if (!destinationEntry || !originEntry) {
      showToast("Transferencia incompleta para estorno.");
      return;
    }

    const quantity = Number(destinationEntry.quantity || 0);
    const destination = normalizeStockLocationOrBlank(
      destinationEntry.location,
    );
    const origin = normalizeStockLocationOrBlank(originEntry.location);
    if (!quantity || quantity <= 0 || !destination || !origin) {
      showToast("Transferencia invalida para estorno.");
      return;
    }
    if (
      !assertStockDateUnlocked(
        destinationEntry.date,
        "estornar esta transferencia",
      )
    )
      return;

    const product =
      findStockProductForEntry(destinationEntry) ||
      findStockProductByName(destinationEntry.product);
    if (product && productAvailableQty(product, destination) < quantity) {
      showToast(
        "Saldo insuficiente no destino para estornar esta transferencia.",
      );
      return;
    }
    if (
      !window.confirm(
        `Estornar a transferencia ${documentNumber} de ${formatQty(quantity)}?`,
      )
    )
      return;

    if (product) {
      changeProductLocationQty(product, destination, -quantity);
      changeProductLocationQty(product, origin, quantity);
    }
    state.deletedManualStockEntryIds = Array.isArray(
      state.deletedManualStockEntryIds,
    )
      ? state.deletedManualStockEntryIds
      : [];
    transferEntries.forEach((entry) => {
      if (entry.id && !state.deletedManualStockEntryIds.includes(entry.id))
        state.deletedManualStockEntryIds.push(entry.id);
    });
    state.stockEntries = state.stockEntries.filter(
      (entry) => entry.invoice !== documentNumber,
    );
    const transferMovements = state.movements.filter(
      (movement) =>
        normalizeSearch(movement.op).includes("transferencia") &&
        normalizeSearch(movement.op).includes(normalizeSearch(origin)) &&
        normalizeSearch(movement.op).includes(normalizeSearch(destination)) &&
        normalizeSearch(movement.product) ===
          normalizeSearch(destinationEntry.product) &&
        Number(movement.qty || 0) === quantity,
    );
    state.deletedStockMovementKeys = Array.isArray(
      state.deletedStockMovementKeys,
    )
      ? state.deletedStockMovementKeys
      : [];
    transferMovements.forEach((movement) => {
      const key = stockMovementSyncKey(movement);
      if (key && !state.deletedStockMovementKeys.includes(key))
        state.deletedStockMovementKeys.push(key);
    });
    const deletedMovementKeys = new Set(state.deletedStockMovementKeys);
    state.movements = state.movements.filter(
      (movement) => !deletedMovementKeys.has(stockMovementSyncKey(movement)),
    );

    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (stockView.selectedProductId)
      renderStockLedger(stockView.selectedProductId);
    if (window.CIMENTO_SUPABASE?.enabled && !cloudSaved) {
      showCloudError(
        `A transferencia ${documentNumber} foi estornada localmente, mas ainda nao foi confirmada pelo Supabase.`,
      );
      return;
    }
    showToast(`Transferencia ${documentNumber} estornada.`);
  } finally {
    reversingTransferDocs.delete(documentNumber);
  }
}

export function bindStockMovementEvents() {
  qs("#manual-stock-settings-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-manual-stock]");
    if (button) deleteManualStockMovement(button.dataset.deleteManualStock);
  });
  qs("#adjust-stock-btn").addEventListener("click", () => {
    renderStockAdjustmentOptions();
    qs("#adjust-stock-date").value = qs("#adjust-stock-date").value || today;
    qs("#manual-stock-panel").hidden = true;
    qs("#stock-adjustment-panel").hidden = !qs("#stock-adjustment-panel")
      .hidden;
  });
  qs("#adjust-stock-origin").addEventListener("change", () => {
    const origin = qs("#adjust-stock-origin").value;
    const destination = qs("#adjust-stock-destination");
    if (destination.value === origin)
      destination.value = origin === "Divinopolis" ? "Arcos" : "Divinopolis";
  });
  qs("#adjust-stock-destination").addEventListener("change", () => {
    const destination = qs("#adjust-stock-destination").value;
    const origin = qs("#adjust-stock-origin");
    if (origin.value === destination)
      origin.value = destination === "Divinopolis" ? "Arcos" : "Divinopolis";
  });
  qs("#stock-adjustment-form").addEventListener(
    "submit",
    handleStockAdjustment,
  );
  qs("#cancel-stock-adjustment").addEventListener("click", () => {
    qs("#stock-adjustment-form").reset();
    qs("#adjust-stock-date").value = today;
    qs("#stock-adjustment-panel").hidden = true;
  });
  qs("#add-stock-btn").addEventListener("click", () => {
    renderStockAdjustmentOptions();
    qs("#stock-adjustment-panel").hidden = true;
    const panel = qs("#manual-stock-panel");
    panel.hidden = !panel.hidden;
    if (!panel.hidden)
      qs("#manual-stock-date").value = qs("#manual-stock-date").value || today;
  });
  qs("#manual-stock-form").addEventListener(
    "submit",
    handleManualStockMovement,
  );
  qs("#cancel-manual-stock").addEventListener("click", () => {
    qs("#manual-stock-form").reset();
    qs("#manual-stock-date").value = today;
    qs("#manual-stock-panel").hidden = true;
  });
}
