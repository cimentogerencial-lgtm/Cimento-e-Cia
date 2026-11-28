import {
  customerSearchOptions,
  fetchCnpjData,
  findCustomer,
  findCustomerByTerm,
  receitaMock,
  upsertCustomer,
} from "../clientes/clientes.js";
import {
  cleanDriverName,
  linkedCustomerSalesperson,
  normalizeSalespersonName,
  salespersonOptions,
} from "../configuracoes/configuracoes.js";
import {
  beginEntryDistribution,
  createDirectOrderFromEntry,
  createDirectOrderFromEntryGroup,
  currentDirectLoadEntries,
  directLoadGroupedItems,
  directLoadGroupedRows,
  directLoadStockDestination,
  entryAllocations,
  entryRemainingQuantity,
  renderDirectLoadItems,
  sendDirectLoadQuantityToStock,
  setSaleProductLocked,
  showDirectLoadInfo,
  updateDirectLoadDestinationMode,
  updateInvoiceDistributionStatus,
} from "../estoque/distribuicao.js";
import {
  changeOrderItemsStock,
  findStockProductByName,
  findStockProductForEntry,
  hasStockForOrderItems,
  makeEmptyLocations,
  normalizeLocation,
  productAvailableQty,
  stockLocations,
  syncProductTotal,
} from "../estoque/estoque.js";
import { syncProductBalanceFromLedger } from "../estoque/movimentacoes.js";
import {
  buildReceivablesForOrder,
  orderHasFinancialPayment,
  replaceOpenReceivablesForOrder,
} from "../financeiro/financeiro.js";
import { getLoggedUser, showLogin } from "../login/login.js";
import { buildStandardOrderItems, nextOrderId, orderItems } from "./pedidos.js";
import { debounce, qs, qsa, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDocument,
  formatQty,
  money,
  normalizeSearch,
  parseMoneyInput,
  refreshToday,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import {
  paymentRuleLabel,
  renderPaymentMethods,
  renderPaymentTerms,
  resolvePaymentRule,
} from "../shared/payments.js";
import { state } from "../shared/state.js";

export let editingOrderId = "";

export const distributionDraft = {
  entryId: "",
  enabled: false,
  entryIds: [],
};

export let saleExtraItemDrafts = [];

function currentSaleCustomerForSalesperson() {
  const documentValue = qs("#customer-document")?.value || "";
  const searchValue = qs("#customer-search")?.value || "";
  const nameValue = qs("#customer-name")?.value || "";
  const savedCustomer =
    findCustomer(documentValue) ||
    findCustomerByTerm(searchValue) ||
    findCustomerByTerm(nameValue);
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
  if (rule) {
    if (rule.payment && !state.paymentMethods.includes(rule.payment)) {
      state.paymentMethods.push(rule.payment);
      renderPaymentMethods();
    }
    if (
      rule.term &&
      !state.paymentTerms.some(
        (term) => normalizeSearch(term) === normalizeSearch(rule.term),
      )
    ) {
      state.paymentTerms.push(rule.term);
      renderPaymentTerms();
    }
    const selectedCustomerTerm =
      state.paymentTerms.find(
        (term) => normalizeSearch(term) === normalizeSearch(rule.term),
      ) ||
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
  const saleLocation = normalizeLocation(
    qs("#sale-stock-location")?.value || "Divinopolis",
  );
  const previousValue = productSelect.value;
  const lockedValue = saleLockedProductId(previousValue);
  productSelect.innerHTML = state.stock.length
    ? state.stock
        .map((item) => {
          const balance = syncProductBalanceFromLedger(item);
          return `<option value="${item.id}">${item.product} - ${saleLocation}: ${formatQty(balance[saleLocation] || 0)}</option>`;
        })
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
  const desiredValue =
    productSelect.disabled && lockedValue ? lockedValue : previousValue;
  if (
    desiredValue &&
    Array.from(productSelect.options).some(
      (option) => option.value === desiredValue,
    )
  ) {
    productSelect.value = desiredValue;
  }
  if (qs("#sale-extra-items-table")) {
    syncSaleExtraItemDrafts();
    renderSaleExtraItems();
  }
}

function saleProductOptionsHtml(selectedId = "") {
  const saleLocation = normalizeLocation(
    qs("#sale-stock-location")?.value || "Divinopolis",
  );
  return state.stock.length
    ? state.stock
        .map((item) => {
          const balance = syncProductBalanceFromLedger(item);
          const selected = item.id === selectedId ? "selected" : "";
          return `<option value="${item.id}" ${selected}>${escapeHtml(item.product)} - ${saleLocation}: ${formatQty(balance[saleLocation] || 0)}</option>`;
        })
        .join("")
    : `<option value="">Nenhum produto cadastrado</option>`;
}

export function syncSaleExtraItemDrafts() {
  saleExtraItemDrafts = qsa("#sale-extra-items-table tr").map((row) => ({
    id:
      row.dataset.saleExtraItem ||
      `EXTRA-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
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
  const quantity = Number(qs('[name="quantity"]')?.value || 0);
  const price = parseMoneyInput(qs('[name="price"]')?.value || "");
  let total = quantity * price;
  qsa("#sale-extra-items-table tr").forEach((row) => {
    const qty = Number(row.querySelector("[data-extra-qty]")?.value || 0);
    const unitPrice = parseMoneyInput(
      row.querySelector("[data-extra-price]")?.value || "",
    );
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
    id:
      item.id ||
      `EXTRA-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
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
  const directEntryId =
    distributionDraft.entryId || distributionDraft.entryIds[0] || "";
  const directEntry = directEntryId
    ? state.stockEntries.find((entry) => entry.id === directEntryId)
    : null;
  const directProduct = findStockProductForEntry(directEntry);
  if (directProduct?.id) return directProduct.id;

  const editingOrder = editingOrderId
    ? state.orders.find((order) => order.id === editingOrderId)
    : null;
  if (editingOrder?.directLoad || editingOrder?.sourceEntryId) {
    const editingEntry = editingOrder.sourceEntryId
      ? state.stockEntries.find(
          (entry) => entry.id === editingOrder.sourceEntryId,
        )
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
    <button class="customer-result-row" type="button" data-select-customer="${customer.document}">
      <strong>${customer.name || "Cliente sem nome"}</strong>
      <span>${formatDocument(customer.document)}${customer.phone ? ` a€¢ ${customer.phone}` : ""}</span>
      <small>${customer.address || "Endereco nao informado"}</small>
    </button>
  `,
        )
        .join("")
    : `
    <div class="customer-result-empty">Nenhum cliente encontrado. Digite o CNPJ completo e clique em Buscar.</div>
  `;
}

function fillCustomer(customer) {
  qs("#customer-search").value =
    `${customer.name} - ${formatDocument(customer.document)}`;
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
    qs("#customer-search").value ||
    qs("#customer-document").value ||
    qs("#customer-name").value;
  const doc = cleanDocument(searchTerm);
  let customer = findCustomerByTerm(searchTerm);

  if (!customer && doc.length === 14) {
    const button = qs("#lookup-customer-btn");
    button.disabled = true;
    button.textContent = "Buscando";
    try {
      const cnpjData = await fetchCnpjData(doc);
      customer = upsertCustomer(cnpjData);
    } catch (error) {
      const fallback = receitaMock[doc];
      if (fallback) {
        customer = upsertCustomer({ document: doc, ...fallback });
      } else {
        showToast("CNPJ nao encontrado na consulta. Confira o numero.");
        return;
      }
    } finally {
      button.disabled = false;
      button.textContent = "Buscar";
    }
  }

  if (!customer) {
    if (doc && ![11, 14].includes(doc.length)) {
      showToast("CPF/CNPJ incompleto. Confira o numero digitado.");
      return;
    }
    if (doc.length === 11) {
      showToast(
        "CPF nao possui consulta publica da Receita. Preencha o cliente manualmente.",
      );
      return;
    }
    showToast("Cliente nao encontrado. Preencha os dados para salvar.");
    return;
  }

  fillCustomer(customer);
  saveState();
  showToast("Dados do cliente preenchidos.");
}

export function applyLastPrice() {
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
    .sort((a, b) =>
      String(b.date || "").localeCompare(String(a.date || "")),
    )[0];
  const lastItem = lastOrder
    ? orderItems(lastOrder).find((item) => item.productId === productId)
    : null;
  const lastPrice =
    lastItem?.price || lastOrder?.price || customer?.lastPrices?.[productId];
  if (lastPrice) {
    priceInput.value = Number(lastPrice).toFixed(2);
  }

  const priceLabel = qs("#last-sale-price");
  const dateLabel = qs("#last-sale-date");
  if (priceLabel)
    priceLabel.textContent = lastPrice
      ? money.format(Number(lastPrice))
      : "Sem historico";
  if (dateLabel)
    dateLabel.textContent = lastOrder?.date
      ? lastOrder.date.split("-").reverse().join("/")
      : "Sem historico";
  updateSaleTotalPreview();
}

export function updateDirectLoadItemTotals() {
  const items = directLoadGroupedItems();
  items.forEach((item) => {
    const cell = qs(
      `[data-direct-item-total="${CSS.escape(item.sourceEntryId)}"]`,
    );
    if (cell) cell.textContent = money.format(item.value || 0);
  });
  if (items.length) {
    const totalQty = items.reduce((sum, item) => sum + item.qty, 0);
    const totalValue = items.reduce((sum, item) => sum + item.value, 0);
    const quantityInput = qs('[name="quantity"]');
    const priceInput = qs('[name="price"]');
    if (quantityInput) quantityInput.value = totalQty;
    if (priceInput && totalQty > 0)
      priceInput.value = (totalValue / totalQty).toFixed(2);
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
    button.textContent = isReturn
      ? "Frete de retorno marcado"
      : "Marcar frete de retorno";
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
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  if (orderHasFinancialPayment(orderId)) {
    showToast("Pedido com recebimento baixado nao pode ser editado.");
    return;
  }
  editingOrderId = orderId;
  distributionDraft.entryId = "";
  distributionDraft.enabled = false;
  distributionDraft.entryIds = [];

  qs("#customer-search").value =
    `${order.customer} - ${formatDocument(order.customerDoc)}`;
  qs("#customer-document").value = formatDocument(order.customerDoc);
  qs("#customer-name").value = order.customer;
  qs("#customer-address").value = order.address || "";
  qs("#customer-phone").value = order.phone || "";
  qs("#sale-product").value = order.productId;
  setSaleProductLocked(Boolean(order.directLoad || order.sourceEntryId));
  qs("#sale-stock-location").disabled = Boolean(
    order.directLoad || order.sourceEntryId,
  );
  qs("#sale-stock-location").value = stockLocations.includes(
    order.stockLocation,
  )
    ? order.stockLocation
    : "Divinopolis";
  qs('[name="salesperson"]').value = order.salesperson || "Edmilson";
  qs('[name="salesperson"]').disabled = false;
  qs('[name="driver"]').value = cleanDriverName(order.driver) || "";
  setSaleFreightType(order.freightType || "entrega");
  setSalePickupOrder(order.pickupOrder === true);
  qs('[name="quantity"]').value = order.qty;
  qs('[name="price"]').value = Number(
    order.price || order.value / order.qty,
  ).toFixed(2);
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
  qs("#sale-form-title").textContent = `Editar pedido ${order.id}`;
  qs("#sale-edit-tag").textContent = "Editando";
  qs("#sale-submit-btn").textContent = "Salvar alterações";
  qs('[data-view="pedidos"]').click();
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function handleSale(event) {
  event.preventDefault();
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
  const editingOrder = editingOrderId
    ? state.orders.find((item) => item.id === editingOrderId)
    : null;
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
      ? state.stockEntries.find(
          (entry) => entry.id === editingOrder.sourceEntryId,
        )
      : null;
  const sourceEntryProduct = findStockProductForEntry(sourceEntry);
  if (sourceEntryProduct) product = sourceEntryProduct;
  const isDirectLoad = Boolean(sourceEntry || editingOrder?.directLoad);
  const stockLocation = isDirectLoad
    ? ""
    : normalizeLocation(data.get("stockLocation"));
  const stockQtyBeforeOrder = isDirectLoad
    ? null
    : productAvailableQty(product, stockLocation);
  const observation = String(data.get("observation") || "").trim();
  const driver = cleanDriverName(data.get("driver"));
  const freightType =
    data.get("freightType") === "retorno" ? "retorno" : "entrega";
  const pickupOrder = data.get("pickupOrder") === "true";
  const paymentInput = qs('[name="payment"]');

  if (!product) {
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
      distributionDraft.enabled ||
      sourceEntryGroup.some((entry) => entry.distributionStarted),
    );
    const partialWithoutDistribution =
      !distributionActive &&
      groupedDirectRows.some(
        (item) =>
          Math.abs(Number(item.qty || 0) - Number(item.remaining || 0)) > 0.009,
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
    showToast(
      "Informe o preco unitario dos produtos que serao salvos nesta parte.",
    );
    return;
  }
  const standardOrderItems = !isDirectLoad
    ? buildStandardOrderItems(product, qty, price, stockLocation)
    : [];
  if (standardOrderItems.length) {
    if (
      standardOrderItems.some(
        (item) =>
          !item.productId ||
          !item.qty ||
          item.qty <= 0 ||
          !item.price ||
          item.price <= 0,
      )
    ) {
      showToast(
        "Informe produto, quantidade e preco unitario de todos os itens.",
      );
      return;
    }
  }
  const currentDirectAllocation =
    sourceEntry && editingOrderId
      ? entryAllocations(sourceEntry).find(
          (allocation) => allocation.orderId === editingOrderId,
        )
      : null;
  const directAvailable = sourceEntryGroup.length
    ? sourceEntryGroup.reduce(
        (sum, entry) => sum + entryRemainingQuantity(entry),
        0,
      )
    : sourceEntry
      ? entryRemainingQuantity(sourceEntry) +
        Number(currentDirectAllocation?.qty || 0)
      : 0;
  if (isDirectLoad && sourceEntry && qty > directAvailable + 0.009) {
    showToast(
      `Quantidade maior que o saldo disponivel da nota: ${formatQty(directAvailable)}.`,
    );
    return;
  }
  if (isDirectLoad && directStockLocation && !editingOrderId) {
    sendDirectLoadQuantityToStock(directStockLocation, qty);
    return;
  }
  if (
    isDirectLoad &&
    sourceEntry &&
    !distributionDraft.enabled &&
    !sourceEntry.distributionStarted &&
    Math.abs(qty - directAvailable) > 0.009
  ) {
    showToast(
      "Para usar apenas parte da quantidade, clique em Distribuir carga dentro do pedido.",
    );
    return;
  }
  if (!isDirectLoad) {
    const currentOrder = editingOrderId
      ? state.orders.find((item) => item.id === editingOrderId)
      : null;
    const currentOrderQty =
      currentOrder &&
      currentOrder.stockPosted &&
      !currentOrder.directLoad &&
      currentOrder.productId === product.id &&
      normalizeLocation(currentOrder.stockLocation) === stockLocation
        ? Number(currentOrder.qty || 0)
        : 0;
    const availableQty =
      productAvailableQty(product, stockLocation) + currentOrderQty;
    if (availableQty <= 0 || qty > availableQty) {
      showToast(
        `Estoque insuficiente em ${stockLocation}. Saldo disponivel: ${formatQty(availableQty)}.`,
      );
      return;
    }
  }

  if (!isDirectLoad && standardOrderItems.length > 1) {
    for (const item of standardOrderItems.slice(1)) {
      const itemProduct = state.stock.find(
        (stockItem) => stockItem.id === item.productId,
      );
      const availableQty = productAvailableQty(itemProduct, stockLocation);
      if (availableQty <= 0 || item.qty > availableQty) {
        showToast(
          `Estoque insuficiente em ${stockLocation}. Saldo disponivel para ${item.product || "produto"}: ${formatQty(availableQty)}.`,
        );
        return;
      }
    }
    qty = standardOrderItems.reduce((sum, item) => sum + item.qty, 0);
  }

  if (
    !directStockLocation &&
    (!documentValue || !String(data.get("customer") || "").trim())
  ) {
    showToast(
      "Informe o cliente ou deixe CPF/CNPJ e cliente em branco para enviar para Arcos/Divinopolis.",
    );
    return;
  }

  const customer = upsertCustomer({
    document: documentValue,
    name: data.get("customer"),
    address: data.get("address"),
    phone: data.get("phone"),
    salesperson: data.get("salesperson"),
  });
  if (groupedDirectItems.length) {
    groupedDirectItems.forEach((item) => {
      const itemProduct = findStockProductByName(item.product);
      if (itemProduct) customer.lastPrices[itemProduct.id] = item.price;
    });
  } else if (standardOrderItems.length) {
    standardOrderItems.forEach((item) => {
      customer.lastPrices[item.productId] = item.price;
    });
  } else {
    customer.lastPrices[product.id] = price;
  }
  const orderSalesperson =
    normalizeSalespersonName(data.get("salesperson")) ||
    linkedCustomerSalesperson(customer);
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
  const paymentRule = resolvePaymentRule(customer);
  const paymentTermInput = qs("#sale-payment-term");
  const selectedPayment = paymentInput?.value || data.get("payment") || "";
  const typedPaymentTerm = String(
    paymentTermInput?.value || data.get("paymentTerm") || "",
  ).trim();
  const orderPayment =
    selectedPayment ||
    paymentRule?.payment ||
    state.paymentMethods[0] ||
    "Boleto";
  const orderPaymentTerm =
    typedPaymentTerm || paymentInput?.dataset.term || paymentRule?.term || "";
  if (paymentTermInput) paymentTermInput.value = orderPaymentTerm || "";

  const value = groupedDirectItems.length
    ? groupedDirectItems.reduce((sum, item) => sum + item.value, 0)
    : standardOrderItems.length
      ? standardOrderItems.reduce((sum, item) => sum + item.value, 0)
      : qty * price;
  const orderUnitPrice =
    (groupedDirectItems.length || standardOrderItems.length) && qty
      ? value / qty
      : price;
  const isGroupedDirectOrder = Boolean(
    sourceEntry && sourceEntryGroup.length > 1 && !editingOrderId,
  );
  const groupedProductsLabel = isGroupedDirectOrder
    ? groupedDirectItems
        .map(
          (item) =>
            `${item.product} ${formatQty(item.qty)} ${money.format(item.price)}`,
        )
        .join(" / ")
    : "";
  const groupedOrderItems = groupedDirectItems.map((item) => ({
    productId: item.productId || "",
    product: item.product || "",
    qty: Number(item.qty || 0),
    price: Number(item.price || 0),
    value: Number(item.value || 0),
    stockLocation,
  }));
  const standardProductsLabel =
    standardOrderItems.length > 1
      ? standardOrderItems
          .map((item) => `${item.product} ${formatQty(item.qty)}`)
          .join(" / ")
      : "";

  if (editingOrderId) {
    const order = editingOrder;
    if (!order) {
      resetSaleForm();
      showToast("Pedido nao encontrado para edicao.");
      return;
    }

    const editingDirectLoad = Boolean(order.directLoad || order.sourceEntryId);
    const originalDirectItems = editingDirectLoad ? orderItems(order) : [];
    const originalDirectProductId = order.productId;
    const originalDirectProduct = order.product;
    const originalDirectLoadItems = Array.isArray(order.directLoadItems)
      ? order.directLoadItems.map((item) => ({ ...item }))
      : [];

    const wasDelivered = order.stockPosted;
    if (wasDelivered && !order.directLoad)
      changeOrderItemsStock(order, 1, "Estorno de ajuste de pedido");

    if (wasDelivered) {
      if (!order.directLoad) {
        const stockCheck = hasStockForOrderItems(
          standardOrderItems,
          stockLocation,
        );
        if (!stockCheck.ok) {
          changeOrderItemsStock(order, -1, "Reaplicacao de pedido");
          showToast(
            `Estoque insuficiente para salvar pedido entregue. Saldo de ${stockCheck.product}: ${formatQty(stockCheck.availableQty)}.`,
          );
          return;
        }
      }
      if (!order.directLoad) {
        const updatedStockOrder = {
          ...order,
          items: standardOrderItems,
          stockLocation,
        };
        changeOrderItemsStock(updatedStockOrder, -1, "Ajuste de pedido");
      }
    }

    order.customerDoc = customer.document;
    order.customer = customer.name;
    order.address = customer.address;
    order.phone = customer.phone;
    if (editingDirectLoad) {
      const directValue = qty * price;
      order.productId = originalDirectProductId || product.id;
      order.product = originalDirectProduct || product.product;
      order.qty = qty;
      order.price = price;
      order.value = directValue;
      if (originalDirectItems.length === 1) {
        order.items = [
          {
            ...originalDirectItems[0],
            qty,
            price,
            value: directValue,
          },
        ];
      } else if (originalDirectItems.length > 1) {
        order.items = order.items || [];
      } else {
        order.items = [];
      }
      order.directLoadItems = originalDirectLoadItems;
    } else {
      order.productId = product.id;
      order.product = standardProductsLabel || product.product;
      order.qty = qty;
      order.price = orderUnitPrice;
      order.value = value;
      order.items = standardOrderItems;
    }
    order.payment = orderPayment;
    order.paymentTerm = orderPaymentTerm;
    order.salesperson = orderSalesperson;
    order.driver = driver;
    order.freightType = freightType;
    order.pickupOrder = pickupOrder;
    order.observation = observation;
    order.stockLocation = editingDirectLoad
      ? order.stockLocation
      : stockLocation;
    order.updatedAt = new Date().toISOString();

    if (order.directLoad && sourceEntry) {
      const allocation = entryAllocations(sourceEntry).find(
        (item) => item.orderId === order.id,
      );
      if (allocation) allocation.qty = qty;
      updateInvoiceDistributionStatus(sourceEntry);
    }

    replaceOpenReceivablesForOrder(order);

    if (documentValue && customer) {
      customer.salesperson = orderSalesperson || customer.salesperson || "";
      customer.payment = orderPayment || customer.payment || "";
      customer.paymentTerm = orderPaymentTerm || customer.paymentTerm || "";
      customer.updatedAt = new Date().toISOString();
    }
    resetSaleForm();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Alteração mantida neste computador e aguardando confirmação do Firebase. Não feche esta página.",
      );
      showToast("Alteração ainda não confirmada pelo Firebase.");
      return;
    }
    showToast("Pedido atualizado.");
    return;
  }

  const id = nextOrderId(sourceEntry ? "PVN" : "PV");
  state.reusableOrderIds = (state.reusableOrderIds || []).filter(
    (reusableId) => reusableId !== id,
  );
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
    driver:
      driver || (sourceEntry ? cleanDriverName(sourceEntry.loadedBy) : ""),
    deliveryForecast: sourceEntry?.date || "",
    deliveryNote: sourceEntry
      ? `Pedido vinculado a NF-e ${sourceEntry.invoice}. Pedido fabrica ${sourceEntry.factoryOrder || "-"}.`
      : "",
    stockLocation,
    directLoad: isDirectLoad,
    sourceEntryId: sourceEntry?.id || "",
    sourceEntryIds: sourceEntryGroup.length
      ? sourceEntryGroup.map((entry) => entry.id)
      : [],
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
  state.orders.unshift(order);
  if (!isDirectLoad) {
    product.locations = product.locations || makeEmptyLocations();
    product.locations[stockLocation] = stockQtyBeforeOrder;
    syncProductTotal(product);
    order.stockPosted = false;
    order.deliveryStatus = "Pedido";
  }
  if (sourceEntry) {
    const allocationEntries = sourceEntryGroup.length
      ? sourceEntryGroup
      : [sourceEntry];
    const groupedItemByEntryId = new Map(
      groupedDirectItems.map((item) => [item.sourceEntryId, item]),
    );
    allocationEntries.forEach((entry) => {
      const allocationQty = groupedItemByEntryId.has(entry.id)
        ? Number(groupedItemByEntryId.get(entry.id).qty || 0)
        : sourceEntryGroup.length
          ? entryRemainingQuantity(entry)
          : Math.min(qty, entryRemainingQuantity(entry));
      if (allocationQty <= 0.009) return;
      beginEntryDistribution(entry);
      entryAllocations(entry).push({
        id: `ALOC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        type: "order",
        orderId: id,
        qty: allocationQty,
        customer: order.customer,
        customerDoc: order.customerDoc,
        sourceEntryId: entry.id,
        sourceInvoice: entry.invoice || "",
        sourceFactoryOrder: entry.factoryOrder || "",
        product: entry.product || "",
        createdAt: new Date().toISOString(),
      });
      entry.generatedOrderId = id;
      entry.linkedOrderId = id;
      state.notes.forEach((note) => {
        if (
          note.number === entry.invoice &&
          normalizeSearch(note.supplier) === normalizeSearch(entry.supplier)
        ) {
          note.linkedOrderIds = Array.isArray(note.linkedOrderIds)
            ? note.linkedOrderIds
            : [];
          if (!note.linkedOrderIds.includes(id)) note.linkedOrderIds.push(id);
          note.linkedOrderId = id;
        }
      });
      updateInvoiceDistributionStatus(entry);
    });
  }
  state.receivables.unshift(...buildReceivablesForOrder(order));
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
    (sourceEntryGroup.length && remainingGroupEntryIds.length) ||
    directRemaining > 0.009,
  );
  if (isDirectLoad) {
    order.distributionPending = hasPendingDirectDistribution;
    order.distributionComplete = !hasPendingDirectDistribution;
  }
  if (documentValue && customer) {
    customer.salesperson = orderSalesperson || customer.salesperson || "";
    customer.payment = orderPayment || customer.payment || "";
    customer.paymentTerm = orderPaymentTerm || customer.paymentTerm || "";
    customer.updatedAt = new Date().toISOString();
  }
  resetSaleForm();
  saveState();
  const cloudSaved = await saveStateToCloudNow();
  renderCustomerOptions();
  renderAll();
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      "Pedido mantido neste computador e aguardando confirmação do Firebase. Não feche esta página.",
    );
  }
  if (directEntryId && directRemaining > 0.009) {
    createDirectOrderFromEntry(directEntryId);
    showToast(
      `Parte salva. Ainda falta distribuir ${formatQty(directRemaining)} desta nota.`,
    );
    return;
  }
  if (remainingGroupEntryIds.length) {
    createDirectOrderFromEntryGroup(remainingGroupEntryIds.join(","));
    showToast(
      "Parte salva. A nota ainda tem produto com saldo para distribuir.",
    );
    return;
  }
  showToast(
    isDirectLoad
      ? "Distribuicao concluida. Pedido salvo."
      : "Pedido salvo. Estoque sera baixado somente na entrega.",
  );
}

