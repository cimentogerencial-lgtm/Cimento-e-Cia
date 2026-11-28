import {
  canonicalPaymentMethod,
  normalizeSalespersonName,
  renderCustomerSalespersonOptions,
  resolveCustomerSalesperson,
} from "../configuracoes/configuracoes.js";
import { renderCustomerOptions } from "../pedidos/formulario.js";
import { debounce, qs, qsa, showToast } from "../shared/dom.js";
import {
  persistStateLocally,
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  cleanDocument,
  formatDocument,
  normalizeSearch,
  plainCustomerText,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import {
  renderCustomerPaymentOptions,
  renderCustomerPaymentTermOptions,
} from "../shared/payments.js";
import { state } from "../shared/state.js";

let editingCustomerDocument = "";

let activeCustomerSearch = "";

let customerImportMode = "merge";

const customerBatchImportVersion = "clientes-7-planilhas-2026-06-23-v2";

export function importCustomerBatchIfNeeded() {
  const batch = Array.isArray(window.CIMENTO_CUSTOMER_BATCH)
    ? window.CIMENTO_CUSTOMER_BATCH
    : [];
  if (!batch.length) return false;
  if (
    state.customerBatchImportVersion === customerBatchImportVersion &&
    state.customers.length
  )
    return false;

  const previousCustomers = new Map(
    (state.customers || []).map((customer) => [
      cleanDocument(customer.document),
      customer,
    ]),
  );
  state.customers = [];
  batch.forEach((customer) => {
    const documentValue = cleanDocument(customer.document);
    if (![11, 14].includes(documentValue.length)) return;
    const previous = previousCustomers.get(documentValue);
    upsertCustomer({
      ...customer,
      document: documentValue,
      lastPrices: previous?.lastPrices || customer.lastPrices || {},
    });
  });
  state.customerBatchImportVersion = customerBatchImportVersion;
  persistStateLocally();
  return true;
}

export const receitaMock = {
  11222333000181: {
    name: "Construtora Alfa",
    address: "Av. Brasil, 1200 - Centro",
    phone: "(11) 3333-2020",
  },
  12345678000195: {
    name: "Deposito Sao Joao",
    address: "Rua das Obras, 44 - Vila Industrial",
    phone: "(11) 98888-1010",
  },
  52998247000160: {
    name: "Comercial de Cimentos Modelo Ltda",
    address: "Rua do Concreto, 85 - Distrito Comercial",
    phone: "(31) 3222-4500",
  },
  39053364021: {
    name: "Cliente Pessoa Fisica Modelo",
    address: "Rua Particular, 25 - Centro",
    phone: "(11) 97777-5555",
  },
};

export function customerCityText(customer) {
  const directCity = String(customer?.city || "").trim();
  if (directCity) return directCity;
  const address = normalizeSearch(customer?.address || "");
  const rule = state.sellerCities.find((item) =>
    address.includes(normalizeSearch(item.city)),
  );
  if (rule) return rule.city;
  return "";
}

function shortCityName(city) {
  const words = plainCustomerText(city)
    .split(/\s+/)
    .filter((word) => word && !["DA", "DE", "DO", "DAS", "DOS"].includes(word));
  return words.slice(0, 2).join(" ");
}

function customerAddressWithoutCity(customer) {
  const detailedAddress = [
    customer?.street,
    customer?.number,
    customer?.complement,
    customer?.neighborhood,
  ]
    .filter(Boolean)
    .join(", ");
  if (detailedAddress) return detailedAddress;
  const city = normalizeSearch(customerCityText(customer));
  if (!city) return customer?.address || "-";
  const parts = String(customer?.address || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const filtered = parts.filter(
    (part) =>
      normalizeSearch(part) !== city &&
      !normalizeSearch(part).includes(`${city} `),
  );
  const withoutCep = filtered
    .join(", ")
    .replace(/\bCEP\s*\d{5,8}\b/gi, "")
    .replace(/,\s*$/, "")
    .trim();
  return withoutCep || customer?.address || "-";
}

function customerFullAddress(parts = {}) {
  const cityUf = [parts.city, parts.uf].filter(Boolean).join(" - ");
  return [
    parts.street,
    parts.number,
    parts.complement,
    parts.neighborhood,
    cityUf,
  ]
    .map((value) => plainCustomerText(value || ""))
    .filter(Boolean)
    .join(", ");
}

const customerLegalNameWords = new Set([
  "ltda",
  "limitada",
  "me",
  "mei",
  "eireli",
  "sa",
  "epp",
]);

function customerSearchWords(value) {
  const words = normalizeSearch(value).split(" ").filter(Boolean);
  const meaningfulWords = words.filter(
    (word) => !customerLegalNameWords.has(word),
  );
  return meaningfulWords.length ? meaningfulWords : words;
}

function compactCustomerSearch(value) {
  return customerSearchWords(value)
    .join("")
    .replace(/[^a-z0-9]/g, "");
}

function isCustomerDocumentSearch(value) {
  const text = String(value || "").trim();
  return Boolean(text && /\d/.test(text) && /^[\d\s./()-]+$/.test(text));
}

function customerMatchesSearch(customer, searchValue) {
  const search = normalizeSearch(searchValue);
  const searchDoc = isCustomerDocumentSearch(searchValue)
    ? cleanDocument(searchValue)
    : "";
  if (!search && !searchDoc) return true;

  const nameValues = [
    customer.name,
    customer.fantasy,
    customer.razaoSocial,
    customer.nomeFantasia,
  ];
  const searchableNames = nameValues.map(normalizeSearch).filter(Boolean);
  const compactSearch = compactCustomerSearch(searchValue);
  const compactNames = nameValues.map(compactCustomerSearch).filter(Boolean);
  const searchWords = customerSearchWords(searchValue);

  const wordMatches = searchableNames.some((name) => {
    const nameWords = name.split(/\s+/).filter(Boolean);
    return searchWords.every((word) =>
      word.length === 1 ? nameWords.includes(word) : name.includes(word),
    );
  });
  const compactMatches =
    compactSearch.length >= 2 &&
    compactNames.some((value) => value.includes(compactSearch));
  return (
    wordMatches ||
    compactMatches ||
    (searchDoc && String(customer.document || "").includes(searchDoc))
  );
}

function customerSearchScore(customer, searchValue) {
  const search = compactCustomerSearch(searchValue);
  const name = compactCustomerSearch(customer.name || "");
  const fantasy = compactCustomerSearch(
    customer.fantasy || customer.nomeFantasia || "",
  );
  const documentValue = cleanDocument(customer.document || "");
  const searchDocument = isCustomerDocumentSearch(searchValue)
    ? cleanDocument(searchValue)
    : "";
  if (searchDocument && documentValue === searchDocument) return 1000;
  if (name === search || fantasy === search) return 900;
  if (name.startsWith(search) || fantasy.startsWith(search)) return 700;
  if (name.includes(search) || fantasy.includes(search)) return 500;
  return 100;
}

export function customerSearchOptions(searchValue = "") {
  const options = [
    ...state.customers,
    ...Object.entries(receitaMock).map(([document, customer]) => ({
      document,
      ...customer,
    })),
  ];
  const unique = new Map(
    options.map((customer) => [customer.document, customer]),
  );
  return Array.from(unique.values())
    .filter((customer) => customerMatchesSearch(customer, searchValue))
    .sort(
      (a, b) =>
        customerSearchScore(b, searchValue) -
          customerSearchScore(a, searchValue) ||
        String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"),
    );
}

export function renderCustomers() {
  const search =
    activeCustomerSearch || qs("#customers-search")?.value.trim() || "";
  const cityFilter = normalizeSearch(qs("#customers-city-filter")?.value || "");
  const sellerFilter = qs("#customers-seller-filter")?.value || "";
  const customers = state.customers.filter((customer) => {
    const city = normalizeSearch(customerCityText(customer));
    const seller = resolveCustomerSalesperson(customer);
    const cityMatches = !cityFilter || city.includes(cityFilter);
    const sellerMatches = !sellerFilter || seller === sellerFilter;
    return (
      customerMatchesSearch(customer, search) && cityMatches && sellerMatches
    );
  });

  const hasFilter = Boolean(search || cityFilter || sellerFilter);
  const visibleCustomers = hasFilter ? customers : customers.slice(0, 120);
  qs("#customers-count").textContent = hasFilter
    ? `${customers.length} encontrados`
    : `${customers.length} clientes`;
  const status = qs("#customers-search-status");
  if (status) {
    status.textContent = hasFilter
      ? customers.length
        ? "Resultado dos filtros selecionados."
        : "Nenhum cliente encontrado para os filtros selecionados."
      : customers.length > visibleCustomers.length
        ? `Mostrando os primeiros ${visibleCustomers.length}. Use os filtros para localizar mais rapido.`
        : "Digite um cliente e clique em buscar.";
  }

  qs("#customers-table").innerHTML = visibleCustomers.length
    ? visibleCustomers
        .map(
          (customer) => `
    <tr>
      <td><strong>${formatDocument(customer.document)}</strong></td>
      <td>${customer.name}</td>
      <td>${shortCityName(customerCityText(customer)) || "-"}</td>
      <td>${customerAddressWithoutCity(customer)}</td>
      <td>${resolveCustomerSalesperson(customer) || "-"}</td>
      <td class="right">
        <div class="order-actions">
          <button class="print-btn" type="button" data-edit-customer="${customer.document}">Editar</button>
          <button class="danger-btn" type="button" data-delete-customer="${customer.document}">Excluir</button>
        </div>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="6" class="empty-row">Nenhum cliente encontrado.</td>
    </tr>
  `;
}

function knownCityFromAddress(address = "") {
  const normalizedAddress = normalizeSearch(address);
  if (!normalizedAddress) return "";
  const knownCities = Array.from(
    new Map(
      [
        ...(state.freightRates || []).map((rate) => rate.city),
        ...(state.sellerCities || []).map((rule) => rule.city),
        ...(state.customers || []).map((customer) => customer.city),
      ]
        .map((city) => plainCustomerText(city || ""))
        .filter((city) => validAddressCityCandidate(city))
        .map((city) => [normalizeSearch(city), city]),
    ).values(),
  ).sort((a, b) => b.length - a.length);
  return (
    knownCities.find((city) => {
      const cityText = normalizeSearch(city);
      const index = normalizedAddress.indexOf(cityText);
      if (index < 0) return false;
      const before = normalizedAddress[index - 1] || " ";
      const after = normalizedAddress[index + cityText.length] || " ";
      return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
    }) || ""
  );
}

function validAddressCityCandidate(value = "") {
  const candidate = plainCustomerText(value)
    .replace(/^CIDADE\s*[:\-]?\s*/, "")
    .trim();
  if (!candidate || !/[A-Z]/.test(candidate)) return "";
  if (/^\d+$/.test(candidate) || /\bCEP\b/.test(candidate)) return "";
  if (/^(BAIRRO|JD\.?|JARDIM|CENTRO|DISTRITO)\b/.test(candidate)) return "";
  return candidate;
}

export function destinationCity(customer, address = "") {
  const city = String(customer?.city || "").trim();
  const uf = String(customer?.uf || "").trim();
  if (city) return uf ? `${city} / ${uf}` : city;

  const knownCity = knownCityFromAddress(address);
  if (knownCity) return knownCity;

  const cleanAddress = String(address || "").replace(
    /\bCEP\s*[:\-]?\s*\d{5}-?\d{3}\b/gi,
    "",
  );
  const cityUfMatch =
    cleanAddress.match(
      /(?:^|[,;-])\s*([^,;/-]+?)\s*\/\s*([A-Z]{2})(?:\b|$)/i,
    ) ||
    cleanAddress.match(/(?:^|[,;])\s*([^,;/-]+?)\s*-\s*([A-Z]{2})(?:\b|$)/i);
  if (cityUfMatch) {
    const matchedCity = validAddressCityCandidate(cityUfMatch[1]);
    if (matchedCity) return `${matchedCity} / ${cityUfMatch[2].toUpperCase()}`;
  }

  const addressParts = cleanAddress
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const ufIndex = addressParts.findIndex((part) => /^[A-Z]{2}$/i.test(part));
  if (ufIndex > 0) {
    const matchedCity = validAddressCityCandidate(addressParts[ufIndex - 1]);
    if (matchedCity)
      return `${matchedCity} / ${addressParts[ufIndex].toUpperCase()}`;
  }
  return "-";
}

function resetCustomerForm() {
  editingCustomerDocument = "";
  qs("#customer-form").reset();
  renderCustomerSalespersonOptions("");
  renderCustomerPaymentOptions("");
  renderCustomerPaymentTermOptions("");
  qs("#customer-form-title").textContent = "Cadastro de cliente";
  qs("#customer-edit-tag").textContent = "Novo";
  qs("#customer-submit-btn").textContent = "Salvar cliente";
}

function startEditCustomer(documentValue) {
  const customer = findCustomer(documentValue);
  if (!customer) return;
  const form = qs("#customer-form");

  editingCustomerDocument = customer.document;
  form.elements.document.value = formatDocument(customer.document);
  form.elements.name.value = customer.name;
  if (form.elements.fantasy)
    form.elements.fantasy.value = customer.fantasy || "";
  form.elements.street.value = customer.street || customer.address || "";
  form.elements.number.value = customer.number || "";
  form.elements.neighborhood.value = customer.neighborhood || "";
  form.elements.city.value = customer.city || "";
  form.elements.uf.value = customer.uf || "";
  form.elements.phone.value = customer.phone || "";
  renderCustomerSalespersonOptions(resolveCustomerSalesperson(customer));
  renderCustomerPaymentOptions(customer.payment || "");
  renderCustomerPaymentTermOptions(customer.paymentTerm || "");
  qs("#customer-form-title").textContent = "Editar cliente";
  qs("#customer-edit-tag").textContent = "Editando";
  qs("#customer-submit-btn").textContent = "Salvar alterações";
  qs('[data-view="clientes"]').click();
  qs("#customer-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

function fillCustomerRegisterForm(customer) {
  const form = qs("#customer-form");
  form.elements.document.value = formatDocument(customer.document);
  form.elements.name.value = customer.name || "";
  if (form.elements.fantasy)
    form.elements.fantasy.value = customer.fantasy || "";
  form.elements.street.value = customer.street || customer.address || "";
  form.elements.number.value = customer.number || "";
  form.elements.neighborhood.value = customer.neighborhood || "";
  form.elements.city.value = customer.city || "";
  form.elements.uf.value = customer.uf || "";
  form.elements.phone.value = customer.phone || "";
  renderCustomerSalespersonOptions(resolveCustomerSalesperson(customer));
  renderCustomerPaymentOptions(customer.payment || "");
  renderCustomerPaymentTermOptions(customer.paymentTerm || "");
}

async function lookupCustomerRegister() {
  const form = qs("#customer-form");
  const doc = cleanDocument(form.elements.document.value);
  if (![11, 14].includes(doc.length)) {
    showToast("Digite CPF ou CNPJ completo, somente numeros.");
    return;
  }

  let customer = findCustomer(doc);
  if (!customer && receitaMock[doc]) {
    customer = upsertCustomer({ document: doc, ...receitaMock[doc] });
  }

  const button = qs("#lookup-customer-register-btn");
  if (!customer && doc.length === 14) {
    button.disabled = true;
    button.textContent = "Buscando";
    try {
      customer = upsertCustomer(await fetchCnpjData(doc));
    } catch (error) {
      showToast("CNPJ nao encontrado na consulta. Confira o numero.");
      return;
    } finally {
      button.disabled = false;
      button.textContent = "Buscar dados";
    }
  }

  if (!customer && doc.length === 11) {
    showToast(
      "CPF nao possui consulta publica da Receita. Preencha ou importe os dados.",
    );
    return;
  }

  fillCustomerRegisterForm(customer);
  saveState();
  renderCustomers();
  renderCustomerOptions(customer.document);
  showToast("Dados do cliente preenchidos no cadastro.");
}

async function handleCustomerForm(event) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const documentValue = cleanDocument(data.get("document"));
  const name = String(data.get("name")).trim();
  const fantasy = String(data.get("fantasy") || "").trim();
  const street = String(data.get("street") || "").trim();
  const number = String(data.get("number") || "").trim();
  const neighborhood = String(data.get("neighborhood") || "").trim();
  const city = String(data.get("city") || "").trim();
  const uf = String(data.get("uf") || "")
    .trim()
    .toUpperCase();
  const address = customerFullAddress({
    street,
    number,
    neighborhood,
    city,
    uf,
  });
  const phone = String(data.get("phone")).trim();
  const typedCustomerSalesperson = plainCustomerText(
    data.get("customerSalesperson") || "",
  );
  const customerSalesperson =
    normalizeSalespersonName(typedCustomerSalesperson) ||
    typedCustomerSalesperson;
  const typedCustomerPayment = plainCustomerText(
    data.get("customerPayment") || "",
  );
  const customerPayment =
    canonicalPaymentMethod(typedCustomerPayment) || typedCustomerPayment;
  const customerPaymentTerm = plainCustomerText(
    data.get("customerPaymentTerm") || "",
  );
  if (![11, 14].includes(documentValue.length)) {
    showToast("Informe CPF ou CNPJ valido.");
    return;
  }

  if (customerPaymentTerm && !customerPayment) {
    showToast("Selecione a forma de pagamento do cliente.");
    return;
  }

  if (editingCustomerDocument) {
    const customer = findCustomer(editingCustomerDocument);
    if (!customer) {
      resetCustomerForm();
      showToast("Cliente nao encontrado para edicao.");
      return;
    }

    const duplicate = state.customers.find((item) => {
      return (
        item.document !== editingCustomerDocument &&
        item.document === documentValue
      );
    });

    if (duplicate) {
      showToast("Ja existe outro cliente com esse CPF/CNPJ.");
      return;
    }

    const oldDocument = customer.document;
    const oldName = customer.name;
    const savedCustomerSalesperson = customer.salesperson || "";
    const savedCustomerPayment = customer.payment || "";
    const savedCustomerPaymentTerm = customer.paymentTerm || "";
    customer.document = documentValue;
    customer.name = name;
    customer.fantasy = plainCustomerText(fantasy);
    customer.address = address;
    customer.street = plainCustomerText(street);
    customer.number = plainCustomerText(number);
    customer.neighborhood = plainCustomerText(neighborhood);
    customer.city = plainCustomerText(city);
    customer.uf = plainCustomerText(uf);
    customer.phone = phone;
    customer.salesperson = customerSalesperson || savedCustomerSalesperson;
    customer.payment = customerPayment || savedCustomerPayment;
    customer.paymentTerm = customerPaymentTerm || savedCustomerPaymentTerm;
    customer.lastPrices = customer.lastPrices || {};
    customer.updatedAt = new Date().toISOString();

    state.orders.forEach((order) => {
      if (order.customerDoc === oldDocument) {
        order.customerDoc = customer.document;
        order.customer = customer.name;
        order.address = customer.address;
        order.phone = customer.phone;
      }
    });

    state.receivables.forEach((receivable) => {
      const order = state.orders.find((item) => item.id === receivable.origin);
      if (
        order?.customerDoc === customer.document ||
        receivable.customer === oldName
      ) {
        receivable.customer = customer.name;
      }
    });

    resetCustomerForm();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Cadastro do cliente mantido neste computador, mas ainda não foi confirmado pelo Firebase. Não feche esta página.",
      );
      return;
    }
    showToast("Cliente atualizado.");
    return;
  }

  upsertCustomer({
    document: documentValue,
    name,
    fantasy,
    address,
    street,
    number,
    neighborhood,
    city,
    uf,
    phone,
    salesperson: customerSalesperson,
    payment: customerPayment,
    paymentTerm: customerPaymentTerm,
  });
  resetCustomerForm();
  saveState();
  const cloudSaved = await saveStateToCloudNow();
  renderAll();
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      "Cadastro do cliente mantido neste computador, mas ainda não foi confirmado pelo Firebase. Não feche esta página.",
    );
    return;
  }
  showToast("Cliente salvo.");
}

