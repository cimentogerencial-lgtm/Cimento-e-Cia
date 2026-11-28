import { cleanDriverName } from "../configuracoes/configuracoes.js";
import {
  entryAllocations,
  entryRemainingQuantity,
} from "../estoque/distribuicao.js";
import { stockLocations } from "../estoque/estoque.js";
import { receivableBalance } from "../financeiro/financeiro.js";
import { cleanOvNumber } from "../notas/notas.js";
import { qs, showToast } from "../shared/dom.js";
import { saveState } from "../shared/firebase.js";
import { formatQty, money, normalizeSearch, today } from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

export function renderDashboard() {
  const openSales = state.receivables.reduce(
    (sum, item) => sum + receivableBalance(item),
    0,
  );

  const overdue = state.receivables.reduce((sum, item) => {
    const balance = receivableBalance(item);
    return balance > 0 && item.due && item.due < today ? sum + balance : sum;
  }, 0);

  qs("#finance-open").textContent = money.format(openSales);
  const financeOverdue = qs("#finance-overdue");
  if (financeOverdue) financeOverdue.textContent = money.format(overdue);

  renderDailyLoadBoard();
}

export function isInvoiceStockEntry(entry) {
  const invoice = String(entry.invoice || "");
  return (
    invoice &&
    invoice !== "CADASTRO" &&
    !invoice.startsWith("AJ-") &&
    !invoice.startsWith("MAN-") &&
    !invoice.startsWith("TR-")
  );
}

function dailyLoadCardClass(load) {
  const isWarehouseOrder = Boolean(load?.isWarehouseOrder);
  const entry = dailyLoadPrimaryEntry(load);
  const noteEntries = load?.entries?.length ? load.entries : [entry];
  const allocations = noteEntries.flatMap((item) => entryAllocations(item));
  if (
    noteEntries.some(
      (item) =>
        item.distributionStarted && entryRemainingQuantity(item) > 0.009,
    )
  )
    return "issue";
  if (allocations.some((allocation) => allocation.type === "order"))
    return "linked";
  if (allocations.some((allocation) => allocation.type === "stock"))
    return "stock";
  const linkedOrderId = entry.generatedOrderId || entry.linkedOrderId;
  const hasLocation = stockLocations.includes(entry.location);
  if (linkedOrderId) return "linked";
  if (isWarehouseOrder) return "stock";
  if (hasLocation) return "stock";
  return "issue";
}

export function dailyLoadPrimaryEntry(load) {
  return load?.entries?.[0] || load;
}

function dailyLoadDriverKey(entry) {
  entry = dailyLoadPrimaryEntry(entry);
  return normalizeSearch(cleanDriverName(entry.loadedBy));
}

function dailyLoadDriverMatches(entry, driverName) {
  return dailyLoadDriverKey(entry).includes(normalizeSearch(driverName));
}

function assignDailyLoadEntry(
  slots,
  entry,
  preferredSlots,
  allowFallback = false,
) {
  const slotIndex = preferredSlots.find((index) => !slots[index]);
  if (slotIndex !== undefined) {
    slots[slotIndex] = entry;
    return true;
  }
  if (!allowFallback) return false;
  const fallbackIndex = slots.findIndex((slot) => !slot);
  if (fallbackIndex >= 0) {
    slots[fallbackIndex] = entry;
    return true;
  }
  return false;
}

function hasDailyLoadSlot(entry) {
  return (
    entry.dailyLoadSlot !== "" &&
    entry.dailyLoadSlot !== undefined &&
    entry.dailyLoadSlot !== null
  );
}

function dailyLoadGroupId(entry) {
  if (entry.isWarehouseOrder) return entry.id;
  return [
    "nota",
    entry.invoice || "",
    normalizeSearch(entry.supplier || ""),
    cleanOvNumber(entry.factoryOrder) ||
      normalizeSearch(entry.factoryOrder || ""),
    normalizeSearch(cleanDriverName(entry.loadedBy)),
  ].join("|");
}

