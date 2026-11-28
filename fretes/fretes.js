import {
  customerCityText,
  destinationCity,
  findCustomer,
} from "../clientes/clientes.js";
import {
  cleanDriverName,
  driverOptions,
  showConfigTab,
} from "../configuracoes/configuracoes.js";
import {
  buildDailyLoadGroups,
  dailyLoadPrimaryEntry,
  isInvoiceStockEntry,
  isWarehouseLoadOrder,
  warehouseOrderPanelDate,
} from "../dashboard/dashboard.js";
import { entryAllocations } from "../estoque/distribuicao.js";
import { stockLocations } from "../estoque/estoque.js";
import { startEditOrder } from "../pedidos/formulario.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import { persistStateLocally, saveState } from "../shared/firebase.js";
import {
  escapeAttr,
  formatDateBR,
  formatQty,
  money,
  normalizeSearch,
  parseMoneyInput,
  plainCustomerText,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

let activeFreightRateType = "entrega";

const freightRatesImportVersion = "fretes-entrega-retorno-2026-06-22-v1";

const initialDeliveryFreightRates = [
  ["Abaete", 3.6],
  ["Areado", 4.86],
  ["Aguanil", 3.1],
  ["Albert Isaacson", 3.9],
  ["Alfenas", 5.0],
  ["Alpinopolis", 4.0],
  ["Alterosa", 5.1],
  ["Araujo", 3.26],
  ["Arceburgo", 5.4],
  ["Arcos", 0.6],
  ["Bambui", 2.04],
  ["Biquinhas", 4.55],
  ["Boa Esperanca", 3.4],
  ["Bom Despacho", 2.47],
  ["Bom Jesus da Penha", 4.0],
  ["Bom Sucesso", 3.9],
  ["Bonfim", 4.2],
  ["Boticao", 3.1],
  ["Camacho", 3.3],
  ["Campo Belo", 2.47],
  ["Campo do Meio", 4.0],
  ["Campos Altos", 3.1],
  ["Campos Gerais", 4.0],
  ["Cana Verde", 3.1],
  ["Candeias", 2.47],
  ["Capetinga", 5.5],
  ["Capitolio", 3.2],
  ["Carmo da Mata", 3.2],
  ["Carmo do Cajuru", 3.2],
  ["Carmo do Rio Claro", 4.5],
  ["Carmopolis de Minas", 4.0],
  ["Carrancas", 4.7],
  ["Cassia", 5.1],
  ["Cedro do Abaete", 5.0],
  ["Claraval", 6.0],
  ["Claudio", 3.2],
  ["Conceicao da Aparecida", 5.1],
  ["Conceicao do Para", 3.2],
  ["Coqueiral", 4.0],
  ["Corrego Danta", 2.8],
  ["Corrego Fundo", 1.69],
  ["Cristais", 3.1],
  ["Crucilandia", 4.4],
  ["Delfinopolis", 5.1],
  ["Divinopolis", 2.6],
  ["Dores do Indaia", 3.4],
  ["Doresopolis", 2.04],
  ["Eloi Mendes", 5.4],
  ["Engenheiro Ribeiro", 2.9],
  ["Estrela do Indaia", 3.4],
  ["Fama", 5.4],
  ["Formiga", 1.69],
  ["Fortaleza de Minas", 5.0],
  ["Guape", 5.0],
  ["Guaranesia", 5.4],
  ["Guaxupe", 5.4],
  ["Ibiraci", 5.4],
  ["Ibitira", 3.8],
  ["Ibituruna", 5.0],
  ["Iguatama", 1.69],
  ["Ijaci", 3.61],
  ["Ilicinea", 4.1],
  ["Ingai", 4.1],
  ["Itamogi", 5.6],
  ["Itapecerica", 2.47],
  ["Itatiaiucu", 4.0],
  ["Itau de Minas", 4.4],
  ["Itumirim", 3.83],
  ["Itutinga", 4.05],
  ["Jacui", 5.15],
  ["Japaraiba", 1.5],
  ["Juruaia", 4.75],
  ["Lagoa da Prata", 1.69],
  ["Lambari", 5.4],
  ["Lavras", 3.6],
  ["Leandro Ferreira", 3.2],
  ["Luminarias", 4.9],
  ["Luz", 2.61],
  ["Martinho Campos", 3.4],
  ["Medeiros", 3.0],
  ["Moema", 2.04],
  ["Monsenhor Alexandre", 3.5],
  ["Monte Belo", 5.2],
  ["Monte Santo de Minas", 5.0],
  ["Morada Nova de Minas", 5.2],
  ["Muzambinho", 4.8],
  ["Nepomuceno", 3.6],
  ["Nova Resende", 4.7],
  ["Nova Serrana", 3.0],
  ["Oliveira", 3.6],
  ["Onca de Pitangui", 3.61],
  ["Paineiras", 4.4],
  ["Pains", 1.69],
  ["Para de Minas", 3.83],
  ["Paraguacu", 5.1],
  ["Passa Tempo", 3.95],
  ["Passos", 4.15],
  ["Pedra do Indaia", 2.04],
  ["Perdigao", 3.26],
  ["Perdoes", 3.26],
  ["Piedade dos Gerais", 5.2],
  ["Pimenta", 2.04],
  ["Piracema", 4.4],
  ["Pitangui", 3.81],
  ["Piumhi", 2.26],
  ["Pompeu", 3.8],
  ["Pratapolis", 4.15],
  ["Quartel Geral", 4.03],
  ["Ribeirao Vermelho", 3.4],
  ["Rio Manso", 4.8],
  ["Sao Joao Batista do Gloria", 4.0],
  ["Santo Antonio do Amparo", 3.81],
  ["Santo Antonio do Monte", 2.04],
  ["Santana da Vargem", 4.0],
  ["Sao Francisco de Paula", 3.1],
  ["Sao Jose da Barra", 3.4],
  ["Sao Pedro da Uniao", 5.4],
  ["Sao Roque de Minas", 3.7],
  ["Sao Sebastiao do Paraiso", 5.0],
  ["Sao Tomas de Aquino", 5.2],
  ["Serra da Saudade", 3.65],
  ["Santana do Jacare", 2.9],
  ["Tapirai", 2.45],
  ["Tres Pontas", 4.8],
  ["Vargem Bonita", 3.4],
  ["Varginha", 5.0],
];

const initialReturnFreightRates = [
  ["Araujo", 3.0],
  ["Carmo do Cajuru", 2.7],
  ["Carmopolis de Minas", 3.4],
  ["Carmo da Mata", 2.9],
  ["Claudio", 2.9],
  ["Divinopolis - Entrega", 2.9],
  ["Divinopolis", 2.7],
  ["Perdigao", 3.0],
  ["Sao Goncalo do Para", 2.7],
  ["Sao Sebastiao do Oeste", 2.9],
  ["Oliveira", 3.0],
];

export function applyInitialFreightRatesIfNeeded() {
  if (state.freightRatesImportVersion === freightRatesImportVersion) return;
  const addRates = (type, rates) =>
    rates.forEach(([city, value], index) => {
      const existing = state.freightRates.find(
        (rate) =>
          rate.type === type &&
          normalizeSearch(rate.city) === normalizeSearch(city),
      );
      if (existing) existing.value = value;
      else
        state.freightRates.push({
          id: `frete-${type}-${Date.now()}-${index}`,
          type,
          city,
          value,
        });
    });
  addRates("entrega", initialDeliveryFreightRates);
  addRates("retorno", initialReturnFreightRates);
  state.freightRatesImportVersion = freightRatesImportVersion;
  persistStateLocally();
}

export function normalizeFreightRatesList(rates = []) {
  const unique = new Map();
  rates.forEach((rate, index) => {
    const type = ["entrega", "retorno", "galpao"].includes(rate?.type)
      ? rate.type
      : "entrega";
    const city = freightCityKey(rate?.city || "");
    if (!city) return;
    const key = `${type}|${normalizeSearch(city)}`;
    const previous = unique.get(key);
    unique.set(key, {
      id: previous?.id || rate.id || `frete-${Date.now()}-${index}`,
      type,
      city,
      value: Number(rate.value || 0),
    });
  });
  return Array.from(unique.values());
}

function freightTypeLabel(type) {
  return type === "retorno"
    ? "Retorno"
    : type === "galpao"
      ? "Galpao"
      : "Entrega";
}

function freightCityKey(city) {
  return plainCustomerText(
    String(city || "")
      .split("/")[0]
      .trim(),
  );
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

export function freightRateFor(type, city) {
  return state.freightRates.find(
    (rate) =>
      rate.type === type &&
      normalizeSearch(rate.city) === normalizeSearch(freightCityKey(city)),
  );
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
      (driver) => `<option value="${escapeAttr(driver)}">${driver}</option>`,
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
        <td>${formatDateBR(row.date)}</td>
        <td><strong>${row.driver || "Nao informado"}</strong></td>
        <td><strong>${freightTypeLabel(type)}</strong></td>
        <td>${row.city || "-"}</td>
        <td>${row.destination || "-"}</td>
        <td>${row.orderId !== "-" ? `<button class="freight-order-link" type="button" data-freight-order="${escapeAttr(row.orderId)}">${row.orderId}</button>` : "-"}</td>
        <td>${row.invoice}</td>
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
      <td><input class="settings-input" data-freight-rate-city="${rate.id}" value="${escapeAttr(rate.city)}" /></td>
      <td>${freightTypeLabel(rate.type)}</td>
      <td class="right"><input class="settings-input freight-value-input" data-freight-rate-value="${rate.id}" value="${Number(
        rate.value || 0,
      )
        .toFixed(2)
        .replace(".", ",")}" /></td>
      <td class="right"><button class="stage-btn" type="button" data-save-freight-rate="${rate.id}">Salvar</button> <button class="danger-btn" type="button" data-delete-freight-rate="${rate.id}">Excluir</button></td>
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
  qs("#freight-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-freight-order]");
    if (!button) return;
    startEditOrder(button.dataset.freightOrder);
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
