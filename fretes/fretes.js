import { forceOpenView } from "../shared/navigation.js";
import {
  normalizeFreightRatesList,
  freightRateFor,
  freightCityKey,
} from "./regras.js";
import {
  customerCityText,
  destinationCity,
  findCustomer,
} from "../clientes/consulta.js";
import {
  driverOptions,
  showConfigTab,
} from "../configuracoes/configuracoes.js";
import { cleanDriverName } from "../configuracoes/regras.js";
import {
  buildDailyLoadGroups,
  dailyLoadPrimaryEntry,
  isInvoiceStockEntry,
  isWarehouseLoadOrder,
  warehouseOrderPanelDate,
} from "../dashboard/cargas.js";
import { entryAllocations } from "../estoque/quantidades.js";
import { stockLocations } from "../estoque/regras.js";
import { startEditOrder } from "../pedidos/formulario.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import { saveState } from "../shared/sync.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  money,
  normalizeSearch,
  parseMoneyInput,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

let activeFreightRateType = "entrega";

function freightTypeLabel(type) {
  return type === "retorno"
    ? "Retorno"
    : type === "galpao"
      ? "Galpao"
      : "Entrega";
}

function freightTripRows() {
  const rows = [];
  const noteLoads = buildDailyLoadGroups(
    state.stockEntries.filter(isInvoiceStockEntry),
  );

  noteLoads.forEach((load) => {
    const entry = dailyLoadPrimaryEntry(load);
    const date = entry.panelDate || entry.date;
    const driver = cleanDriverName(entry.loadedBy);
    const grouped = new Map();
    const addDestination = (key, data, quantity) => {
      if (!grouped.has(key)) grouped.set(key, { ...data, quantity: 0 });
      grouped.get(key).quantity += Number(quantity || 0);
    };

    load.entries.forEach((item) => {
      const allocations = entryAllocations(item);
      allocations.forEach((allocation) => {
        if (allocation.type === "order") {
          const order = state.orders.find(
            (candidate) => candidate.id === allocation.orderId,
          );
          if (!order) return;
          const customer = order.customerDoc
            ? findCustomer(order.customerDoc)
            : null;
          addDestination(
            `order:${order.id}`,
            {
              destination: order.customer,
              city: freightCityKey(destinationCity(customer, order.address)),
              orderId: order.id,
              invoice: entry.invoice || "-",
              defaultType:
                order.freightType === "retorno" ? "retorno" : "entrega",
            },
            allocation.qty,
          );
        }
        if (
          allocation.type === "stock" &&
          stockLocations.includes(allocation.location)
        ) {
          addDestination(
            `stock:${allocation.location}`,
            {
              destination: `Estoque ${allocation.location}`,
              city: allocation.location,
              orderId: "-",
              invoice: entry.invoice || "-",
              defaultType: "galpao",
            },
            allocation.qty,
          );
        }
      });

      if (!allocations.length) {
        const orderId = item.generatedOrderId || item.linkedOrderId;
        const order = orderId
          ? state.orders.find((candidate) => candidate.id === orderId)
          : null;
        if (order) {
          const customer = order.customerDoc
            ? findCustomer(order.customerDoc)
            : null;
          addDestination(
            `order:${order.id}`,
            {
              destination: order.customer,
              city: freightCityKey(destinationCity(customer, order.address)),
              orderId: order.id,
              invoice: entry.invoice || "-",
              defaultType:
                order.freightType === "retorno" ? "retorno" : "entrega",
            },
            item.quantity,
          );
        } else if (stockLocations.includes(item.location)) {
          addDestination(
            `stock:${item.location}`,
            {
              destination: `Estoque ${item.location}`,
              city: item.location,
              orderId: "-",
              invoice: entry.invoice || "-",
              defaultType: "galpao",
            },
            item.quantity,
          );
        }
      }
    });

    grouped.forEach((destination, destinationKey) =>
      rows.push({
        ...destination,
        key: `${load.id}|${destinationKey}`,
        date,
        driver,
      }),
    );
  });

  state.orders.filter(isWarehouseLoadOrder).forEach((order) => {
    const customer = order.customerDoc ? findCustomer(order.customerDoc) : null;
    rows.push({
      key: `warehouse|${order.id}`,
      date: warehouseOrderPanelDate(order),
      driver: cleanDriverName(order.driver),
      destination: order.customer,
      city: freightCityKey(destinationCity(customer, order.address)),
      orderId: order.id,
      invoice: "-",
      quantity: Number(order.qty || 0),
      defaultType: order.freightType === "retorno" ? "retorno" : "entrega",
    });
  });

  return rows;
}