function dailyLoadDestinationLabels(load) {
  const entries = load?.entries?.length
    ? load.entries
    : [dailyLoadPrimaryEntry(load)];
  const allocations = entries.flatMap((entry) => entryAllocations(entry));
  if (allocations.length) {
    const labels = allocations.map((allocation) => {
      if (allocation.type === "stock") {
        return `Estoque ${allocation.location}: ${formatQty(allocation.qty)}`;
      }
      const order = state.orders.find((item) => item.id === allocation.orderId);
      return `${allocation.orderId || "Pedido"} ${order?.customer || "Cliente nao informado"}: ${formatQty(allocation.qty)}`;
    });
    const pending = entries.reduce(
      (sum, entry) => sum + entryRemainingQuantity(entry),
      0,
    );
    if (pending > 0.009)
      labels.push(`Saldo sem destino: ${formatQty(pending)}`);
    return labels;
  }
  const entry = dailyLoadPrimaryEntry(load);
  const linkedOrderId = entry.generatedOrderId || entry.linkedOrderId;
  const order = linkedOrderId
    ? state.orders.find((item) => item.id === linkedOrderId)
    : null;
  if (order) return [`${order.id} ${order.customer}`];
  if (stockLocations.includes(entry.location))
    return [`Estoque ${entry.location}`];
  return ["Sem destino"];
}

export function isWarehouseLoadOrder(order) {
  return (
    !order.directLoad &&
    stockLocations.includes(order.stockLocation) &&
    Boolean(cleanDriverName(order.driver))
  );
}

export function warehouseOrderPanelDate(order) {
  return order.panelDate || order.deliveryForecast || order.date;
}

export function buildDailyLoadGroups(entries) {
  const groups = new Map();
  entries.forEach((entry) => {
    const groupId = dailyLoadGroupId(entry);
    if (!groups.has(groupId)) {
      groups.set(groupId, {
        id: groupId,
        entries: [],
        date: entry.date,
        panelDate: entry.panelDate,
        issueDateTime: entry.issueDateTime,
        importedAt: entry.importedAt,
        invoice: entry.invoice,
        factoryOrder: entry.factoryOrder,
        generatedOrderId: entry.generatedOrderId,
        linkedOrderId: entry.linkedOrderId,
        loadedBy: entry.loadedBy,
        location: entry.location,
        supplier: entry.supplier,
        dailyLoadSlot: entry.dailyLoadSlot,
      });
    }
    groups.get(groupId).entries.push(entry);
  });
  return Array.from(groups.values()).map((group) => {
    const firstWithSlot = group.entries.find((entry) =>
      hasDailyLoadSlot(entry),
    );
    group.dailyLoadSlot = firstWithSlot?.dailyLoadSlot ?? group.dailyLoadSlot;
    group.products = group.entries.map(
      (entry) =>
        `${entry.product || "-"} (${formatQty(Number(entry.quantity || 0))})`,
    );
    group.quantity = group.entries.reduce(
      (sum, entry) => sum + Number(entry.quantity || 0),
      0,
    );
    return group;
  });
}

function organizeDailyLoadSlots(entries) {
  const slots = Array.from({ length: 24 }, () => null);
  const sortedEntries = [...entries].sort((a, b) => {
    const firstDate = String(a.issueDateTime || a.date || a.importedAt || "");
    const secondDate = String(b.issueDateTime || b.date || b.importedAt || "");
    const dateOrder = firstDate.localeCompare(secondDate);
    if (dateOrder !== 0) return dateOrder;
    return String(a.invoice || a.id || "").localeCompare(
      String(b.invoice || b.id || ""),
    );
  });
  const fixedDrivers = [
    { name: "hailton", slots: [0, 4] },
    { name: "reginaldo", slots: [1, 5] },
    { name: "antonio", slots: [2, 6] },
    { name: "daniel", slots: [3, 7] },
    { name: "vicente", slots: [8] },
    { name: "agnaldo", slots: [10] },
    { name: "alison", slots: [11] },
    { name: "doralicio", slots: [12] },
    { name: "nelio", slots: [13] },
    { name: "sergio", slots: [14] },
    { name: "rander", slots: [15] },
  ];
  const usedEntries = new Set();

  sortedEntries
    .filter(
      (entry) =>
        hasDailyLoadSlot(entry) &&
        Number.isInteger(Number(entry.dailyLoadSlot)) &&
        Number(entry.dailyLoadSlot) >= 0 &&
        Number(entry.dailyLoadSlot) < slots.length,
    )
    .forEach((entry) => {
      const slotIndex = Number(entry.dailyLoadSlot);
      if (!slots[slotIndex]) {
        slots[slotIndex] = entry;
        usedEntries.add(entry);
      }
    });

  fixedDrivers.forEach((driver) => {
    sortedEntries
      .filter(
        (entry) =>
          !usedEntries.has(entry) && dailyLoadDriverMatches(entry, driver.name),
      )
      .forEach((entry) => {
        if (assignDailyLoadEntry(slots, entry, driver.slots, false))
          usedEntries.add(entry);
      });
  });

  sortedEntries
    .filter((entry) => !usedEntries.has(entry))
    .forEach((entry) => {
      if (assignDailyLoadEntry(slots, entry, [18, 19], false))
        usedEntries.add(entry);
    });

  return slots;
}