function deleteCustomer(documentValue) {
  const customer = findCustomer(documentValue);
  if (!customer) return;
  const hasOrders = state.orders.some(
    (order) => order.customerDoc === customer.document,
  );
  const message = hasOrders
    ? `Excluir ${customer.name}? Os pedidos antigos continuam registrados no historico.`
    : `Excluir ${customer.name}?`;
  if (!window.confirm(message)) return;
  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys)
    ? state.deletedCustomerKeys
    : [];
  const customerKey =
    cleanDocument(customer.document) || normalizeSearch(customer.name);
  if (customerKey && !state.deletedCustomerKeys.includes(customerKey))
    state.deletedCustomerKeys.push(customerKey);
  state.customers = state.customers.filter(
    (item) => item.document !== customer.document,
  );
  if (editingCustomerDocument === customer.document) resetCustomerForm();
  saveState();
  renderAll();
  showToast("Cliente excluído.");
}

function normalizeCustomerFormInput(event) {
  const input = event.target.closest(
    '[name="name"], [name="fantasy"], [name="street"], [name="neighborhood"], [name="city"], [name="uf"]',
  );
  if (!input) return;
  const cursor = input.selectionStart;
  const normalized = String(input.value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  if (input.value === normalized) return;
  input.value = normalized;
  const nextCursor = Math.min(cursor || normalized.length, normalized.length);
  input.setSelectionRange(nextCursor, nextCursor);
}

function clearCustomers() {
  if (!state.customers.length) {
    showToast("Nao ha clientes cadastrados para apagar.");
    return false;
  }

  const hasOrders = state.orders.some((order) => order.customerDoc);
  const message = hasOrders
    ? "Apagar todos os clientes cadastrados? Os pedidos antigos continuam no historico."
    : "Apagar todos os clientes cadastrados?";
  if (!window.confirm(message)) return false;

  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys)
    ? state.deletedCustomerKeys
    : [];
  state.customers.forEach((customer) => {
    const customerKey =
      cleanDocument(customer.document) || normalizeSearch(customer.name);
    if (customerKey && !state.deletedCustomerKeys.includes(customerKey))
      state.deletedCustomerKeys.push(customerKey);
  });
  state.customers = [];
  activeCustomerSearch = "";
  qs("#customers-search").value = "";
  qs("#customers-city-filter").value = "";
  qs("#customers-seller-filter").value = "";
  resetCustomerForm();
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Clientes apagados.");
  return true;
}