export function bindOrderFormEvents() {
  qs("#sale-form").addEventListener("submit", handleSale);
  qs("#direct-load-items-table").addEventListener(
    "input",
    updateDirectLoadItemTotals,
  );
  qs("#enable-load-distribution").addEventListener("click", () => {
    const order = editingOrderId
      ? state.orders.find((item) => item.id === editingOrderId)
      : null;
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
  qs("#customer-search").addEventListener(
    "input",
    debounce(() => {
      const value = qs("#customer-search").value.trim();
      renderCustomerOptions(value);
      updateDirectLoadDestinationMode();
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
      saveState();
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
    setSaleFreightType(
      qs("#sale-freight-type").value === "retorno" ? "entrega" : "retorno",
    );
  });
  qs("#toggle-pickup-order").addEventListener("click", () => {
    setSalePickupOrder(qs("#sale-pickup-order").value !== "true");
  });
  qs('[name="salesperson"]').addEventListener(
    "change",
    applyCurrentPaymentRule,
  );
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
  ["#customer-search", "#customer-document", "#customer-name"].forEach(
    (selector) => {
      qs(selector)?.addEventListener("input", updateDirectLoadDestinationMode);
      qs(selector)?.addEventListener("change", updateDirectLoadDestinationMode);
    },
  );
}