function dashboardDateNumber(dateValue) {
  const parts = String(dateValue || "")
    .split("-")
    .map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part)))
    return NaN;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000;
}

function datePartsFromIso(dateValue) {
  const parts = String(dateValue || "")
    .split("-")
    .map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part)))
    return null;
  return { year: parts[0], month: parts[1], day: parts[2] };
}

function isoFromUtcDate(date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function easterSundayIso(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDaysIso(dateValue, days) {
  const parts = datePartsFromIso(dateValue);
  if (!parts) return "";
  const date = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + days),
  );
  return isoFromUtcDate(date);
}

function nationalHolidaySet(year) {
  const easter = easterSundayIso(year);
  return new Set([
    `${year}-01-01`,
    `${year}-04-21`,
    `${year}-05-01`,
    `${year}-09-07`,
    `${year}-10-12`,
    `${year}-11-02`,
    `${year}-11-15`,
    `${year}-11-20`,
    `${year}-12-25`,
    addDaysIso(easter, -2),
  ]);
}

function isBusinessDay(dateValue) {
  const parts = datePartsFromIso(dateValue);
  if (!parts) return false;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const dayOfWeek = date.getUTCDay();
  if (dayOfWeek === 0 || dayOfWeek === 6) return false;
  return !nationalHolidaySet(parts.year).has(isoFromUtcDate(date));
}

function businessDaysAfter(startDateValue, endDateValue) {
  let current = addDaysIso(startDateValue, 1);
  const endNumber = dashboardDateNumber(endDateValue);
  if (!current || !Number.isFinite(endNumber)) return NaN;
  let count = 0;
  while (dashboardDateNumber(current) <= endNumber) {
    if (isBusinessDay(current)) count += 1;
    current = addDaysIso(current, 1);
  }
  return count;
}

function dashboardDateLockInfo(dateValue) {
  const date = String(dateValue || today);
  const override = state.dashboardLockOverrides?.[date];
  if (typeof override === "boolean") {
    return {
      locked: override,
      source: override ? "manual" : "manual-unlock",
    };
  }
  const age = businessDaysAfter(date, today);
  const shouldLock = Number.isFinite(age) && age >= 2;
  return {
    locked: shouldLock,
    source: shouldLock ? "automatic" : "open",
  };
}

function isDashboardDateLocked(dateValue) {
  return dashboardDateLockInfo(dateValue).locked;
}

export function renderDashboardLockSettings() {
  const dateInput = qs("#dashboard-lock-date");
  const button = qs("#dashboard-config-lock-btn");
  const status = qs("#dashboard-lock-status");
  if (!dateInput || !button || !status) return;
  if (!dateInput.value) dateInput.value = today;
  const info = dashboardDateLockInfo(dateInput.value);
  status.textContent =
    info.source === "automatic"
      ? "Travado automaticamente"
      : info.source === "manual"
        ? "Travado manualmente"
        : info.source === "manual-unlock"
          ? "Destravado manualmente"
          : "Destravado";
  button.textContent = info.locked ? "Destravar painel" : "Travar painel";
  button.classList.toggle("active", info.locked);
  button.setAttribute("aria-pressed", String(info.locked));
}

function toggleDashboardDateLock() {
  const dateInput = qs("#dashboard-lock-date");
  const date = dateInput?.value || today;
  const nextLocked = !isDashboardDateLocked(date);
  if (
    !state.dashboardLockOverrides ||
    typeof state.dashboardLockOverrides !== "object"
  ) {
    state.dashboardLockOverrides = {};
  }
  state.dashboardLockOverrides[date] = nextLocked;
  saveState();
  renderDashboardLockSettings();
  renderDailyLoadBoard();
  showToast(
    nextLocked ? "Painel da data travado." : "Painel da data destravado.",
  );
}