function splitImportLine(line, separator) {
  const values = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === separator && !quoted) {
      values.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  values.push(current.trim());
  return values;
}

function normalizeImportKey(value) {
  const key = normalizeSearch(value);
  if (key.includes("cpf") || key.includes("cnpj") || key.includes("document"))
    return "document";
  if (key.includes("nome") || key.includes("razao") || key.includes("cliente"))
    return "name";
  if (key.includes("endereco") || key.includes("address")) return "address";
  if (
    key.includes("telefone") ||
    key.includes("whatsapp") ||
    key.includes("phone")
  )
    return "phone";
  return "";
}

function parseCustomersImport(text, fileName = "") {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (fileName.toLowerCase().endsWith(".json") || trimmed.startsWith("[")) {
    const data = JSON.parse(trimmed);
    return Array.isArray(data) ? data : [];
  }

  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  const firstLine = lines[0] || "";
  const separator =
    (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length
      ? ";"
      : ",";
  const firstValues = splitImportLine(firstLine, separator);
  const keys = firstValues.map(normalizeImportKey);
  const hasHeader = keys.some(Boolean);
  const headers = hasHeader ? keys : ["document", "name", "address", "phone"];
  const rows = hasHeader ? lines.slice(1) : lines;

  return rows.map((line) => {
    const values = splitImportLine(line, separator);
    return headers.reduce((customer, key, index) => {
      if (key) customer[key] = values[index] || "";
      return customer;
    }, {});
  });
}

async function importCustomersFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const customers = parseCustomersImport(await file.text(), file.name);
    const replaceCustomers = customerImportMode === "replace";
    if (replaceCustomers && state.customers.length) {
      const confirmed = window.confirm(
        "Substituir todos os clientes cadastrados pelos clientes deste CSV?",
      );
      if (!confirmed) return;
      state.customers = [];
      activeCustomerSearch = "";
      qs("#customers-search").value = "";
      resetCustomerForm();
    }
    let imported = 0;
    customers.forEach((customer) => {
      const documentValue = cleanDocument(
        customer.document || customer.cpf || customer.cnpj || "",
      );
      const name = String(
        customer.name || customer.nome || customer.razaoSocial || "",
      ).trim();
      if (![11, 14].includes(documentValue.length) || !name) return;
      upsertCustomer({
        document: documentValue,
        name,
        address: customer.address || customer.endereco || "",
        phone: customer.phone || customer.telefone || customer.whatsapp || "",
      });
      imported += 1;
    });
    saveState();
    saveStateToCloudNow();
    renderAll();
    showToast(
      replaceCustomers
        ? `${imported} clientes cadastrados no novo CSV.`
        : `${imported} clientes importados.`,
    );
  } catch (error) {
    showToast("Nao foi possivel importar o arquivo de clientes.");
  } finally {
    customerImportMode = "merge";
    event.target.value = "";
  }
}

