import {
  lastPrice as fetchLastPrice,
  lookupCnpjData,
  searchOrderCustomers,
} from "../shared/module-data.js";
import { applyPreparedOrderEdit } from "./edicao.js";
import { postPreparedOrder } from "./emissao.js";
import { fetchCnpjData, upsertCustomer } from "../clientes/cadastro.js";
import { customerSearchOptions, findCustomer, findCustomerByTerm } from "../clientes/consulta.js";
import { salespersonOptions } from "../configuracoes/opcoes.js";
import {
  cleanDriverName,
  linkedCustomerSalesperson,
  normalizeSalespersonName,
} from "../configuracoes/regras.js";
import {
  createDirectOrderFromEntry,
  createDirectOrderFromEntryGroup,
  currentDirectLoadEntries,
  directLoadGroupedItems,
  directLoadGroupedRows,
  directLoadStockDestination,
  renderDirectLoadDistributionLedger,
  renderDirectLoadItems,
  sendDirectLoadQuantityToStock,
  setSaleProductLocked,
  showDirectLoadInfo,
  updateDirectLoadDestinationMode,
} from "./carga-direta.js";
import { entryAllocations, entryRemainingQuantity } from "../estoque/quantidades.js";
import {
  findStockProductByName,
  findStockProductForEntry,
  hasStockForOrderItems,
  normalizeLocation,
  productAvailableQty,
  stockLocations,
} from "../estoque/regras.js";
import { syncProductBalanceFromLedger } from "../estoque/razao.js";
import { orderHasFinancialPayment } from "../financeiro/regras.js";
import { showLogin } from "../login/login.js";
import { getLoggedUser } from "../shared/session.js";
import { buildStandardOrderItems, nextOrderId, orderItems } from "./regras.js";
import { debounce, qs, qsa, showToast } from "../shared/dom.js";
import {
  cloudReady,
  mergeKnownCustomers,
  orderPage,
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDocument,
  formatQty,
  money,
  normalizeSearch,
  parseMoneyInput,
  plainCustomerText,
  refreshToday,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { paymentRuleLabel, resolvePaymentRule } from "../shared/payments.js";
import { state } from "../shared/store.js";

export let editingOrderId = "";

export const distributionDraft = {
  entryId: "",
  enabled: false,
  entryIds: [],
};

export let saleExtraItemDrafts = [];

let savingSale = false;
let customerLookupToken = 0;
let customerSuggestToken = 0;
let customerLookupController = null;
let customerLookupDocInFlight = "";

function cancelCustomerLookup() {
  customerLookupToken += 1;
  customerSuggestToken += 1;
  customerLookupController?.abort();
  customerLookupController = null;
  customerLookupDocInFlight = "";
  const button = qs("#lookup-customer-btn");
  if (button) {
    button.disabled = false;
    button.textContent = "Buscar";
  }
}

function currentSaleCustomerForSalesperson() {
  const documentValue = qs("#customer-document")?.value || "";
  const searchValue = qs("#customer-search")?.value || "";
  const nameValue = qs("#customer-name")?.value || "";
  const savedCustomer =
    findCustomer(documentValue) || findCustomerByTerm(searchValue) || findCustomerByTerm(nameValue);
  if (savedCustomer) return savedCustomer;
  return {
    document: cleanDocument(documentValue),
    name: nameValue,
    address: qs("#customer-address")?.value || "",
    phone: qs("#customer-phone")?.value || "",
    salesperson: "",
  };
}

function applySaleSalesperson(customer = null) {
  const salespersonSelect = qs('[name="salesperson"]');
  if (!salespersonSelect) return "";
  const sourceCustomer = customer || currentSaleCustomerForSalesperson();
  const linkedSalesperson = linkedCustomerSalesperson(sourceCustomer);
  const selectedSalesperson = normalizeSalespersonName(salespersonSelect.value);
  const resolvedSalesperson = linkedSalesperson || selectedSalesperson || "";
  const normalizedSalesperson = normalizeSalespersonName(resolvedSalesperson);
  salespersonSelect.innerHTML = `<option value="">Selecione o vendedor</option>${salespersonOptions(normalizedSalesperson)}`;
  salespersonSelect.value = normalizedSalesperson;
  salespersonSelect.disabled = false;
  delete salespersonSelect.dataset.lockedValue;
  return normalizedSalesperson;
}

function applyPaymentRuleForCustomer(customer) {
  const rule = resolvePaymentRule(customer);
  const paymentSelect = qs('[name="payment"]');
  const paymentTermInput = qs("#sale-payment-term");
  if (!paymentSelect) return null;
  for (const select of [paymentSelect, paymentTermInput]) {
    select?.querySelectorAll("option[data-customer-only]").forEach((option) => option.remove());
  }
  if (rule) {
    for (const [select, value] of [
      [paymentSelect, rule.payment],
      [paymentTermInput, rule.term],
    ]) {
      if (!select || !value || Array.from(select.options).some((option) => option.value === value))
        continue;
      const option = document.createElement("option");
      option.value = option.textContent = value;
      option.dataset.customerOnly = "true";
      select.append(option);
    }
    const selectedCustomerTerm =
      state.paymentTerms.find((term) => normalizeSearch(term) === normalizeSearch(rule.term)) ||
      rule.term ||
      "";
    paymentSelect.value = rule.payment || "";
    paymentSelect.disabled = false;
    paymentSelect.dataset.term = selectedCustomerTerm;
    paymentSelect.dataset.rule = paymentRuleLabel(rule);
    if (paymentTermInput) {
      paymentTermInput.value = selectedCustomerTerm;
      paymentTermInput.readOnly = false;
    }
    const status = qs("#sale-payment-rule-status");
    if (status)
      status.textContent = `Regra aplicada: ${paymentRuleLabel(rule)} | ${rule.payment} | prazo ${rule.term}`;
  } else {
    paymentSelect.disabled = false;
    paymentSelect.dataset.term = "";
    paymentSelect.dataset.rule = "";
    if (paymentTermInput) {
      paymentTermInput.value = "";
      paymentTermInput.readOnly = false;
    }
    const status = qs("#sale-payment-rule-status");
    if (status) status.textContent = "";
  }
  return rule;
}

function applyCurrentPaymentRule() {
  const customer = findCustomer(qs("#customer-document")?.value || "");
  applyPaymentRuleForCustomer(
    customer || {
      document: "",
      name: qs("#customer-name")?.value || "",
      address: qs("#customer-address")?.value || "",
      city: "",
      salesperson: "",
    },
  );
}

export function renderSaleProductOptions() {
  const productSelect = qs("#sale-product");
  if (!productSelect) return;
  const saleLocation = normalizeLocation(qs("#sale-stock-location")?.value || "Divinopolis");
  const previousValue = productSelect.value;
  const lockedValue = saleLockedProductId(previousValue);
  productSelect.innerHTML = state.stock.length
    ? state.stock
        .map((item) => {
          const balance = orderPage ? item.locations : syncProductBalanceFromLedger(item);
          return `<option value="${escapeAttr(item.id)}">${escapeHtml(item.product)} - ${escapeHtml(saleLocation)}: ${formatQty(balance[saleLocation] || 0)}</option>`;
        })
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
  const desiredValue = productSelect.disabled && lockedValue ? lockedValue : previousValue;
  if (
    desiredValue &&
    Array.from(productSelect.options).some((option) => option.value === desiredValue)
  ) {
    productSelect.value = desiredValue;
  }
  if (qs("#sale-extra-items-table")) {
    syncSaleExtraItemDrafts();
    renderSaleExtraItems();
  }
}

function saleProductOptionsHtml(selectedId = "") {
  const saleLocation = normalizeLocation(qs("#sale-stock-location")?.value || "Divinopolis");
  return state.stock.length
    ? state.stock
        .map((item) => {
          const balance = orderPage ? item.locations : syncProductBalanceFromLedger(item);
          const selected = item.id === selectedId ? "selected" : "";
          return `<option value="${item.id}" ${selected}>${escapeHtml(item.product)} - ${saleLocation}: ${formatQty(balance[saleLocation] || 0)}</option>`;
        })
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
}

export function syncSaleExtraItemDrafts() {
  saleExtraItemDrafts = qsa("#sale-extra-items-table tr").map((row) => ({
    id: row.dataset.saleExtraItem || `EXTRA-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    productId: row.querySelector("[data-extra-product]")?.value || "",
    qty: Number(row.querySelector("[data-extra-qty]")?.value || 0),
    price: Number(row.querySelector("[data-extra-price]")?.value || 0),
  }));
}

function renderSaleExtraItems() {
  const table = qs("#sale-extra-items-table");
  if (!table) return;
  table.innerHTML = saleExtraItemDrafts
    .map(
      (item) => `
    <tr data-sale-extra-item="${escapeAttr(item.id)}">
      <td>
        <select data-extra-product>${saleProductOptionsHtml(item.productId)}</select>
      </td>
      <td><input data-extra-qty type="number" min="1" value="${item.qty || 1}" /></td>
      <td><input data-extra-price type="number" min="0.01" step="0.01" value="${Number(item.price || 38.9).toFixed(2)}" /></td>
      <td class="right"><button class="danger-btn" type="button" data-remove-sale-extra-item="${escapeAttr(item.id)}">Excluir</button></td>
    </tr>
  `,
    )
    .join("");
  updateSaleTotalPreview();
}

function calculateSaleFormTotal() {
  const order = editingOrderId && state.orders.find((item) => item.id === editingOrderId);
  if (order && qs("[data-direct-edit-price]")) {
    return directLoadPriceEdits(order).reduce((sum, item) => sum + (item.value || 0), 0);
  }
  const quantity = Number(qs('[name="quantity"]')?.value || 0);
  const price = parseMoneyInput(qs('[name="price"]')?.value || "");
  let total = quantity * price;
  qsa("#sale-extra-items-table tr").forEach((row) => {
    const qty = Number(row.querySelector("[data-extra-qty]")?.value || 0);
    const unitPrice = parseMoneyInput(row.querySelector("[data-extra-price]")?.value || "");
    total += qty * unitPrice;
  });
  return Number.isFinite(total) ? total : 0;
}

function updateSaleTotalPreview() {
  const target = qs("#sale-total-preview");
  if (!target) return;
  target.textContent = money.format(calculateSaleFormTotal());
}

function addSaleExtraItem(item = {}) {
  syncSaleExtraItemDrafts();
  saleExtraItemDrafts.push({
    id: item.id || `EXTRA-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    productId: item.productId || state.stock[0]?.id || "",
    qty: Number(item.qty || 1),
    price: Number(item.price || 38.9),
  });
  renderSaleExtraItems();
}

function setSaleExtraItems(items = []) {
  saleExtraItemDrafts = items.map((item, index) => ({
    id: item.id || `EXTRA-${Date.now()}-${index}`,
    productId: item.productId || "",
    qty: Number(item.qty || 1),
    price: Number(item.price || 38.9),
  }));
  renderSaleExtraItems();
}

export function setSaleExtraItemsVisible(visible = true) {
  const panel = qs("#sale-extra-items-panel");
  if (panel) panel.hidden = !visible;
}

function saleLockedProductId(fallbackId = "") {
  const directEntryId = distributionDraft.entryId || distributionDraft.entryIds[0] || "";
  const directEntry = directEntryId
    ? state.stockEntries.find((entry) => entry.id === directEntryId)
    : null;
  const directProduct = findStockProductForEntry(directEntry);
  if (directProduct?.id) return directProduct.id;

  const editingOrder = editingOrderId ? state.orders.find((order) => order.id === editingOrderId) : null;
  if (editingOrder?.directLoad || editingOrder?.sourceEntryId) {
    const editingEntry = editingOrder.sourceEntryId
      ? state.stockEntries.find((entry) => entry.id === editingOrder.sourceEntryId)
      : null;
    const editingProduct = findStockProductForEntry(editingEntry);
    return editingProduct?.id || editingOrder.productId || fallbackId;
  }

  return fallbackId;
}

export function renderCustomerOptions(searchValue = "") {
  const results = qs("#customer-search-results");
  if (!results) return;
  const search = String(searchValue || "").trim();
  if (search.length < 2 && cleanDocument(search).length < 3) {
    results.hidden = true;
    results.innerHTML = "";
    return;
  }

  const customers = customerSearchOptions(search).slice(0, 8);
  results.hidden = false;
  results.innerHTML = customers.length
    ? customers
        .map(
          (customer) => `
    <button class="customer-result-row" type="button" data-select-customer="${escapeAttr(customer.document)}">
      <strong>${escapeHtml(customer.name || "Cliente sem nome")}</strong>
      <span>${formatDocument(customer.document)}${customer.phone ? ` • ${escapeHtml(customer.phone)}` : ""}</span>
      <small>${escapeHtml(customer.address || "Endereco nao informado")}</small>
    </button>
  `,
        )
        .join("")
    : `
    <div class="customer-result-empty">Nenhum cliente encontrado. Digite o CNPJ completo e clique em Buscar.</div>
  `;
}

function fillCustomer(customer) {
  cancelCustomerLookup();
  qs("#customer-search").value = `${customer.name} - ${formatDocument(customer.document)}`;
  qs("#customer-document").value = formatDocument(customer.document);
  qs("#customer-name").value = customer.name || "";
  qs("#customer-address").value = customer.address || "";
  qs("#customer-phone").value = customer.phone || "";
  qs('[name="salesperson"]').value = linkedCustomerSalesperson(customer) || "";
  applySaleSalesperson(customer);
  applyPaymentRuleForCustomer(customer);
  updateDirectLoadDestinationMode();
  const results = qs("#customer-search-results");
  if (results) {
    results.hidden = true;
    results.innerHTML = "";
  }
  applyLastPrice();
}

async function lookupCustomer() {
  const searchTerm =
    qs("#customer-search").value || qs("#customer-document").value || qs("#customer-name").value;
  const doc = cleanDocument(searchTerm);
  let customer = findCustomerByTerm(searchTerm);

  if (!customer && cloudReady && orderPage && searchTerm.trim().length >= 2) {
    const requestToken = ++customerLookupToken;
    const customerQuery = /^\d[\d.\-\/\s]*$/.test(searchTerm.trim()) ? doc : searchTerm.trim();
    try {
      const res = await searchOrderCustomers(customerQuery);
      if (requestToken !== customerLookupToken) return;
      mergeKnownCustomers(res?.customers || []);
      customer = findCustomerByTerm(searchTerm);
    } catch {
      if (requestToken !== customerLookupToken) return;
      /* Segue para consulta de CNPJ ou preenchimento manual se falhar. */
    }
  }

  if (!customer && doc.length === 14) {
    if (customerLookupDocInFlight === doc) return;
    const requestToken = ++customerLookupToken;
    customerLookupController?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    customerLookupController = controller;
    customerLookupDocInFlight = doc;

    const button = qs("#lookup-customer-btn");
    if (button) {
      button.disabled = true;
      button.textContent = "Buscando";
    }
    try {
      const cnpjData = cloudReady
        ? await lookupCnpjData(doc, { signal: controller?.signal })
        : await fetchCnpjData(doc, { signal: controller?.signal });
      if (requestToken !== customerLookupToken) return;
      customer = cnpjData;
    } catch (error) {
      if (error?.name === "AbortError" || requestToken !== customerLookupToken) return;
      showToast("CNPJ nao encontrado na consulta. Confira o numero.");
      return;
    } finally {
      if (requestToken === customerLookupToken) {
        customerLookupController = null;
        customerLookupDocInFlight = "";
        if (button) {
          button.disabled = false;
          button.textContent = "Buscar";
        }
      }
    }
  } else {
    cancelCustomerLookup();
  }

  if (!customer) {
    if (doc && ![11, 14].includes(doc.length)) {
      showToast("CPF/CNPJ incompleto. Confira o numero digitado.");
      return;
    }
    if (doc.length === 11) {
      showToast("CPF nao possui consulta publica da Receita. Preencha o cliente manualmente.");
      return;
    }
    showToast("Cliente nao encontrado. Preencha os dados para salvar.");
    return;
  }

  fillCustomer(customer);
  showToast("Dados do cliente preenchidos.");
}

let priceRequest = 0;
export function applyLastPrice() {
  const request = ++priceRequest;
  const documentInput = qs("#customer-document");
  const productInput = qs("#sale-product");
  const priceInput = qs('[name="price"]');
  if (!documentInput || !productInput || !priceInput) return;

  const customer = findCustomer(documentInput.value);
  const productId = productInput.value;
  const lastOrder = state.orders
    .filter(
      (order) =>
        order.customerDoc === cleanDocument(documentInput.value) &&
        orderItems(order).some((item) => item.productId === productId),
    )
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0];
  const lastItem = lastOrder ? orderItems(lastOrder).find((item) => item.productId === productId) : null;
  const lastPrice = lastItem?.price || lastOrder?.price || customer?.lastPrices?.[productId];
  if (lastPrice) {
    priceInput.value = Number(lastPrice).toFixed(2);
  }

  const priceLabel = qs("#last-sale-price");
  const dateLabel = qs("#last-sale-date");
  if (priceLabel) priceLabel.textContent = lastPrice ? money.format(Number(lastPrice)) : "Sem historico";
  if (dateLabel)
    dateLabel.textContent = lastOrder?.date
      ? lastOrder.date.split("-").reverse().join("/")
      : "Sem historico";
  updateSaleTotalPreview();
  if (orderPage && !editingOrderId && documentInput.value && productId) {
    const document = cleanDocument(documentInput.value);
    const previous = priceInput.value;
    const current = orderPage;
    fetchLastPrice(document, productId)
      .then(({ lastPrice: record }) => {
        if (
          !record ||
          current !== orderPage ||
          request !== priceRequest ||
          editingOrderId ||
          productInput.value !== productId ||
          cleanDocument(documentInput.value) !== document ||
          priceInput.value !== previous
        )
          return;
        priceInput.value = Number(record.price).toFixed(2);
        if (priceLabel) priceLabel.textContent = money.format(record.price);
        if (dateLabel) dateLabel.textContent = record.date.split("-").reverse().join("/");
        updateSaleTotalPreview();
      })
      .catch(() => showToast("Não foi possível verificar o último preço."));
  }
}

function directLoadPriceEdits(order) {
  return orderItems(order).map((item, index) => {
    const price = Number(qs(`[data-direct-edit-price="${index}"]`)?.value);
    const value = Math.round(Number(item.qty) * price * 100) / 100;
    return { ...item, price, value };
  });
}

export function updateDirectLoadItemTotals() {
  const order = editingOrderId && state.orders.find((item) => item.id === editingOrderId);
  if (order && qs("[data-direct-edit-price]")) {
    directLoadPriceEdits(order).forEach((item, index) => {
      const cell = qs(`[data-direct-edit-total="${index}"]`);
      if (cell) cell.textContent = money.format(item.value || 0);
    });
    updateSaleTotalPreview();
    return;
  }
  const items = directLoadGroupedItems();
  items.forEach((item) => {
    const cell = qs(`[data-direct-item-total="${CSS.escape(item.sourceEntryId)}"]`);
    if (cell) cell.textContent = money.format(item.value || 0);
  });
  if (items.length) {
    const totalQty = items.reduce((sum, item) => sum + item.qty, 0);
    const totalValue = items.reduce((sum, item) => sum + item.value, 0);
    const quantityInput = qs('[name="quantity"]');
    const priceInput = qs('[name="price"]');
    if (quantityInput) quantityInput.value = totalQty;
    if (priceInput && totalQty > 0) priceInput.value = (totalValue / totalQty).toFixed(2);
  }
}

function setSaleFreightType(type = "entrega") {
  const isReturn = type === "retorno";
  const input = qs("#sale-freight-type");
  const button = qs("#toggle-freight-return");
  if (input) input.value = isReturn ? "retorno" : "entrega";
  if (button) {
    button.classList.toggle("active", isReturn);
    button.setAttribute("aria-pressed", String(isReturn));
    button.textContent = isReturn ? "Frete de retorno marcado" : "Marcar frete de retorno";
  }
}

function setSalePickupOrder(marked = false) {
  const input = qs("#sale-pickup-order");
  const button = qs("#toggle-pickup-order");
  if (input) input.value = marked ? "true" : "false";
  if (button) {
    button.classList.toggle("active", marked);
    button.setAttribute("aria-pressed", String(marked));
    button.textContent = marked ? "Retira marcado" : "Retira";
  }
}

export function resetSaleForm() {
  cancelCustomerLookup();
  qs('[name="quantity"]').readOnly = false;
  qs('[name="price"]').readOnly = false;
  editingOrderId = "";
  distributionDraft.entryId = "";
  distributionDraft.enabled = false;
  distributionDraft.entryIds = [];
  qs("#sale-form").reset();
  qs("#customer-search").value = "";
  setSaleProductLocked(false);
  qs('[name="price"]').value = "";
  qs('[name="quantity"]').value = "";
  qs('[name="quantity"]').removeAttribute("max");
  qs("#sale-stock-location").disabled = false;
  qs('[name="driver"]').value = "";
  qs('[name="salesperson"]').value = "";
  qs('[name="salesperson"]').disabled = false;
  qs('[name="payment"]').disabled = false;
  qs('[name="payment"]').dataset.term = "";
  qs('[name="payment"]').dataset.rule = "";
  qs("#sale-payment-term").value = "";
  qs("#sale-payment-term").readOnly = false;
  qs("#sale-payment-rule-status").textContent = "";
  qs("#sale-form-title").textContent = "Novo pedido de venda";
  qs("#sale-edit-tag").textContent = "Novo";
  qs("#sale-submit-btn").textContent = "Salvar pedido";
  qs("#last-sale-price").textContent = "Sem historico";
  qs("#last-sale-date").textContent = "Sem historico";
  qs("#sale-stock-location").value = "Divinopolis";
  setSaleFreightType("entrega");
  setSalePickupOrder(false);
  setSaleExtraItems([]);
  setSaleExtraItemsVisible(true);
  showDirectLoadInfo();
  renderDirectLoadItems();
  updateDirectLoadDestinationMode();
  updateSaleTotalPreview();
}

export function startEditOrder(orderId) {
  cancelCustomerLookup();
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  if (orderHasFinancialPayment(orderId)) {
    showToast("Pedido com recebimento baixado nao pode ser editado.");
    return;
  }
  editingOrderId = orderId;
  renderDirectLoadItems();
  qs('[name="quantity"]').readOnly = false;
  qs('[name="price"]').readOnly = false;
  distributionDraft.entryId = "";
  distributionDraft.enabled = false;
  distributionDraft.entryIds = [];

  qs("#customer-search").value = `${order.customer} - ${formatDocument(order.customerDoc)}`;
  qs("#customer-document").value = formatDocument(order.customerDoc);
  qs("#customer-name").value = order.customer;
  qs("#customer-address").value = order.address || "";
  qs("#customer-phone").value = order.phone || "";
  qs("#sale-product").value = order.productId;
  setSaleProductLocked(Boolean(order.directLoad || order.sourceEntryId));
  qs("#sale-stock-location").disabled = Boolean(order.directLoad || order.sourceEntryId);
  qs("#sale-stock-location").value = stockLocations.includes(order.stockLocation)
    ? order.stockLocation
    : "Divinopolis";
  qs('[name="salesperson"]').value = order.salesperson || "Edmilson";
  qs('[name="salesperson"]').disabled = false;
  qs('[name="driver"]').value = cleanDriverName(order.driver) || "";
  setSaleFreightType(order.freightType || "entrega");
  setSalePickupOrder(order.pickupOrder === true);
  qs('[name="quantity"]').value = order.qty;
  qs('[name="price"]').value = Number(order.price || order.value / order.qty).toFixed(2);
  const editableItems = !order.directLoad ? orderItems(order) : [];
  if (editableItems.length > 1) {
    const firstItem = editableItems[0];
    qs("#sale-product").value = firstItem.productId || order.productId;
    qs('[name="quantity"]').value = firstItem.qty;
    qs('[name="price"]').value = Number(firstItem.price || 0).toFixed(2);
    setSaleExtraItems(editableItems.slice(1));
  } else {
    setSaleExtraItems([]);
  }
  setSaleExtraItemsVisible(!order.directLoad && !order.sourceEntryId);
  qs('[name="payment"]').value = order.payment || "Boleto";
  qs('[name="payment"]').disabled = false;
  qs('[name="payment"]').dataset.term = order.paymentTerm || "";
  qs("#sale-payment-term").value = order.paymentTerm || "";
  qs("#sale-payment-term").readOnly = false;
  qs('[name="observation"]').value = order.observation || "";
  updateSaleTotalPreview();
  const sourceEntry =
    state.stockEntries.find((entry) => entry.id === order.sourceEntryId) ||
    state.stockEntries.find((entry) => entry.invoice === order.sourceInvoice);
  distributionDraft.enabled = Boolean(sourceEntry?.distributionStarted);
  showDirectLoadInfo(
    order.sourceInvoice || sourceEntry?.invoice || "",
    order.sourceFactoryOrder || sourceEntry?.factoryOrder || "",
    sourceEntry || null,
  );
  const directItems = order.directLoad || order.sourceEntryId ? orderItems(order) : [];
  if (directItems.length > 1) {
    const entryIds = new Set(
      [
        order.sourceEntryId,
        ...(order.sourceEntryIds || []),
        ...(order.directLoadItems || []).map((item) => item.sourceEntryId),
      ].filter(Boolean),
    );
    const invoiceEntries = state.stockEntries.filter(
      (entry) =>
        entryIds.has(entry.id) ||
        entryAllocations(entry).some(
          (allocation) => allocation.type === "order" && allocation.orderId === order.id,
        ),
    );
    if (invoiceEntries.length) renderDirectLoadDistributionLedger(invoiceEntries);
    qs("#enable-load-distribution").hidden = true;
    qs("#direct-load-distribution-status").textContent =
      "Altere o preço unitário de cada produto. As quantidades continuam vinculadas à nota.";
    qs('[name="quantity"]').readOnly = true;
    qs('[name="price"]').readOnly = true;
    qs("#direct-load-info").hidden = false;
    qs("#direct-load-items-panel").hidden = false;
    qs("#direct-load-items-table").innerHTML = directItems
      .map(
        (item, index) => `
      <tr><td>${escapeHtml(item.product)}</td><td>${formatQty(item.qty)}</td>
        <td><input aria-label="Preço unitário: ${escapeAttr(item.product)}" type="number" min="0.01" step="0.01" value="${Number(item.price || 0).toFixed(2)}" data-direct-edit-price="${index}" /></td>
        <td class="right" data-direct-edit-total="${index}"></td></tr>
    `,
      )
      .join("");
    updateDirectLoadItemTotals();
  }
  qs("#sale-form-title").textContent = `Editar pedido ${order.id}`;
  qs("#sale-edit-tag").textContent = "Editando";
  qs("#sale-submit-btn").textContent = "Salvar alterações";
  if (!qs("#pedidos").classList.contains("active")) qs('[data-view="pedidos"]').click();
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function handleSale(event) {
  event.preventDefault();
  if (savingSale) return;
  const submitButton = qs("#sale-submit-btn");
  savingSale = true;
  if (submitButton) submitButton.disabled = true;
  try {
    refreshToday();
    const loggedUser = getLoggedUser();
    if (!loggedUser) {
      showLogin();
      showToast("Faca login para emitir o pedido.");
      return;
    }
    const data = new FormData(event.currentTarget);
    let product = state.stock.find((item) => item.id === data.get("product"));
    let qty = Number(data.get("quantity"));
    const price = Number(data.get("price"));
    const directStockLocation = directLoadStockDestination();
    const documentValue = cleanDocument(data.get("document"));
    const editingOrder = editingOrderId ? state.orders.find((item) => item.id === editingOrderId) : null;
    if (editingOrder && orderHasFinancialPayment(editingOrder.id)) {
      resetSaleForm();
      renderAll();
      showToast("Pedido bloqueado: existe uma baixa financeira registrada.");
      return;
    }
    const sourceEntryGroup = distributionDraft.entryIds
      .map((entryId) => state.stockEntries.find((entry) => entry.id === entryId))
      .filter(Boolean);
    const sourceEntry = distributionDraft.entryId
      ? state.stockEntries.find((entry) => entry.id === distributionDraft.entryId)
      : editingOrder?.sourceEntryId
        ? state.stockEntries.find((entry) => entry.id === editingOrder.sourceEntryId)
        : null;
    const sourceEntryProduct = findStockProductForEntry(sourceEntry);
    if (sourceEntryProduct) product = sourceEntryProduct;
    const isDirectLoad = Boolean(sourceEntry || editingOrder?.directLoad || editingOrder?.sourceEntryId);
    const stockLocation = isDirectLoad ? "" : normalizeLocation(data.get("stockLocation"));
    const stockQtyBeforeOrder = isDirectLoad ? null : productAvailableQty(product, stockLocation);
    const observation = String(data.get("observation") || "").trim();
    const driver = cleanDriverName(data.get("driver"));
    const freightType = data.get("freightType") === "retorno" ? "retorno" : "entrega";
    const pickupOrder = data.get("pickupOrder") === "true";
    const paymentInput = qs('[name="payment"]');

    const editingGroupedDirect = Boolean(
      editingOrder && isDirectLoad && orderItems(editingOrder).length > 1,
    );
    const editedDirectItems = editingGroupedDirect ? directLoadPriceEdits(editingOrder) : [];
    if (editingGroupedDirect) {
      if (
        editedDirectItems.some(
          (item) => !Number.isFinite(item.price) || item.price <= 0 || !Number.isFinite(item.value),
        )
      ) {
        showToast("Informe um preço unitário válido para cada produto.");
        return;
      }
      qty = editedDirectItems.reduce((sum, item) => sum + Number(item.qty), 0);
    }
    if (!product && !editingGroupedDirect) {
      showToast("Produto nao encontrado.");
      return;
    }
    if (!qty || qty <= 0) {
      showToast("Informe uma quantidade maior que zero.");
      return;
    }
    const isGroupedDirectMode = sourceEntryGroup.length > 1 && !editingOrderId;
    const groupedDirectRows = isGroupedDirectMode ? directLoadGroupedRows() : [];
    const groupedDirectItems = isGroupedDirectMode
      ? groupedDirectRows.filter((item) => item.qty > 0.009)
      : [];
    if (isGroupedDirectMode && !groupedDirectItems.length) {
      showToast("Informe a quantidade de pelo menos um produto da nota.");
      return;
    }
    if (isGroupedDirectMode) {
      const invalidGroupedQty = groupedDirectRows.find(
        (item) => item.qty < 0 || item.qty > item.remaining + 0.009,
      );
      if (invalidGroupedQty) {
        showToast(
          `Quantidade invalida para ${invalidGroupedQty.product}. Saldo disponivel: ${formatQty(invalidGroupedQty.remaining)}.`,
        );
        return;
      }
      const distributionActive = Boolean(
        distributionDraft.enabled || sourceEntryGroup.some((entry) => entry.distributionStarted),
      );
      const partialWithoutDistribution =
        !distributionActive &&
        groupedDirectRows.some(
          (item) => Math.abs(Number(item.qty || 0) - Number(item.remaining || 0)) > 0.009,
        );
      if (partialWithoutDistribution) {
        showToast(
          "Para usar apenas parte da nota, clique em Distribuir carga. Sem distribuicao, todos os produtos devem fechar o saldo total da NF.",
        );
        return;
      }
    }
    if (isGroupedDirectMode) {
      qty = groupedDirectItems.reduce((sum, item) => sum + item.qty, 0);
    }
    if (
      isGroupedDirectMode &&
      !directStockLocation &&
      groupedDirectItems.some((item) => !item.price || item.price <= 0)
    ) {
      showToast("Informe o preco unitario dos produtos que serao salvos nesta parte.");
      return;
    }
    syncSaleExtraItemDrafts();
    const standardOrderItems = !isDirectLoad
      ? buildStandardOrderItems(product, qty, price, stockLocation, saleExtraItemDrafts)
      : [];
    if (standardOrderItems.length) {
      if (
        standardOrderItems.some(
          (item) => !item.productId || !item.qty || item.qty <= 0 || !item.price || item.price <= 0,
        )
      ) {
        showToast("Informe produto, quantidade e preco unitario de todos os itens.");
        return;
      }
    }
    const currentDirectAllocation =
      sourceEntry && editingOrderId
        ? entryAllocations(sourceEntry).find((allocation) => allocation.orderId === editingOrderId)
        : null;
    const directAvailable = sourceEntryGroup.length
      ? sourceEntryGroup.reduce((sum, entry) => sum + entryRemainingQuantity(entry), 0)
      : sourceEntry
        ? entryRemainingQuantity(sourceEntry) + Number(currentDirectAllocation?.qty || 0)
        : 0;
    if (isDirectLoad && !editingGroupedDirect && sourceEntry && qty > directAvailable + 0.009) {
      showToast(`Quantidade maior que o saldo disponivel da nota: ${formatQty(directAvailable)}.`);
      return;
    }
    if (isDirectLoad && directStockLocation && !editingOrderId) {
      await sendDirectLoadQuantityToStock(directStockLocation, qty);
      return;
    }
    if (
      isDirectLoad &&
      !editingGroupedDirect &&
      sourceEntry &&
      !distributionDraft.enabled &&
      !sourceEntry.distributionStarted &&
      Math.abs(qty - directAvailable) > 0.009
    ) {
      showToast("Para usar apenas parte da quantidade, clique em Distribuir carga dentro do pedido.");
      return;
    }
    if (!isDirectLoad) {
      const stockCheck = hasStockForOrderItems(standardOrderItems, stockLocation, {
        creditOrder: editingOrder,
      });
      if (!stockCheck.ok) {
        showToast(
          `Estoque insuficiente em ${stockLocation}. Saldo disponivel para ${stockCheck.product}: ${formatQty(stockCheck.availableQty)}.`,
        );
        return;
      }
      qty = standardOrderItems.reduce((sum, item) => sum + item.qty, 0);
    }

    if (!directStockLocation && (!documentValue || !String(data.get("customer") || "").trim())) {
      showToast(
        "Informe o cliente ou deixe CPF/CNPJ e cliente em branco para enviar para Arcos/Divinopolis.",
      );
      return;
    }

    const existingCustomer = documentValue
      ? state.customers.find((item) => item.document === documentValue)
      : null;
    const candidateCustomer = {
      document: documentValue,
      name: plainCustomerText(data.get("customer") || existingCustomer?.name || ""),
      address: plainCustomerText(data.get("address") || existingCustomer?.address || ""),
      phone: data.get("phone") || existingCustomer?.phone || "",
      city: existingCustomer?.city || "",
      uf: existingCustomer?.uf || "",
      salesperson: existingCustomer?.salesperson || "",
      payment: existingCustomer?.payment || "",
      paymentTerm: existingCustomer?.paymentTerm || "",
    };
    const orderSalesperson =
      normalizeSalespersonName(data.get("salesperson")) || linkedCustomerSalesperson(candidateCustomer);
    if (!directStockLocation && !orderSalesperson) {
      showToast("Selecione o vendedor do pedido.");
      return;
    }
    const salespersonField = qs('[name="salesperson"]');
    if (salespersonField && orderSalesperson) {
      salespersonField.value = orderSalesperson;
      delete salespersonField.dataset.lockedValue;
      salespersonField.disabled = false;
    }
    const paymentRule = resolvePaymentRule(candidateCustomer);
    const paymentTermInput = qs("#sale-payment-term");
    const selectedPayment = paymentInput?.value || data.get("payment") || "";
    const typedPaymentTerm = String(paymentTermInput?.value || data.get("paymentTerm") || "").trim();
    const orderPayment = selectedPayment || paymentRule?.payment || state.paymentMethods[0] || "Boleto";
    const orderPaymentTerm = typedPaymentTerm || paymentInput?.dataset.term || paymentRule?.term || "";
    if (paymentTermInput) paymentTermInput.value = orderPaymentTerm || "";

    const commitCustomerSelection = () => {
      const customer = upsertCustomer({
        document: documentValue,
        name: data.get("customer"),
        address: data.get("address"),
        phone: data.get("phone"),
        salesperson: orderSalesperson || data.get("salesperson"),
      });
      if (editedDirectItems.length || groupedDirectItems.length) {
        (editingGroupedDirect ? editedDirectItems : groupedDirectItems).forEach((item) => {
          const itemProduct = findStockProductByName(item.product);
          if (itemProduct) customer.lastPrices[itemProduct.id] = item.price;
        });
      } else if (standardOrderItems.length) {
        standardOrderItems.forEach((item) => {
          customer.lastPrices[item.productId] = item.price;
        });
      } else if (product) {
        customer.lastPrices[product.id] = price;
      }
      if (documentValue && customer) {
        customer.salesperson = orderSalesperson || customer.salesperson || "";
        customer.payment = orderPayment || customer.payment || "";
        customer.paymentTerm = orderPaymentTerm || customer.paymentTerm || "";
        customer.updatedAt = new Date().toISOString();
      }
      return customer;
    };

    const value = groupedDirectItems.length
      ? groupedDirectItems.reduce((sum, item) => sum + item.value, 0)
      : standardOrderItems.length
        ? standardOrderItems.reduce((sum, item) => sum + item.value, 0)
        : qty * price;
    const orderUnitPrice =
      (groupedDirectItems.length || standardOrderItems.length) && qty ? value / qty : price;
    const isGroupedDirectOrder = Boolean(sourceEntry && sourceEntryGroup.length > 1 && !editingOrderId);
    const groupedProductsLabel = isGroupedDirectOrder
      ? groupedDirectItems
          .map((item) => `${item.product} ${formatQty(item.qty)} ${money.format(item.price)}`)
          .join(" / ")
      : "";
    const entriesById = new Map(sourceEntryGroup.map((entry) => [entry.id, entry]));
    const groupedOrderItems = groupedDirectItems.map((item) => {
      const entry = entriesById.get(item.sourceEntryId);
      return {
        sourceEntryId: item.sourceEntryId,
        sourceInvoice: entry?.invoice || "",
        sourceFactoryOrder: entry?.factoryOrder || "",
        productId: item.productId || "",
        product: item.product || "",
        qty: Number(item.qty || 0),
        price: Number(item.price || 0),
        value: Number(item.value || 0),
        stockLocation,
      };
    });
    const standardProductsLabel =
      standardOrderItems.length > 1
        ? standardOrderItems.map((item) => `${item.product} ${formatQty(item.qty)}`).join(" / ")
        : "";

    if (editingOrderId) {
      const order = editingOrder;
      if (!order) {
        resetSaleForm();
        showToast("Pedido nao encontrado para edicao.");
        return;
      }

      const result = applyPreparedOrderEdit(order, {
        customer: candidateCustomer,
        product,
        qty,
        price,
        standardOrderItems,
        standardProductsLabel,
        stockLocation,
        orderUnitPrice,
        value,
        orderPayment,
        orderPaymentTerm,
        orderSalesperson,
        driver,
        freightType,
        pickupOrder,
        observation,
        sourceEntry,
        editingGroupedDirect,
        editedDirectItems,
      });
      if (!result.ok) {
        showToast(
          result.reason === "stock"
            ? `Estoque insuficiente para salvar pedido entregue. Saldo de ${result.stockCheck.product}: ${formatQty(result.stockCheck.availableQty)}.`
            : result.reason === "direct-stock"
              ? `Quantidade maior que o saldo disponivel da nota: ${formatQty(result.availableQty)}.`
              : result.reason === "direct-price"
                ? "Informe um preço unitário válido para cada produto."
                : "Pedido bloqueado: existe uma baixa financeira registrada.",
        );
        return;
      }

      commitCustomerSelection();
      resetSaleForm();
      saveState();
      const cloudSaved = await saveStateToCloudNow();
      renderAll();
      if (!cloudSaved) {
        showCloudError(
          "Alteração mantida neste computador e aguardando confirmação do Supabase. Não feche esta página.",
        );
        showToast("Alteração ainda não confirmada pelo Supabase.");
        return;
      }
      showToast("Pedido atualizado.");
      return;
    }

    const customer = commitCustomerSelection();
    const id = nextOrderId(sourceEntry ? "PVN" : "PV", orderPage?.max || 0);
    state.reusableOrderIds = (state.reusableOrderIds || []).filter((reusableId) => reusableId !== id);
    const order = {
      id,
      customerDoc: customer.document,
      customer: customer.name,
      address: customer.address,
      phone: customer.phone,
      productId: product.id,
      product: groupedProductsLabel || standardProductsLabel || product.product,
      qty,
      price: orderUnitPrice,
      value,
      date: today,
      payment: orderPayment,
      paymentTerm: orderPaymentTerm,
      salesperson: orderSalesperson,
      freightType,
      pickupOrder,
      observation,
      status: "Aberto",
      deliveryStatus: isDirectLoad ? "Entregue" : "Pedido",
      stockPosted: isDirectLoad,
      driver: driver || (sourceEntry ? cleanDriverName(sourceEntry.loadedBy) : ""),
      deliveryForecast: sourceEntry?.date || "",
      deliveryNote: sourceEntry
        ? `Pedido vinculado a NF-e ${sourceEntry.invoice}. Pedido fabrica ${sourceEntry.factoryOrder || "-"}.`
        : "",
      stockLocation,
      directLoad: isDirectLoad,
      sourceEntryId: sourceEntry?.id || "",
      sourceEntryIds: sourceEntryGroup.length ? sourceEntryGroup.map((entry) => entry.id) : [],
      directLoadItems: groupedDirectItems,
      items: isGroupedDirectOrder ? groupedOrderItems : standardOrderItems,
      sourceInvoice: sourceEntry?.invoice || "",
      sourceFactoryOrder: sourceEntry?.factoryOrder || "",
      issuedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sellerUser: loggedUser.user,
      sellerName: loggedUser.name,
      sellerRole: loggedUser.role,
    };
    postPreparedOrder(order, {
      product,
      stockQtyBeforeOrder,
      sourceEntry,
      sourceEntryGroup,
      groupedDirectItems,
    });
    const remainingGroupEntryIds = sourceEntryGroup.length
      ? sourceEntryGroup
          .filter((entry) => entryRemainingQuantity(entry) > 0.009)
          .map((entry) => entry.id)
      : [];
    const directEntryId = sourceEntryGroup.length ? "" : sourceEntry?.id || "";
    const directRemaining = sourceEntryGroup.length
      ? 0
      : sourceEntry
        ? entryRemainingQuantity(sourceEntry)
        : 0;
    const hasPendingDirectDistribution = Boolean(
      (sourceEntryGroup.length && remainingGroupEntryIds.length) || directRemaining > 0.009,
    );
    if (isDirectLoad) {
      order.distributionPending = hasPendingDirectDistribution;
      order.distributionComplete = !hasPendingDirectDistribution;
    }
    resetSaleForm();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderCustomerOptions();
    renderAll();
    if (!cloudSaved) {
      showCloudError(
        "Pedido mantido neste computador e aguardando confirmação do Supabase. Não feche esta página.",
      );
    }
    if (directEntryId && directRemaining > 0.009) {
      createDirectOrderFromEntry(directEntryId);
      showToast(`Parte salva. Ainda falta distribuir ${formatQty(directRemaining)} desta nota.`);
      return;
    }
    if (remainingGroupEntryIds.length) {
      createDirectOrderFromEntryGroup(remainingGroupEntryIds.join(","));
      showToast("Parte salva. A nota ainda tem produto com saldo para distribuir.");
      return;
    }
    showToast(
      isDirectLoad
        ? "Distribuicao concluida. Pedido salvo."
        : "Pedido salvo. Estoque sera baixado somente na entrega.",
    );
  } finally {
    savingSale = false;
    if (submitButton) submitButton.disabled = false;
  }
}

export function bindOrderFormEvents() {
  qs("#sale-form").addEventListener("submit", handleSale);
  qs("#direct-load-items-table").addEventListener("input", updateDirectLoadItemTotals);
  qs("#enable-load-distribution").addEventListener("click", () => {
    const order = editingOrderId ? state.orders.find((item) => item.id === editingOrderId) : null;
    const entryId = distributionDraft.entryId || order?.sourceEntryId || "";
    const entry = state.stockEntries.find((item) => item.id === entryId);
    if (!entry) {
      showToast("Nota vinculada nao encontrada.");
      return;
    }
    distributionDraft.enabled = true;
    showDirectLoadInfo(entry.invoice || "", entry.factoryOrder || "", entry);
    renderDirectLoadItems(currentDirectLoadEntries(entry));
    updateDirectLoadItemTotals();
    qs('[name="quantity"]').focus();
    showToast("Distribuição ativada. Informe a quantidade deste pedido.");
  });
  qs("#cancel-edit-order").addEventListener("click", () => {
    resetSaleForm();
    showToast("Edicao cancelada.");
  });
  qs("#lookup-customer-btn").addEventListener("click", lookupCustomer);
  qs("#customer-search").addEventListener("input", cancelCustomerLookup);
  qs("#customer-document").addEventListener("input", cancelCustomerLookup);
  qs("#customer-search").addEventListener(
    "input",
    debounce(async () => {
      const value = qs("#customer-search").value.trim();
      renderCustomerOptions(value);
      updateDirectLoadDestinationMode();
      if (cloudReady && orderPage && (value.length >= 2 || cleanDocument(value).length >= 3)) {
        const token = ++customerSuggestToken;
        try {
          const res = await searchOrderCustomers(value);
          if (token !== customerSuggestToken) return;
          mergeKnownCustomers(res?.customers || []);
          if (qs("#customer-search")?.value.trim() === value) {
            renderCustomerOptions(value);
          }
        } catch {
          /* Mantém os resultados locais disponíveis. */
        }
      }
    }),
  );
  qs("#customer-search").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    lookupCustomer();
  });
  qs("#customer-search-results").addEventListener("click", (event) => {
    const button = event.target.closest("[data-select-customer]");
    if (!button) return;
    const customer = findCustomerByTerm(button.dataset.selectCustomer);
    if (customer) {
      fillCustomer(customer);
      showToast("Cliente selecionado.");
    }
  });
  qs("#customer-document").addEventListener("blur", () => {
    qs("#customer-search").value = qs("#customer-document").value;
    lookupCustomer();
  });
  qs("#customer-document").addEventListener(
    "input",
    debounce(() => {
      const value = cleanDocument(qs("#customer-document").value);
      applySaleSalesperson();
      updateDirectLoadDestinationMode();
      if (value.length === 11 || value.length === 14) {
        qs("#customer-search").value = qs("#customer-document").value;
        lookupCustomer();
      }
    }),
  );
  qs("#customer-name").addEventListener(
    "input",
    debounce(() => {
      applySaleSalesperson();
      applyCurrentPaymentRule();
      updateDirectLoadDestinationMode();
    }),
  );
  qs("#customer-address").addEventListener(
    "input",
    debounce(() => {
      applySaleSalesperson();
      applyCurrentPaymentRule();
      updateDirectLoadDestinationMode();
    }),
  );
  qs("#sale-product").addEventListener("change", applyLastPrice);
  qs("#sale-form").addEventListener("input", updateSaleTotalPreview);
  qs("#sale-form").addEventListener("change", updateSaleTotalPreview);
  qs("#add-sale-item").addEventListener("click", () => addSaleExtraItem());
  qs("#sale-extra-items-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-sale-extra-item]");
    if (!button) return;
    syncSaleExtraItemDrafts();
    saleExtraItemDrafts = saleExtraItemDrafts.filter(
      (item) => item.id !== button.dataset.removeSaleExtraItem,
    );
    renderSaleExtraItems();
  });
  qs("#sale-extra-items-table").addEventListener("input", () => {
    syncSaleExtraItemDrafts();
    updateSaleTotalPreview();
  });
  qs("#sale-extra-items-table").addEventListener("change", () => {
    syncSaleExtraItemDrafts();
    updateSaleTotalPreview();
  });
  qs("#toggle-freight-return").addEventListener("click", () => {
    setSaleFreightType(qs("#sale-freight-type").value === "retorno" ? "entrega" : "retorno");
  });
  qs("#toggle-pickup-order").addEventListener("click", () => {
    setSalePickupOrder(qs("#sale-pickup-order").value !== "true");
  });
  qs('[name="salesperson"]').addEventListener("change", applyCurrentPaymentRule);
  qs('[name="salesperson"]').addEventListener("focus", () => {
    const select = qs('[name="salesperson"]');
    const selected = normalizeSalespersonName(select.value);
    select.innerHTML = `<option value="">Selecione o vendedor</option>${salespersonOptions(selected)}`;
    select.value = selected;
  });
  qs("#sale-stock-location").addEventListener("change", () => {
    renderSaleProductOptions();
    updateDirectLoadDestinationMode();
  });
  ["#customer-search", "#customer-document", "#customer-name"].forEach((selector) => {
    qs(selector)?.addEventListener("input", updateDirectLoadDestinationMode);
    qs(selector)?.addEventListener("change", updateDirectLoadDestinationMode);
  });
}
