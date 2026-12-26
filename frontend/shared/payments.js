import { findCustomer, findCustomerByTerm } from "../clientes/consulta.js";
import { canonicalPaymentMethod } from "../configuracoes/regras.js";
import { qs, qsa, showToast } from "./dom.js";
import { persistStateLocally, saveState } from "./sync.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  normalizeSearch,
  plainCustomerText,
} from "./format.js";
import { renderAll } from "./navigation.js";
import { state } from "./store.js";

export function renderPaymentMethods() {
  const options = state.paymentMethods
    .map(
      (method) =>
        `<option value="${escapeAttr(method)}">${escapeHtml(method)}</option>`,
    )
    .join("");
  qsa('[name="payment"], [data-receivable-payment]').forEach((select) => {
    const current =
      select.value || select.dataset.current || state.paymentMethods[0] || "";
    select.innerHTML = options;
    select.value = state.paymentMethods.includes(current)
      ? current
      : state.paymentMethods[0] || "";
  });
  const methodsRows = state.paymentMethods
    .map(
      (method) => `
    <tr>
      <td><input class="settings-input" data-payment-method="${escapeAttr(method)}" value="${escapeAttr(method)}" /></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-payment="${escapeAttr(method)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-payment="${escapeAttr(method)}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
  const configCount = qs("#payment-methods-count");
  const configTable = qs("#payment-methods-table");
  const clientCount = qs("#client-payment-methods-count");
  const clientTable = qs("#client-payment-methods-table");
  const financeCount = qs("#finance-payment-methods-count");
  const financeTable = qs("#finance-payment-methods-table");
  if (configCount)
    configCount.textContent = `${state.paymentMethods.length} formas`;
  if (configTable) configTable.innerHTML = methodsRows;
  if (clientCount)
    clientCount.textContent = `${state.paymentMethods.length} formas`;
  if (clientTable) clientTable.innerHTML = methodsRows;
  if (financeCount)
    financeCount.textContent = `${state.paymentMethods.length} formas`;
  if (financeTable) financeTable.innerHTML = methodsRows;
  renderCustomerPaymentOptions();
  renderPaymentTerms();
  renderPaymentRulesSettings();
}

function paymentMethodOptions(selected = "") {
  return state.paymentMethods
    .map(
      (method) =>
        `<option value="${escapeAttr(method)}" ${method === selected ? "selected" : ""}>${escapeHtml(method)}</option>`,
    )
    .join("");
}

export function renderCustomerPaymentOptions(selected = "") {
  const select = qs("#customer-payment");
  if (!select) return;
  const savedValue = plainCustomerText(selected || "");
  const current = canonicalPaymentMethod(savedValue) || savedValue;
  const methods = [...state.paymentMethods];
  if (
    current &&
    !methods.some(
      (method) => normalizeSearch(method) === normalizeSearch(current),
    )
  ) {
    methods.push(current);
  }
  select.innerHTML = [
    `<option value="">Selecione a forma de pagamento</option>`,
    ...methods.map(
      (method) =>
        `<option value="${escapeAttr(method)}">${escapeHtml(method)}</option>`,
    ),
  ].join("");
  select.value =
    methods.find(
      (method) => normalizeSearch(method) === normalizeSearch(current),
    ) || "";
}

export function renderCustomerPaymentTermOptions(selected = "") {
  const select = qs("#customer-payment-term");
  if (!select) return;
  const current = plainCustomerText(selected || "");
  const terms = [...state.paymentTerms];
  if (
    current &&
    !terms.some((term) => normalizeSearch(term) === normalizeSearch(current))
  ) {
    terms.push(current);
  }
  select.innerHTML = terms.length
    ? [
        `<option value="">Selecione o prazo</option>`,
        ...terms.map(
          (term) =>
            `<option value="${escapeAttr(term)}">${escapeHtml(term)}</option>`,
        ),
      ].join("")
    : `<option value="">Nenhum prazo cadastrado</option>`;
  select.value =
    terms.find((term) => normalizeSearch(term) === normalizeSearch(current)) ||
    "";
}

export function renderPaymentTerms() {
  const saleTermSelect = qs("#sale-payment-term");
  if (saleTermSelect) {
    const current = saleTermSelect.value || "";
    saleTermSelect.innerHTML = [
      `<option value="">Selecione o prazo</option>`,
      ...state.paymentTerms.map(
        (term) =>
          `<option value="${escapeAttr(term)}">${escapeHtml(term)}</option>`,
      ),
    ].join("");
    saleTermSelect.value = state.paymentTerms.includes(current) ? current : "";
  }
  const rows = state.paymentTerms.length
    ? state.paymentTerms
        .map(
          (term) => `
    <tr>
      <td><input class="settings-input" data-payment-term="${escapeAttr(term)}" value="${escapeAttr(term)}" /></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-term="${escapeAttr(term)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-term="${escapeAttr(term)}">Excluir</button>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="2" class="empty-row">Nenhum prazo cadastrado.</td>
    </tr>
  `;
  [
    ["#payment-terms-count", "#payment-terms-table"],
    ["#client-payment-terms-count", "#client-payment-terms-table"],
    ["#finance-payment-terms-count", "#finance-payment-terms-table"],
  ].forEach(([countSelector, tableSelector]) => {
    const count = qs(countSelector);
    const table = qs(tableSelector);
    if (count) count.textContent = `${state.paymentTerms.length} prazos`;
    if (table) table.innerHTML = rows;
  });
  renderCustomerPaymentTermOptions();
}

function renderPaymentRuleReferenceOptions() {
  const type = qs("#payment-rule-type")?.value || "city";
  const select = qs("#payment-rule-reference");
  if (!select) return;
  const current = select.value || "";
  const options =
    type === "seller"
      ? state.salespeople
      : Array.from(
          new Set(
            [
              ...state.sellerCities.map((rule) => rule.city),
              ...state.paymentRules
                .filter((rule) => rule.type === "city")
                .map((rule) => rule.reference),
            ].filter(Boolean),
          ),
        ).sort((a, b) => a.localeCompare(b, "pt-BR"));
  select.innerHTML = options.length
    ? options
        .map(
          (value) =>
            `<option value="${escapeAttr(value)}" ${normalizeSearch(value) === normalizeSearch(current) ? "selected" : ""}>${escapeHtml(value)}</option>`,
        )
        .join("")
    : `<option value="">Nenhuma opção cadastrada</option>`;
  if (
    !options.some(
      (value) => normalizeSearch(value) === normalizeSearch(current),
    )
  ) {
    select.value = options[0] || "";
  }
}

function renderPaymentRuleTermOptions(selected = "") {
  const select = qs("#payment-rule-term");
  if (!select) return;
  const current = selected || select.value || "";
  const options = state.paymentTerms;
  select.innerHTML = options.length
    ? options
        .map(
          (value) =>
            `<option value="${escapeAttr(value)}" ${value === current ? "selected" : ""}>${escapeHtml(value)}</option>`,
        )
        .join("")
    : `<option value="">Nenhum prazo cadastrado</option>`;
  select.value = options.includes(current) ? current : options[0] || "";
}

export function renderPaymentRulesSettings() {
  const methodSelect = qs("#payment-rule-method");
  if (methodSelect)
    methodSelect.innerHTML = paymentMethodOptions(
      methodSelect.value || "Boleto",
    );
  renderPaymentRuleReferenceOptions();
  renderPaymentRuleTermOptions();
  const visibleRules = state.paymentRules.filter(
    (rule) => rule.type !== "customer",
  );
  const count = qs("#payment-rules-count");
  if (count) count.textContent = `${visibleRules.length} regras`;
  const table = qs("#payment-rules-table");
  if (!table) return;
  table.innerHTML = visibleRules.length
    ? visibleRules
        .map(
          (rule) => `
    <tr>
      <td>${rule.type === "customer" ? "Cliente" : rule.type === "seller" ? "Vendedor" : "Cidade"}</td>
      <td>${escapeHtml(rule.reference)}</td>
      <td>${escapeHtml(rule.payment)}</td>
      <td>${escapeHtml(rule.term)}</td>
      <td class="right">
        <button class="danger-btn" type="button" data-delete-payment-rule="${escapeAttr(rule.id)}">Excluir</button>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="5" class="empty-row">Nenhuma regra cadastrada.</td>
    </tr>
  `;
}

export function paymentRuleLabel(rule) {
  if (!rule) return "";
  const typeLabel =
    rule.type === "customer"
      ? "Cliente"
      : rule.type === "seller"
        ? "Vendedor"
        : "Cidade";
  return `${typeLabel}: ${rule.reference}`;
}

export function resolvePaymentRule(customer) {
  if (!customer) return null;
  const customerDocument = cleanDocument(customer.document);
  const savedCustomerRule = state.paymentRules.find((rule) => {
    if (rule.type !== "customer") return false;
    const sameDocument =
      customerDocument && cleanDocument(rule.document) === customerDocument;
    const sameName =
      normalizeSearch(rule.reference) === normalizeSearch(customer.name);
    return sameDocument || sameName;
  });
  const customerPayment = canonicalPaymentMethod(
    customer.payment || savedCustomerRule?.payment,
  );
  const customerPaymentTerm = plainCustomerText(
    customer.paymentTerm || savedCustomerRule?.term || "",
  );
  if (customerPayment || customerPaymentTerm) {
    return {
      id: `cliente-${customer.document}`,
      type: "customer",
      reference: customer.name,
      document: customer.document,
      payment: customerPayment,
      term: customerPaymentTerm,
    };
  }
  return null;
}

export function extractPaymentTerm(value) {
  const text = plainCustomerText(value);
  if (!/\d/.test(text)) return "";
  if (!/(PRAZO|DIA|DIAS|\/)/.test(text)) return "";
  return text
    .replace(/\bPRAZO\b/g, "")
    .replace(/\bDIAS?\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function paymentRuleKey(rule) {
  if (!rule) return "";
  const type = String(rule.type || "city")
    .trim()
    .toLowerCase();
  const reference = normalizeSearch(rule.reference || "");
  const documentValue = cleanDocument(rule.document || "");
  const payment = normalizeSearch(rule.payment || rule.method || "");
  const term = normalizeSearch(rule.term || "");
  if (!reference || !payment || !term) return "";
  return [type, documentValue, reference, payment, term].join("|");
}

export function normalizeDeletedPaymentRuleKeys(keys) {
  return Array.from(
    new Set(
      (Array.isArray(keys) ? keys : [])
        .map((key) => String(key || "").trim())
        .filter(Boolean),
    ),
  );
}

export function normalizePaymentRulesList(rules, deletedKeys = []) {
  const deletedSet = new Set(normalizeDeletedPaymentRuleKeys(deletedKeys));
  const byKey = new Map();
  (Array.isArray(rules) ? rules : []).forEach((rule, index) => {
    if (!rule) return;
    const incomingPayment = rule.payment || rule.method || "";
    const normalized = {
      id: rule.id || `prazo-${Date.now()}-${index}`,
      type: ["city", "seller", "customer"].includes(rule.type)
        ? rule.type
        : "city",
      reference: plainCustomerText(rule.reference || ""),
      document: cleanDocument(rule.document || ""),
      payment: state.paymentMethods.includes(incomingPayment)
        ? incomingPayment
        : incomingPayment || "Boleto",
      term: plainCustomerText(rule.term || ""),
    };
    const key = paymentRuleKey(normalized);
    if (
      !key ||
      deletedSet.has(key) ||
      !normalized.reference ||
      !normalized.payment ||
      !normalized.term
    )
      return;
    byKey.set(key, { ...(byKey.get(key) || {}), ...normalized });
  });
  return Array.from(byKey.values());
}

function removeDeletedPaymentRuleKey(rule) {
  const key = paymentRuleKey(rule);
  if (!key) return;
  state.deletedPaymentRuleKeys = normalizeDeletedPaymentRuleKeys(
    state.deletedPaymentRuleKeys,
  ).filter((deletedKey) => deletedKey !== key);
}

function upsertPaymentRule(
  type,
  reference,
  payment,
  term,
  document = "",
  options = {},
) {
  const cleanReference = plainCustomerText(reference);
  const cleanDoc = cleanDocument(document);
  if (!cleanReference || !payment || !term) return;
  const candidate = {
    type,
    reference: cleanReference,
    document: cleanDoc,
    payment,
    term: plainCustomerText(term),
  };
  state.deletedPaymentRuleKeys = normalizeDeletedPaymentRuleKeys(
    state.deletedPaymentRuleKeys,
  );
  if (options.restoreDeleted) {
    removeDeletedPaymentRuleKey(candidate);
  } else if (state.deletedPaymentRuleKeys.includes(paymentRuleKey(candidate))) {
    return;
  }
  const existing = state.paymentRules.find((rule) => {
    if (type === "customer" && cleanDoc)
      return rule.type === type && rule.document === cleanDoc;
    return (
      rule.type === type &&
      normalizeSearch(rule.reference) === normalizeSearch(cleanReference)
    );
  });
  if (existing) {
    existing.reference = cleanReference;
    existing.document = cleanDoc || existing.document || "";
    existing.payment = payment;
    existing.term = plainCustomerText(term);
    return;
  }
  state.paymentRules.push({
    id: `prazo-${Date.now()}-${state.paymentRules.length}`,
    type,
    reference: cleanReference,
    document: cleanDoc,
    payment,
    term: plainCustomerText(term),
  });
}

export function applyDefaultPaymentRulesIfNeeded() {
  const version = "payment-rules-divinopolis-edmilson-2026-06-19-v1";
  if (state.defaultPaymentRulesVersion === version) return false;
  upsertPaymentRule("city", "Divinopolis", "Boleto", "15");
  upsertPaymentRule("seller", "Edmilson", "Boleto", "21/28/35");
  state.defaultPaymentRulesVersion = version;
  persistStateLocally();
  return true;
}

function addPaymentMethod(name) {
  const cleanName = name.trim();
  if (!cleanName) return;
  if (
    state.paymentMethods.some(
      (method) => normalizeSearch(method) === normalizeSearch(cleanName),
    )
  ) {
    showToast("Forma de pagamento ja cadastrada.");
    return;
  }
  state.paymentMethods.push(cleanName);
  saveState();
  renderAll();
  showToast("Forma de pagamento adicionada.");
}

function savePaymentMethod(oldName, newName) {
  const cleanName = newName.trim();
  const index = state.paymentMethods.indexOf(oldName);
  if (index < 0 || !cleanName) return;
  state.paymentMethods[index] = cleanName;
  state.orders.forEach((order) => {
    if (order.payment === oldName) order.payment = cleanName;
  });
  state.receivables.forEach((receivable) => {
    if (receivable.payment === oldName) receivable.payment = cleanName;
  });
  state.paymentRules.forEach((rule) => {
    if (rule.payment === oldName) rule.payment = cleanName;
  });
  state.customers.forEach((customer) => {
    if (customer.payment === oldName) customer.payment = cleanName;
  });
  saveState();
  renderAll();
  showToast("Forma de pagamento salva.");
}

function deletePaymentMethod(name) {
  if (state.paymentMethods.length <= 1) {
    showToast("Mantenha pelo menos uma forma de pagamento.");
    return;
  }
  state.paymentMethods = state.paymentMethods.filter(
    (method) => method !== name,
  );
  const fallback = state.paymentMethods[0] || "";
  state.orders.forEach((order) => {
    if (order.payment === name) order.payment = fallback;
  });
  state.receivables.forEach((receivable) => {
    if (receivable.payment === name) receivable.payment = fallback;
  });
  state.paymentRules.forEach((rule) => {
    if (rule.payment === name) rule.payment = fallback;
  });
  state.customers.forEach((customer) => {
    if (customer.payment === name) customer.payment = fallback;
  });
  saveState();
  renderAll();
  showToast("Forma de pagamento excluida.");
}

function addPaymentTerm(term) {
  const cleanTerm = plainCustomerText(term);
  if (!cleanTerm) return;
  if (
    state.paymentTerms.some(
      (item) => normalizeSearch(item) === normalizeSearch(cleanTerm),
    )
  ) {
    showToast("Prazo ja cadastrado.");
    return;
  }
  state.paymentTerms.push(cleanTerm);
  saveState();
  renderAll();
  showToast("Prazo adicionado.");
}

function savePaymentTerm(oldTerm, newTerm) {
  const cleanTerm = plainCustomerText(newTerm);
  const index = state.paymentTerms.indexOf(oldTerm);
  if (index < 0 || !cleanTerm) return;
  const duplicate = state.paymentTerms.some(
    (term) =>
      term !== oldTerm && normalizeSearch(term) === normalizeSearch(cleanTerm),
  );
  if (duplicate) {
    showToast("Ja existe prazo com esse nome.");
    return;
  }
  state.paymentTerms[index] = cleanTerm;
  state.paymentRules.forEach((rule) => {
    if (rule.term === oldTerm) rule.term = cleanTerm;
  });
  state.customers.forEach((customer) => {
    if (customer.paymentTerm === oldTerm) customer.paymentTerm = cleanTerm;
  });
  state.orders.forEach((order) => {
    if (order.paymentTerm === oldTerm) order.paymentTerm = cleanTerm;
  });
  state.receivables.forEach((receivable) => {
    if (receivable.paymentTerm === oldTerm) receivable.paymentTerm = cleanTerm;
  });
  saveState();
  renderAll();
  showToast("Prazo salvo.");
}

function deletePaymentTerm(term) {
  if (state.paymentTerms.length <= 1) {
    showToast("Mantenha pelo menos um prazo cadastrado.");
    return;
  }
  const used =
    state.paymentRules.some((rule) => rule.term === term) ||
    state.customers.some((customer) => customer.paymentTerm === term) ||
    state.orders.some((order) => order.paymentTerm === term);
  if (used) {
    showToast("Nao e possivel excluir: prazo em uso.");
    return;
  }
  state.paymentTerms = state.paymentTerms.filter((item) => item !== term);
  saveState();
  renderAll();
  showToast("Prazo excluído.");
}

function addPaymentRule(
  type,
  referenceValue,
  payment,
  term,
  customerDocument = "",
) {
  if (type === "customer") {
    showToast("Regra por cliente deve ser alterada no cadastro do cliente.");
    return;
  }
  const referenceText = String(referenceValue || "").trim();
  if (!referenceText || !payment || !term) {
    showToast("Informe referencia, forma e prazo.");
    return;
  }
  let reference = referenceText;
  let documentValue = "";
  if (type === "customer") {
    const customer =
      findCustomer(customerDocument) || findCustomerByTerm(referenceText);
    if (!customer) {
      showToast("Cliente nao encontrado para criar regra.");
      return;
    }
    reference = customer.name;
    documentValue = customer.document;
  }
  upsertPaymentRule(type, reference, payment, term, documentValue, {
    restoreDeleted: true,
  });
  saveState();
  renderAll();
  showToast("Regra de prazo salva.");
}

function deletePaymentRule(ruleId) {
  const target = state.paymentRules.find((rule) => rule.id === ruleId);
  if (target) {
    const key = paymentRuleKey(target);
    if (key) {
      state.deletedPaymentRuleKeys = normalizeDeletedPaymentRuleKeys([
        ...(state.deletedPaymentRuleKeys || []),
        key,
      ]);
      state.paymentRules = state.paymentRules.filter(
        (rule) => paymentRuleKey(rule) !== key,
      );
    } else {
      state.paymentRules = state.paymentRules.filter(
        (rule) => rule.id !== ruleId,
      );
    }
  } else {
    state.paymentRules = state.paymentRules.filter(
      (rule) => rule.id !== ruleId,
    );
  }
  saveState();
  renderAll();
  showToast("Regra de prazo excluida.");
}

export function bindPaymentEvents() {
  const bindPaymentMethodForm = (formSelector, inputSelector) => {
    const form = qs(formSelector);
    const input = qs(inputSelector);
    if (!form || !input) return;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      addPaymentMethod(input.value);
      event.currentTarget.reset();
    });
  };
  const bindPaymentMethodTable = (selector) => {
    const table = qs(selector);
    if (!table) return;
    table.addEventListener("click", (event) => {
      const saveButton = event.target.closest("[data-save-payment]");
      if (saveButton) {
        const input = saveButton
          .closest("tr")
          ?.querySelector("[data-payment-method]");
        savePaymentMethod(saveButton.dataset.savePayment, input.value);
        return;
      }
      const deleteButton = event.target.closest("[data-delete-payment]");
      if (deleteButton) deletePaymentMethod(deleteButton.dataset.deletePayment);
    });
  };
  bindPaymentMethodForm("#payment-method-form", "#payment-method-name");
  bindPaymentMethodForm(
    "#client-payment-method-form",
    "#client-payment-method-name",
  );
  bindPaymentMethodForm(
    "#finance-payment-method-form",
    "#finance-payment-method-name",
  );
  bindPaymentMethodTable("#payment-methods-table");
  bindPaymentMethodTable("#client-payment-methods-table");
  bindPaymentMethodTable("#finance-payment-methods-table");
  const bindPaymentTermForm = (formSelector, inputSelector) => {
    const form = qs(formSelector);
    const input = qs(inputSelector);
    if (!form || !input) return;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      addPaymentTerm(input.value);
      event.currentTarget.reset();
    });
  };
  const bindPaymentTermTable = (selector) => {
    const table = qs(selector);
    if (!table) return;
    table.addEventListener("click", (event) => {
      const saveButton = event.target.closest("[data-save-term]");
      if (saveButton) {
        const input = saveButton
          .closest("tr")
          ?.querySelector("[data-payment-term]");
        savePaymentTerm(saveButton.dataset.saveTerm, input.value);
        return;
      }
      const deleteButton = event.target.closest("[data-delete-term]");
      if (deleteButton) deletePaymentTerm(deleteButton.dataset.deleteTerm);
    });
  };
  bindPaymentTermForm("#payment-term-form", "#payment-term-name");
  bindPaymentTermForm("#client-payment-term-form", "#client-payment-term-name");
  bindPaymentTermForm(
    "#finance-payment-term-form",
    "#finance-payment-term-name",
  );
  bindPaymentTermTable("#payment-terms-table");
  bindPaymentTermTable("#client-payment-terms-table");
  bindPaymentTermTable("#finance-payment-terms-table");
  qs("#payment-rule-type").addEventListener(
    "change",
    renderPaymentRuleReferenceOptions,
  );
  qs("#payment-rule-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const referenceInput = qs("#payment-rule-reference");
    addPaymentRule(
      qs("#payment-rule-type").value,
      referenceInput.value,
      qs("#payment-rule-method").value,
      qs("#payment-rule-term").value,
    );
  });
  qs("#payment-rules-table").addEventListener("click", (event) => {
    const deleteButton = event.target.closest("[data-delete-payment-rule]");
    if (deleteButton) deletePaymentRule(deleteButton.dataset.deletePaymentRule);
  });
}