export function renderFreights() {
  const startDateInput = qs("#freight-date-start-filter");
  const endDateInput = qs("#freight-date-end-filter");
  if (!startDateInput || !endDateInput) return;
  if (!startDateInput.value) startDateInput.value = today;
  if (!endDateInput.value) endDateInput.value = today;
  const driverSelect = qs("#freight-driver-filter");
  const currentDriver = driverSelect.value || "";
  const drivers = driverOptions();
  driverSelect.innerHTML = [
    `<option value="">Todos os motoristas</option>`,
    ...drivers.map(
      (driver) =>
        `<option value="${escapeAttr(driver)}">${escapeHtml(driver)}</option>`,
    ),
  ].join("");
  driverSelect.value = drivers.includes(currentDriver) ? currentDriver : "";

  const driverFilter = normalizeSearch(driverSelect.value);
  const rows = freightTripRows().filter(
    (row) =>
      row.date >= startDateInput.value &&
      row.date <= endDateInput.value &&
      (!driverFilter || normalizeSearch(row.driver).includes(driverFilter)),
  );
  let total = 0;
  qs("#freight-count").textContent = `${rows.length} fretes`;
  qs("#freight-table").innerHTML = rows.length
    ? rows
        .map((row) => {
          const type = row.defaultType;
          const rate = freightRateFor(type, row.city);
          const unitValue = Number(rate?.value || 0);
          const value = unitValue * Number(row.quantity || 0);
          total += value;
          return `
      <tr>
        <td>${escapeHtml(formatDateBR(row.date))}</td>
        <td><strong>${escapeHtml(row.driver || "Nao informado")}</strong></td>
        <td><strong>${escapeHtml(freightTypeLabel(type))}</strong></td>
        <td>${escapeHtml(row.city || "-")}</td>
        <td>${escapeHtml(row.destination || "-")}</td>
        <td>${row.orderId !== "-" ? `<button class="freight-order-link" type="button" data-freight-order="${escapeAttr(row.orderId)}">${escapeHtml(row.orderId)}</button>` : "-"}</td>
        <td>${escapeHtml(row.invoice)}</td>
        <td class="right">${formatQty(row.quantity)}</td>
        <td class="right"><strong>${rate ? money.format(value) : "Nao cadastrado"}</strong>${rate ? `<small class="freight-unit-value">${money.format(unitValue)} por saco</small>` : ""}</td>
      </tr>`;
        })
        .join("")
    : `<tr><td colspan="9" class="center muted">Nenhum frete encontrado para os filtros selecionados.</td></tr>`;
  qs("#freight-total").textContent = money.format(total);
}

