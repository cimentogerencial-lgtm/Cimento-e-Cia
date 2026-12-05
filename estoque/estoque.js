import { syncStockBalances } from "./saldos.js";
import { stockView } from "./view-state.js";
import {
  renderStockEntries,
  reverseStockEntryAllocation,
  reverseStockEntryToAvailable,
} from "./distribuicao.js";
import { renderStockLedger, reverseStockTransfer } from "./movimentacoes.js";
import {
  applyLastPrice,
  renderSaleProductOptions,
} from "../pedidos/formulario.js";
import { qs, showToast } from "../shared/dom.js";
import { saveState, saveStateToCloudNow } from "../shared/sync.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  today,
} from "../shared/format.js";
import { state } from "../shared/store.js";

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
  const balances = syncStockBalances();
  const rows = state.stock.filter((item) => {
    const balance = balances.get(item);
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
      <th class="right">${escapeHtml(locationFilter)}</th>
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
      const balance = balances.get(item);
      const selectedQty = locationFilter
        ? Number(balance[locationFilter] || 0)
        : balance.total;
      if (locationFilter) {
        return `
        <tr>
          <td><strong>${escapeHtml(item.product)}</strong></td>
          <td>${escapeHtml(item.factory)}</td>
          <td class="right">${formatQty(selectedQty)}</td>
          <td class="right"><button class="stock-detail-btn" type="button" data-stock-ledger="${escapeAttr(item.id)}">Detalhar</button></td>
        </tr>
      `;
      }

      return `
      <tr>
        <td><strong>${escapeHtml(item.product)}</strong></td>
        <td>${escapeHtml(item.factory)}</td>
        <td class="right">${formatQty(balance.Divinopolis)}</td>
        <td class="right">${formatQty(balance.Arcos)}</td>
        <td class="right">${formatQty(balance.total)}</td>
        <td class="right"><button class="stock-detail-btn" type="button" data-stock-ledger="${escapeAttr(item.id)}">Detalhar</button></td>
      </tr>
    `;
    })
    .join("");

  if (!stockView.selectedProductId && state.stock.length) {
    stockView.selectedProductId = state.stock[0].id;
  }

  renderSaleProductOptions();
  renderStockLedger(stockView.selectedProductId);
  renderStockEntries();
  applyLastPrice();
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
        renderStockLedger(stockView.selectedProductId),
      );
    },
  );
  qs("#clear-stock-ledger-filter").addEventListener("click", () => {
    qs("#stock-ledger-start-date-filter").value = today;
    qs("#stock-ledger-end-date-filter").value = today;
    renderStockLedger(stockView.selectedProductId);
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
    stockView.selectedProductId = button.dataset.stockLedger;
    renderStockLedger(stockView.selectedProductId);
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