export function normalizeCustomerRecord(customer, onChange) {
  if (!customer) return customer;
  [
    "name",
    "fantasy",
    "address",
    "street",
    "number",
    "complement",
    "neighborhood",
    "city",
    "uf",
    "zip",
    "paymentTerm",
  ].forEach((field) => {
    const oldValue = customer[field] || "";
    const newValue = plainCustomerText(oldValue);
    if (oldValue && oldValue !== newValue) onChange?.();
    customer[field] = newValue;
  });
  return customer;
}

export function findCustomer(documentValue) {
  const doc = cleanDocument(documentValue);
  return state.customers.find((customer) => customer.document === doc);
}

export function findCustomerByTerm(termValue) {
  const term = normalizeSearch(termValue);
  const doc = cleanDocument(termValue);
  if (!term && !doc) return null;

  const saved = state.customers
    .filter(
      (customer) =>
        customer.document === doc || customerMatchesSearch(customer, term),
    )
    .sort(
      (a, b) =>
        customerSearchScore(b, termValue) - customerSearchScore(a, termValue) ||
        String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"),
    )[0];
  if (saved) return saved;

  const receitaEntry = Object.entries(receitaMock).find(
    ([document, customer]) => {
      return (
        document === doc ||
        customerMatchesSearch({ document, ...customer }, term)
      );
    },
  );
  if (!receitaEntry) return null;

  const [document, customer] = receitaEntry;
  return upsertCustomer({ document, ...customer });
}