function freightRateCities() {
  return Array.from(
    new Map(
      [
        ...state.sellerCities.map((rule) => freightCityKey(rule.city)),
        ...state.customers.map((customer) =>
          freightCityKey(customerCityText(customer)),
        ),
        ...freightTripRows().map((row) => freightCityKey(row.city)),
        ...state.freightRates.map((rate) => freightCityKey(rate.city)),
        ...stockLocations,
      ]
        .filter((city) => city && city !== "-")
        .map((city) => [normalizeSearch(city), city]),
    ).values(),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export function renderFreightSettings() {
  const table = qs("#freight-rates-table");
  if (!table) return;
  qsa("[data-freight-rate-tab]").forEach((button) =>
    button.classList.toggle(
      "active",
      button.dataset.freightRateTab === activeFreightRateType,
    ),
  );
  qs("#freight-city-options").innerHTML = freightRateCities()
    .map((city) => `<option value="${escapeAttr(city)}"></option>`)
    .join("");
  const cityFilter = normalizeSearch(
    qs("#freight-rate-city-filter")?.value || "",
  );
  const rates = state.freightRates
    .filter((rate) => rate.type === activeFreightRateType)
    .filter(
      (rate) => !cityFilter || normalizeSearch(rate.city).includes(cityFilter),
    )
    .sort((a, b) => a.city.localeCompare(b.city, "pt-BR"));
  qs("#freight-rates-count").textContent = `${rates.length} cidades`;
  table.innerHTML = rates.length
    ? rates
        .map(
          (rate) => `
    <tr>
      <td><input class="settings-input" data-freight-rate-city="${escapeAttr(rate.id)}" value="${escapeAttr(rate.city)}" /></td>
      <td>${escapeHtml(freightTypeLabel(rate.type))}</td>
      <td class="right"><input class="settings-input freight-value-input" data-freight-rate-value="${escapeAttr(rate.id)}" value="${Number(
        rate.value || 0,
      )
        .toFixed(2)
        .replace(".", ",")}" /></td>
      <td class="right"><button class="stage-btn" type="button" data-save-freight-rate="${escapeAttr(rate.id)}">Salvar</button> <button class="danger-btn" type="button" data-delete-freight-rate="${escapeAttr(rate.id)}">Excluir</button></td>
    </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="center muted">Nenhum valor cadastrado para ${freightTypeLabel(activeFreightRateType)}.</td></tr>`;
}

function addFreightRate(city, value) {
  const cleanCity = freightCityKey(city);
  const amount = parseMoneyInput(value);
  if (!cleanCity || amount < 0) {
    showToast("Informe cidade e valor do frete.");
    return false;
  }
  const existing = state.freightRates.find(
    (rate) =>
      rate.type === activeFreightRateType &&
      normalizeSearch(rate.city) === normalizeSearch(cleanCity),
  );
  if (existing) existing.value = amount;
  else
    state.freightRates.push({
      id: `frete-${Date.now()}`,
      type: activeFreightRateType,
      city: cleanCity,
      value: amount,
    });
  saveState();
  renderAll();
  showConfigTab("fretes-config");
  showToast(
    existing ? "Valor do frete atualizado." : "Valor do frete cadastrado.",
  );
  return true;
}

function saveFreightRate(rateId) {
  const rate = state.freightRates.find((item) => item.id === rateId);
  if (!rate) return;
  rate.city = freightCityKey(
    qs(`[data-freight-rate-city="${CSS.escape(rateId)}"]`)?.value || rate.city,
  );
  rate.value = parseMoneyInput(
    qs(`[data-freight-rate-value="${CSS.escape(rateId)}"]`)?.value ||
      rate.value,
  );
  state.freightRates = normalizeFreightRatesList(state.freightRates);
  saveState();
  renderAll();
  showConfigTab("fretes-config");
  showToast("Frete alterado.");
}

function deleteFreightRate(rateId) {
  state.freightRates = state.freightRates.filter((rate) => rate.id !== rateId);
  saveState();
  renderAll();
  showConfigTab("fretes-config");
  showToast("Frete excluído.");
}

export function bindFreightEvents() {
  [
    "#freight-date-start-filter",
    "#freight-date-end-filter",
    "#freight-driver-filter",
  ].forEach((selector) => {
    qs(selector).addEventListener("input", renderFreights);
    qs(selector).addEventListener("change", renderFreights);
  });
  qs("#clear-freight-filter").addEventListener("click", () => {
    qs("#freight-date-start-filter").value = today;
    qs("#freight-date-end-filter").value = today;
    qs("#freight-driver-filter").value = "";
    renderFreights();
  });
  qs("#freight-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-freight-order]");
    if (!button) return;
    const id = button.dataset.freightOrder;
    await forceOpenView("pedidos", null, { complete: true });
    if (qs("#pedidos").classList.contains("active")) startEditOrder(id);
  });
  qsa("[data-freight-rate-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      activeFreightRateType = button.dataset.freightRateTab;
      renderFreightSettings();
    });
  });
  qs("#freight-rate-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (
      addFreightRate(
        qs("#freight-rate-city").value,
        qs("#freight-rate-value").value,
      )
    )
      event.currentTarget.reset();
  });
  qs("#freight-rate-city-filter").addEventListener(
    "input",
    renderFreightSettings,
  );
  qs("#clear-freight-rate-filter").addEventListener("click", () => {
    qs("#freight-rate-city-filter").value = "";
    renderFreightSettings();
  });
  qs("#freight-rates-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-freight-rate]");
    if (saveButton) {
      saveFreightRate(saveButton.dataset.saveFreightRate);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-freight-rate]");
    if (deleteButton) deleteFreightRate(deleteButton.dataset.deleteFreightRate);
  });
}