function unresolvedLoadDates() {
  const groups = buildDailyLoadGroups(
    state.stockEntries.filter(isInvoiceStockEntry),
  );
  return Array.from(
    new Set(
      groups
        .filter((load) => dailyLoadCardClass(load) === "issue")
        .map((load) => {
          const entry = dailyLoadPrimaryEntry(load);
          return entry.panelDate || entry.date || "";
        })
        .filter((date) => date && date < today),
    ),
  ).sort();
}

function renderDailyLoadAlert(selectedDate) {
  const alert = qs("#daily-load-alert");
  if (!alert) return;
  const dates = selectedDate === today ? unresolvedLoadDates() : [];
  alert.hidden = !dates.length;
  alert.textContent = dates.length
    ? `CARGA SEM DESTINO: ${dates.map((date) => date.split("-").reverse().join("/")).join(", ")}`
    : "";
}

function renderDailyLoadBoard() {
  const dateInput = qs("#daily-load-date");
  if (!dateInput) return;
  if (!dateInput.value) dateInput.value = today;
  const locked = isDashboardDateLocked(dateInput.value);
  qs("#daily-load-grid")?.classList.toggle("locked", locked);
  renderDailyLoadAlert(dateInput.value);

  const entries = state.stockEntries.filter(
    (entry) =>
      isInvoiceStockEntry(entry) &&
      (entry.panelDate || entry.date) === dateInput.value,
  );
  const groups = buildDailyLoadGroups(entries).slice(0, 24);

  qs("#daily-load-count").textContent = `${groups.length} cargas`;
  const slots = organizeDailyLoadSlots(groups);
  qs("#daily-load-grid").innerHTML = slots
    .map((load, index) => {
      if (!load) {
        return `
        <article class="load-card empty" data-load-slot="${index}">
          <strong>Carga ${String(index + 1).padStart(2, "0")}</strong>
          <span>Vazio</span>
        </article>
      `;
      }

      const entry = dailyLoadPrimaryEntry(load);
      const order = load.isWarehouseOrder
        ? state.orders.find((item) => item.id === load.orderId)
        : null;
      const customerLabel =
        load.isWarehouseOrder && order
          ? `${order.id} ${order.customer}`
          : dailyLoadDestinationLabels(load).join("<br>");
      return `
      <article class="load-card ${dailyLoadCardClass(load)}" draggable="${locked ? "false" : "true"}" data-load-entry="${load.id}" data-load-slot="${index}">
        <div class="load-card-head">
          <strong>Carga ${String(index + 1).padStart(2, "0")}</strong>
          <span>${load.isWarehouseOrder ? `Estoque ${entry.location}` : `NF ${entry.invoice || "-"}`}</span>
        </div>
        <dl>
          <div><dt>Data</dt><dd>${entry.date.split("-").reverse().join("/")}</dd></div>
          <div><dt>Data painel</dt><dd><input class="load-date-input" type="date" value="${entry.panelDate || entry.date}" data-load-panel-date="${load.id}" ${locked ? "disabled" : ""} /></dd></div>
          <div><dt>Pedido fabrica</dt><dd>${cleanOvNumber(entry.factoryOrder) || entry.factoryOrder || "-"}</dd></div>
          <div><dt>Produto</dt><dd>${load.products?.join("<br>") || entry.product || "-"}</dd></div>
          <div><dt>Qtd.</dt><dd>${formatQty(load.quantity || entry.quantity)}</dd></div>
          <div><dt>Motorista</dt><dd>${cleanDriverName(entry.loadedBy) || "Nao informado"}</dd></div>
          <div><dt>Cliente/Pedido</dt><dd>${customerLabel}</dd></div>
        </dl>
      </article>
    `;
    })
    .join("");
}

function updateDailyLoadPanelDate(entryId, panelDate) {
  const currentPanelDate = qs("#daily-load-date")?.value || today;
  if (
    isDashboardDateLocked(currentPanelDate) ||
    isDashboardDateLocked(panelDate)
  ) {
    showToast("Painel travado. Destrave para alterar.");
    renderDailyLoadBoard();
    return;
  }
  if (entryId.startsWith("order-")) {
    const order = state.orders.find((item) => `order-${item.id}` === entryId);
    if (!order || !panelDate) return;
    order.panelDate = panelDate;
    order.dailyLoadSlot = "";
    saveState();
    renderAll();
    showToast("Data do painel alterada.");
    return;
  }
  const entries = state.stockEntries.filter(
    (item) => dailyLoadGroupId(item) === entryId || item.id === entryId,
  );
  if (!entries.length || !panelDate) return;
  entries.forEach((entry) => {
    entry.panelDate = panelDate;
    entry.dailyLoadSlot = "";
  });
  saveState();
  renderAll();
  showToast("Data do painel alterada.");
}

