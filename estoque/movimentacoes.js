import { isInvoiceStockEntry } from "../dashboard/dashboard.js";
import { entryAllocations } from "./distribuicao.js";
import {
  assertStockDateUnlocked,
  changeProductLocationQty,
  findStockProductByName,
  findStockProductForEntry,
  makeEmptyLocations,
  manualStockEntryDeleteKey,
  normalizeLocation,
  normalizeStockLocationOrBlank,
  productAvailableQty,
  sameProductName,
  selectedStockProductId,
  stockLocations,
  syncProductTotal,
} from "./estoque.js";
import { getLoggedUser } from "../login/login.js";
import { orderItems, orderStockDate } from "../pedidos/pedidos.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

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
        <td>${formatDateBR(entry.date)}</td>
        <td><strong>${entry.product || "-"}</strong></td>
        <td>${normalizeLocation(entry.location)}</td>
        <td>${typeLabel}</td>
        <td class="right">${formatQty(displayedQuantity)}</td>
        <td>${entry.supplier || "-"}</td>
        <td class="right"><button class="danger-btn" type="button" data-delete-manual-stock="${entry.id}">Excluir</button></td>
      </tr>
    `;
        })
        .join("")
    : `
    <tr><td colspan="7" class="center muted">Nenhum lançamento manual cadastrado.</td></tr>
  `;
}

function buildStockLedger(productId, locationOverride) {
  const product = state.stock.find((item) => item.id === productId);
  if (!product)
    return { product: null, rows: [], entries: 0, exits: 0, balance: 0 };
  const selectedLocation =
    locationOverride !== undefined
      ? locationOverride
      : qs("#stock-location-filter")?.value || "";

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
  product.locations = product.locations || makeEmptyLocations();
  const balances = stockLocations.reduce((result, location) => {
    result[location] = buildStockLedger(product.id, location).balance;
    return result;
  }, {});
  stockLocations.forEach((location) => {
    product.locations[location] = balances[location];
  });
  product.qty = stockLocations.reduce(
    (sum, location) => sum + Number(product.locations[location] || 0),
    0,
  );
  return {
    Divinopolis: Number(product.locations.Divinopolis || 0),
    Arcos: Number(product.locations.Arcos || 0),
    total: Number(product.qty || 0),
  };
}

export function renderStockLedger(productId) {
  const ledger = buildStockLedger(productId);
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
      <td>${row.date.split("-").reverse().join("/")}</td>
      <td>${row.type}</td>
      <td>${stockLedgerDocumentCell(row)}</td>
      <td>${row.party || "-"}</td>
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
  const productId = qs("#adjust-stock-product").value;
  const product = state.stock.find((item) => item.id === productId);
  if (!product) {
    showToast("Selecione um produto para transferir.");
    return;
  }

  const origin = normalizeLocation(qs("#adjust-stock-origin").value);
  const destination = normalizeLocation(qs("#adjust-stock-destination").value);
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
  if (!assertStockDateUnlocked(transferDate, "salvar transferencia de estoque"))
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

  qs("#stock-adjustment-form").reset();
  qs("#adjust-stock-date").value = today;
  qs("#stock-adjustment-panel").hidden = true;
  saveState();
  const cloudSaved = await saveStateToCloudNow();
  renderAll();
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      "A transferencia foi registrada localmente, mas ainda nao foi confirmada pelo Firebase.",
    );
    return;
  }
  showToast("Transferencia de estoque salva.");
}

export async function reverseStockTransfer(documentNumber) {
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
  const destination = normalizeStockLocationOrBlank(destinationEntry.location);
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
  state.deletedStockMovementKeys = Array.isArray(state.deletedStockMovementKeys)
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
  if (selectedStockProductId) renderStockLedger(selectedStockProductId);
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      `A transferencia ${documentNumber} foi estornada localmente, mas ainda nao foi confirmada pelo Firebase.`,
    );
    return;
  }
  showToast(`Transferencia ${documentNumber} estornada.`);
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
