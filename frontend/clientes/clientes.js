import { upsertCustomer, fetchCnpjData } from "./cadastro.js";
import { lookupCnpjData } from "../shared/module-data.js";
import { customerCityText, findCustomer, customerMatchesSearch } from "./consulta.js";
import { renderCustomerSalespersonOptions } from "../configuracoes/configuracoes.js";
import {
  canonicalPaymentMethod,
  normalizeSalespersonName,
  resolveCustomerSalesperson,
} from "../configuracoes/regras.js";
import { debounce, qs, qsa, showToast } from "../shared/dom.js";
import {
  customerPage,
  refreshView,
  cloudReady,
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDocument,
  normalizeSearch,
  plainCustomerText,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { renderCustomerPaymentOptions, renderCustomerPaymentTermOptions } from "../shared/payments.js";
import { state } from "../shared/store.js";

let editingCustomerDocument = "";

let activeCustomerSearch = "";

let customerImportMode = "merge";

let savingCustomer = false;
let importingCustomers = false;
let registerLookupToken = 0;
let registerLookupController = null;
let registerLookupDocInFlight = "";

function cancelRegisterLookup() {
  registerLookupToken += 1;
  registerLookupController?.abort();
  registerLookupController = null;
  registerLookupDocInFlight = "";
  const button = qs("#lookup-customer-register-btn");
  if (button) {
    button.disabled = false;
    button.textContent = "Buscar dados";
  }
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
    (part) => normalizeSearch(part) !== city && !normalizeSearch(part).includes(`${city} `),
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
  return [parts.street, parts.number, parts.complement, parts.neighborhood, cityUf]
    .map((value) => plainCustomerText(value || ""))
    .filter(Boolean)
    .join(", ");
}

async function customerList(offset = 0) {
  if (!cloudReady) return renderCustomers();
  const city = qs("#customers-city-filter").value.trim();
  const seller = qs("#customers-seller-filter").value;
  const search = qs("#customers-search").value.trim();
  activeCustomerSearch = search;
  // Filtros derivados de regras de vendedor precisam do catálogo de clientes.
  await refreshView("clientes", {
    offset,
    search,
    allCustomers: Boolean(seller || city || search),
  });
}
async function loadCustomerDependencies() {
  return !cloudReady || (await refreshView("clientes", { complete: true }));
}
export function renderCustomers() {
  const pages = qs("#clientes-paginacao");
  if (pages) {
    pages.hidden = !customerPage;
    if (customerPage) {
      qs("#clientes-anterior").disabled = customerPage.offset === 0;
      qs("#clientes-proxima").disabled = !customerPage.more;
      qs("#clientes-pagina").textContent = "Página " + (customerPage.offset / 50 + 1);
    }
  }
  const search = activeCustomerSearch || qs("#customers-search")?.value.trim() || "";
  const cityFilter = normalizeSearch(qs("#customers-city-filter")?.value || "");
  const sellerFilter = qs("#customers-seller-filter")?.value || "";
  const hasFilter = Boolean(search || cityFilter || sellerFilter);
  const customers = hasFilter
    ? state.customers.filter((customer) => {
        const cityMatches =
          !cityFilter || normalizeSearch(customerCityText(customer)).includes(cityFilter);
        const sellerMatches = !sellerFilter || resolveCustomerSalesperson(customer) === sellerFilter;
        return customerMatchesSearch(customer, search) && cityMatches && sellerMatches;
      })
    : state.customers;
  const visibleCustomers = hasFilter ? customers : customers.slice(0, 120);
  qs("#customers-count").textContent = hasFilter
    ? `${customers.length} encontrados`
    : `${customers.length} clientes`;
  if (customerPage) qs("#customers-count").textContent = customers.length + " nesta página";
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
      <td>${escapeHtml(customer.name)}</td>
      <td>${escapeHtml(shortCityName(customerCityText(customer)) || "-")}</td>
      <td>${escapeHtml(customerAddressWithoutCity(customer))}</td>
      <td>${escapeHtml(resolveCustomerSalesperson(customer) || "-")}</td>
      <td class="right">
        <div class="order-actions">
          <button class="print-btn" type="button" data-edit-customer="${escapeAttr(customer.document)}">Editar</button>
          <button class="danger-btn" type="button" data-delete-customer="${escapeAttr(customer.document)}">Excluir</button>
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

function resetCustomerForm() {
  cancelRegisterLookup();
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
  cancelRegisterLookup();
  const customer = findCustomer(documentValue);
  if (!customer) return;
  const form = qs("#customer-form");

  editingCustomerDocument = customer.document;
  form.elements.document.value = formatDocument(customer.document);
  form.elements.name.value = customer.name;
  if (form.elements.fantasy) form.elements.fantasy.value = customer.fantasy || "";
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
  if (!qs("#clientes").classList.contains("active")) qs('[data-view="clientes"]').click();
  qs("#customer-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

function fillCustomerRegisterForm(customer) {
  cancelRegisterLookup();
  const form = qs("#customer-form");
  form.elements.document.value = formatDocument(customer.document);
  form.elements.name.value = customer.name || "";
  if (form.elements.fantasy) form.elements.fantasy.value = customer.fantasy || "";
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
  const button = qs("#lookup-customer-register-btn");
  if (![11, 14].includes(doc.length)) {
    cancelRegisterLookup();
    showToast("Digite CPF ou CNPJ completo, somente numeros.");
    return;
  }

  let customer = findCustomer(doc);
  // O cliente pode estar em outra página. Consulte o cadastro antes de recorrer à Receita.
  if (!customer && cloudReady && customerPage) {
    const token = ++registerLookupToken;
    if (!(await refreshView("clientes", { search: doc })) || token !== registerLookupToken) return;
    customer = findCustomer(doc);
  }

  if (!customer && doc.length === 14) {
    if (registerLookupDocInFlight === doc) return;
    const requestToken = ++registerLookupToken;
    registerLookupController?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    registerLookupController = controller;
    registerLookupDocInFlight = doc;

    if (button) {
      button.disabled = true;
      button.textContent = "Buscando";
    }
    try {
      const cnpjData = cloudReady
        ? await lookupCnpjData(doc, { signal: controller?.signal })
        : await fetchCnpjData(doc, { signal: controller?.signal });
      if (requestToken !== registerLookupToken) return;
      customer = cnpjData;
    } catch (error) {
      if (error?.name === "AbortError" || requestToken !== registerLookupToken) return;
      showToast("CNPJ nao encontrado na consulta. Confira o numero.");
      return;
    } finally {
      if (requestToken === registerLookupToken) {
        registerLookupController = null;
        registerLookupDocInFlight = "";
        if (button) {
          button.disabled = false;
          button.textContent = "Buscar dados";
        }
      }
    }
  } else {
    cancelRegisterLookup();
  }

  if (!customer && doc.length === 11) {
    showToast("CPF nao possui consulta publica da Receita. Preencha ou importe os dados.");
    return;
  }

  fillCustomerRegisterForm(customer);
  showToast("Dados do cliente preenchidos no cadastro.");
}

async function confirmCustomerChanges() {
  saveState();
  const saved = await saveStateToCloudNow();
  renderAll();
  if (!saved) {
    showCloudError(
      "A alteração dos clientes ainda não foi confirmada pelo servidor. Não feche esta página.",
    );
  }
  return saved;
}

async function handleCustomerForm(event) {
  event.preventDefault();
  if (savingCustomer) return;
  const form = event.currentTarget;
  const submitButton = qs("#customer-submit-btn");
  savingCustomer = true;
  if (submitButton) submitButton.disabled = true;
  try {
    const data = new FormData(form);
    const documentValue = cleanDocument(data.get("document"));
    const name = String(data.get("name") || "").trim();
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
    const typedCustomerSalesperson = plainCustomerText(data.get("customerSalesperson") || "");
    const customerSalesperson =
      normalizeSalespersonName(typedCustomerSalesperson) || typedCustomerSalesperson;
    const typedCustomerPayment = plainCustomerText(data.get("customerPayment") || "");
    const customerPayment = canonicalPaymentMethod(typedCustomerPayment) || typedCustomerPayment;
    const customerPaymentTerm = plainCustomerText(data.get("customerPaymentTerm") || "");
    if (![11, 14].includes(documentValue.length)) {
      showToast("Informe CPF ou CNPJ valido.");
      return;
    }
    if (!name) {
      showToast("Informe o nome do cliente.");
      return;
    }

    if (customerPaymentTerm && !customerPayment) {
      showToast("Selecione a forma de pagamento do cliente.");
      return;
    }

    // A troca do documento exige conferir duplicidade e vínculos.
    // No mesmo CPF/CNPJ o banco replica o contato sem enviar o histórico.
    if (editingCustomerDocument) {
      const changedDocument = editingCustomerDocument !== documentValue;
      if (changedDocument && !(await loadCustomerDependencies())) return;
      const customer = findCustomer(editingCustomerDocument);
      if (!customer) {
        resetCustomerForm();
        showToast("Cliente nao encontrado para edicao.");
        return;
      }

      const duplicate = state.customers.find((item) => {
        return item.document !== editingCustomerDocument && item.document === documentValue;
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
      if (changedDocument) {
        state.deletedCustomerKeys = (state.deletedCustomerKeys || []).filter(
          (key) => key !== documentValue,
        );
        editingCustomerDocument = documentValue;
      }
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

      if (changedDocument || !cloudReady) {
        const linkedOrders = new Set();
        state.orders.forEach((order) => {
          if (order.customerDoc === oldDocument) {
            linkedOrders.add(order.id);
            order.customerDoc = customer.document;
            order.customer = customer.name;
            order.address = customer.address;
            order.phone = customer.phone;
          }
        });

        state.receivables.forEach((receivable) => {
          if (
            linkedOrders.has(receivable.origin) ||
            (!receivable.origin && receivable.customer === oldName)
          ) {
            receivable.customer = customer.name;
          }
        });
      }
      if (!(await confirmCustomerChanges())) return;
      resetCustomerForm();
      showToast("Cliente atualizado.");
      return;
    }

    if (cloudReady && !(await refreshView("clientes", { search: documentValue }))) return;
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
    if (!(await confirmCustomerChanges())) return;
    resetCustomerForm();
    if (cloudReady) await customerList();
    showToast("Cliente salvo.");
  } finally {
    savingCustomer = false;
    if (submitButton) submitButton.disabled = false;
  }
}

async function deleteCustomer(documentValue) {
  const customer = findCustomer(documentValue);
  if (!customer) return;
  const hasOrders = state.orders.some((order) => order.customerDoc === customer.document);
  const message = hasOrders
    ? `Excluir ${customer.name}? Os pedidos antigos continuam registrados no historico.`
    : `Excluir ${customer.name}?`;
  if (!window.confirm(message)) return;
  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys) ? state.deletedCustomerKeys : [];
  const customerKey = cleanDocument(customer.document) || normalizeSearch(customer.name);
  if (customerKey && !state.deletedCustomerKeys.includes(customerKey))
    state.deletedCustomerKeys.push(customerKey);
  state.customers = state.customers.filter((item) => item.document !== customer.document);
  if (editingCustomerDocument === customer.document) resetCustomerForm();
  if (!(await confirmCustomerChanges())) return;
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

async function clearCustomers() {
  if (!state.customers.length) {
    showToast("Nao ha clientes cadastrados para apagar.");
    return false;
  }

  const hasOrders = state.orders.some((order) => order.customerDoc);
  const message = hasOrders
    ? "Apagar todos os clientes cadastrados? Os pedidos antigos continuam no historico."
    : "Apagar todos os clientes cadastrados?";
  if (!window.confirm(message)) return false;

  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys) ? state.deletedCustomerKeys : [];
  state.customers.forEach((customer) => {
    const customerKey = cleanDocument(customer.document) || normalizeSearch(customer.name);
    if (customerKey && !state.deletedCustomerKeys.includes(customerKey))
      state.deletedCustomerKeys.push(customerKey);
  });
  state.customers = [];
  activeCustomerSearch = "";
  qs("#customers-search").value = "";
  qs("#customers-city-filter").value = "";
  qs("#customers-seller-filter").value = "";
  resetCustomerForm();
  if (!(await confirmCustomerChanges())) return false;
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
  if (key.includes("cpf") || key.includes("cnpj") || key.includes("document")) return "document";
  if (key.includes("nome") || key.includes("razao") || key.includes("cliente")) return "name";
  if (key.includes("endereco") || key.includes("address")) return "address";
  if (key.includes("telefone") || key.includes("whatsapp") || key.includes("phone")) return "phone";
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
    (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ";" : ",";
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
  const input = event.target;
  const file = input.files[0];
  if (!file || importingCustomers) return;
  importingCustomers = true;
  input.disabled = true;
  try {
    const customers = parseCustomersImport(await file.text(), file.name);
    const records = new Map();
    for (const customer of customers) {
      const document = cleanDocument(customer?.document || customer?.cpf || customer?.cnpj || "");
      const name = String(customer?.name || customer?.nome || customer?.razaoSocial || "").trim();
      if (![11, 14].includes(document.length) || !name || records.has(document)) {
        showToast("Importação cancelada. Confira nomes e documentos inválidos ou repetidos.");
        return;
      }
      records.set(document, {
        document,
        name,
        address: customer.address || customer.endereco || "",
        phone: customer.phone || customer.telefone || customer.whatsapp || "",
      });
    }
    if (!records.size) {
      showToast("O arquivo não contém clientes. Nenhum cadastro foi alterado.");
      return;
    }
    if (!(await loadCustomerDependencies())) return;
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
    const imported = records.size;
    for (const record of records.values()) upsertCustomer(record);
    if (!(await confirmCustomerChanges())) return;
    showToast(
      replaceCustomers
        ? `${imported} clientes cadastrados no novo CSV.`
        : `${imported} clientes importados.`,
    );
  } catch (error) {
    showToast("Nao foi possivel importar o arquivo de clientes.");
  } finally {
    importingCustomers = false;
    customerImportMode = "merge";
    input.disabled = false;
    input.value = "";
  }
}

function showClientTab(tabName) {
  qsa("[data-client-tab-button]").forEach((button) => {
    button.classList.toggle("active", button.dataset.clientTabButton === tabName);
  });
  qsa("[data-client-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.clientTabPanel !== tabName;
  });
}

export function bindCustomerEvents() {
  qs("#customer-form").elements.document.addEventListener("input", cancelRegisterLookup);
  qs("#customer-form").addEventListener("submit", handleCustomerForm);
  qs("#customer-form").addEventListener("input", normalizeCustomerFormInput);
  qs("#lookup-customer-register-btn").addEventListener("click", lookupCustomerRegister);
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
  qs("#clientes-anterior")?.addEventListener("click", () =>
    customerList(Math.max(0, customerPage.offset - 50)),
  );
  qs("#clientes-proxima")?.addEventListener("click", () => customerList(customerPage.offset + 50));
  qs("#search-customers-btn").addEventListener("click", () => {
    activeCustomerSearch = qs("#customers-search").value.trim();
    customerList();
  });
  const renderCustomersDebounced = debounce(() => {
    activeCustomerSearch = qs("#customers-search").value.trim();
    customerList();
  }, 700);
  ["#customers-search", "#customers-city-filter"].forEach((selector) => {
    qs(selector).addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      activeCustomerSearch = qs("#customers-search").value.trim();
      customerList();
    });
    qs(selector).addEventListener("input", renderCustomersDebounced);
  });
  qs("#customers-seller-filter").addEventListener("change", () => customerList());
  qs("#clear-customers-search").addEventListener("click", () => {
    qs("#customers-search").value = "";
    qs("#customers-city-filter").value = "";
    qs("#customers-seller-filter").value = "";
    activeCustomerSearch = "";
    customerList();
  });
  qs("#customers-import-file").addEventListener("change", importCustomersFile);
  qs("#clear-customers-btn").addEventListener("click", async () => {
    if (await loadCustomerDependencies()) await clearCustomers();
  });
  qs("#cancel-edit-customer").addEventListener("click", () => {
    resetCustomerForm();
    showToast("Edicao de cliente cancelada.");
  });
  qs("#customers-table").addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-edit-customer]");
    if (editButton) {
      startEditCustomer(editButton.dataset.editCustomer);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-customer]");
    if (deleteButton && (await loadCustomerDependencies()))
      await deleteCustomer(deleteButton.dataset.deleteCustomer);
  });
  qsa("[data-client-tab-button]").forEach((button) => {
    button.addEventListener("click", () => showClientTab(button.dataset.clientTabButton));
  });
}