function moveDailyLoadEntry(entryId, slotIndex) {
  const selectedPanelDate = qs("#daily-load-date")?.value || today;
  if (isDashboardDateLocked(selectedPanelDate)) {
    showToast("Painel travado. Destrave para alterar.");
    return;
  }
  const orderLoad = entryId.startsWith("order-")
    ? state.orders.find((item) => `order-${item.id}` === entryId)
    : null;
  const entries = state.stockEntries.filter(
    (item) => dailyLoadGroupId(item) === entryId || item.id === entryId,
  );
  if (!entries.length && !orderLoad) return;
  const targetSlot = Number(slotIndex);
  if (!Number.isInteger(targetSlot) || targetSlot < 0 || targetSlot > 23)
    return;
  const currentPanelDate = selectedPanelDate;
  const previousSlot =
    orderLoad?.dailyLoadSlot ||
    entries.find((entry) => hasDailyLoadSlot(entry))?.dailyLoadSlot ||
    "";
  const displacedGroupId = state.stockEntries.find((item) => {
    return (
      !entries.includes(item) &&
      isInvoiceStockEntry(item) &&
      (item.panelDate || item.date) === currentPanelDate &&
      Number(item.dailyLoadSlot) === targetSlot
    );
  })
    ? dailyLoadGroupId(
        state.stockEntries.find((item) => {
          return (
            !entries.includes(item) &&
            isInvoiceStockEntry(item) &&
            (item.panelDate || item.date) === currentPanelDate &&
            Number(item.dailyLoadSlot) === targetSlot
          );
        }),
      )
    : "";
  if (displacedGroupId) {
    state.stockEntries
      .filter((item) => dailyLoadGroupId(item) === displacedGroupId)
      .forEach((item) => {
        item.dailyLoadSlot = previousSlot;
      });
  }
  const displacedOrder = state.orders.find((order) => {
    return (
      order !== orderLoad &&
      isWarehouseLoadOrder(order) &&
      warehouseOrderPanelDate(order) === currentPanelDate &&
      Number(order.dailyLoadSlot) === targetSlot
    );
  });
  if (displacedOrder) displacedOrder.dailyLoadSlot = previousSlot;
  if (orderLoad) {
    orderLoad.panelDate = currentPanelDate;
    orderLoad.dailyLoadSlot = targetSlot;
  }
  entries.forEach((entry) => {
    entry.panelDate = currentPanelDate;
    entry.dailyLoadSlot = targetSlot;
  });
  saveState();
  renderAll();
}

export function bindDashboardEvents() {
  qs("#daily-load-date").addEventListener("input", renderDailyLoadBoard);
  qs("#dashboard-lock-date").addEventListener(
    "input",
    renderDashboardLockSettings,
  );
  qs("#dashboard-config-lock-btn").addEventListener(
    "click",
    toggleDashboardDateLock,
  );
  qs("#daily-load-grid").addEventListener("change", (event) => {
    const input = event.target.closest("[data-load-panel-date]");
    if (!input) return;
    updateDailyLoadPanelDate(input.dataset.loadPanelDate, input.value);
  });
  qs("#daily-load-grid").addEventListener("dragstart", (event) => {
    if (isDashboardDateLocked(qs("#daily-load-date")?.value || today)) {
      event.preventDefault();
      return;
    }
    const card = event.target.closest("[data-load-entry]");
    if (!card || event.target.closest("input, select, button")) return;
    event.dataTransfer.setData("text/plain", card.dataset.loadEntry);
    event.dataTransfer.effectAllowed = "move";
  });
  qs("#daily-load-grid").addEventListener("dragover", (event) => {
    if (isDashboardDateLocked(qs("#daily-load-date")?.value || today)) return;
    const slot = event.target.closest("[data-load-slot]");
    if (!slot) return;
    event.preventDefault();
  });
  qs("#daily-load-grid").addEventListener("drop", (event) => {
    if (isDashboardDateLocked(qs("#daily-load-date")?.value || today)) return;
    const slot = event.target.closest("[data-load-slot]");
    if (!slot) return;
    event.preventDefault();
    const entryId = event.dataTransfer.getData("text/plain");
    if (entryId) moveDailyLoadEntry(entryId, slot.dataset.loadSlot);
  });
}