export async function fetchCnpjData(cnpj) {
  const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
  if (!response.ok) {
    throw new Error("CNPJ nao encontrado.");
  }

  const data = await response.json();
  const address = [
    data.descricao_tipo_de_logradouro,
    data.logradouro,
    data.numero,
    data.complemento,
    data.bairro,
    data.municipio,
    data.uf,
    data.cep ? `CEP ${data.cep}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  return {
    document: cnpj,
    name: data.razao_social || data.nome_fantasia || "",
    address,
    phone: data.ddd_telefone_1 || data.ddd_telefone_2 || "",
    city: data.municipio || "",
    uf: data.uf || "",
  };
}

export function upsertCustomer(data) {
  const documentValue = cleanDocument(data.document);
  state.deletedCustomerKeys = (state.deletedCustomerKeys || []).filter(
    (key) => key !== documentValue,
  );
  let customer = state.customers.find(
    (item) => item.document === documentValue,
  );
  if (!customer) {
    customer = {
      document: documentValue,
      name: "",
      address: "",
      phone: "",
      lastPrices: {},
    };
    state.customers.push(customer);
  }
  customer.name = plainCustomerText(data.name || customer.name);
  customer.fantasy = plainCustomerText(data.fantasy || customer.fantasy || "");
  customer.address = plainCustomerText(data.address || customer.address);
  customer.phone = data.phone || customer.phone;
  customer.street = plainCustomerText(data.street || customer.street || "");
  customer.number = plainCustomerText(data.number || customer.number || "");
  customer.complement = plainCustomerText(
    data.complement || customer.complement || "",
  );
  customer.neighborhood = plainCustomerText(
    data.neighborhood || customer.neighborhood || "",
  );
  customer.zip = plainCustomerText(data.zip || customer.zip || "");
  customer.city = plainCustomerText(data.city || customer.city || "");
  customer.uf = plainCustomerText(data.uf || customer.uf || "");
  const incomingSalesperson = plainCustomerText(data.salesperson || "");
  customer.salesperson =
    normalizeSalespersonName(incomingSalesperson) ||
    incomingSalesperson ||
    customer.salesperson ||
    "";
  const incomingPayment = plainCustomerText(data.payment || "");
  customer.payment =
    canonicalPaymentMethod(incomingPayment) ||
    incomingPayment ||
    customer.payment ||
    "";
  customer.paymentTerm = plainCustomerText(
    data.paymentTerm || customer.paymentTerm || "",
  );
  customer.lastPrices = data.lastPrices || customer.lastPrices || {};
  customer.updatedAt = new Date().toISOString();
  return normalizeCustomerRecord(customer);
}

function showClientTab(tabName) {
  qsa("[data-client-tab-button]").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.clientTabButton === tabName,
    );
  });
  qsa("[data-client-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.clientTabPanel !== tabName;
  });
}

export function bindCustomerEvents() {
  qs("#customer-form").addEventListener("submit", handleCustomerForm);
  qs("#customer-form").addEventListener("input", normalizeCustomerFormInput);
  qs("#lookup-customer-register-btn").addEventListener(
    "click",
    lookupCustomerRegister,
  );
  qs("#customer-register-document").addEventListener("blur", () => {
    const doc = cleanDocument(qs("#customer-register-document").value);
    if ([11, 14].includes(doc.length)) lookupCustomerRegister();
  });
  qs("#customer-register-document").addEventListener(
    "input",
    debounce(() => {
      const doc = cleanDocument(qs("#customer-register-document").value);
      if ([11, 14].includes(doc.length)) lookupCustomerRegister();
    }),
  );
  qs("#search-customers-btn").addEventListener("click", () => {
    activeCustomerSearch = qs("#customers-search").value.trim();
    renderCustomers();
  });
  const renderCustomersDebounced = debounce(() => {
    activeCustomerSearch = qs("#customers-search").value.trim();
    renderCustomers();
  }, 700);
  ["#customers-search", "#customers-city-filter"].forEach((selector) => {
    qs(selector).addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      activeCustomerSearch = qs("#customers-search").value.trim();
      renderCustomers();
    });
    qs(selector).addEventListener("input", renderCustomersDebounced);
  });
  qs("#customers-seller-filter").addEventListener("change", renderCustomers);
  qs("#clear-customers-search").addEventListener("click", () => {
    qs("#customers-search").value = "";
    qs("#customers-city-filter").value = "";
    qs("#customers-seller-filter").value = "";
    activeCustomerSearch = "";
    renderCustomers();
  });
  qs("#customers-import-file").addEventListener("change", importCustomersFile);
  qs("#clear-customers-btn").addEventListener("click", clearCustomers);
  qs("#cancel-edit-customer").addEventListener("click", () => {
    resetCustomerForm();
    showToast("Edicao de cliente cancelada.");
  });
  qs("#customers-table").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-customer]");
    if (editButton) {
      startEditCustomer(editButton.dataset.editCustomer);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-customer]");
    if (deleteButton) deleteCustomer(deleteButton.dataset.deleteCustomer);
  });
  qsa("[data-client-tab-button]").forEach((button) => {
    button.addEventListener("click", () =>
      showClientTab(button.dataset.clientTabButton),
    );
  });
}
