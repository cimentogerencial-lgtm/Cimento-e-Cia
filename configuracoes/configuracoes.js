import { customerCityText } from "../clientes/clientes.js";
import {
  getLoggedUser,
  refreshCurrentUserLabel,
  saveUsersConfig,
} from "../login/login.js";
import { deleteOrder } from "../pedidos/pedidos.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  sellerCityKey,
  showCloudError,
} from "../shared/firebase.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  money,
  normalizeSearch,
  plainCustomerText,
  today,
} from "../shared/format.js";
import {
  applyUserPermissions,
  renderAll,
  userPermissions,
} from "../shared/navigation.js";
import { state } from "../shared/state.js";
import {
  defaultPermissions,
  isAdministratorUser,
  permissionModules,
  permissionsForUser,
  users,
} from "../shared/users.js";

export function renderUsersSettings() {
  qs("#users-settings-count").textContent = `${users.length} acessos`;
  qs("#users-settings-table").innerHTML = users
    .map(
      (user) => `
    <tr>
      <td><strong>${escapeHtml(user.email || user.user)}</strong></td>
      <td><input class="settings-input" data-config-name="${user.user}" value="${escapeAttr(user.name)}" /></td>
      <td><input class="settings-input" data-config-role="${user.user}" value="${escapeAttr(user.role || "Usuario")}" /></td>
      <td class="right"><button class="stage-btn" type="button" data-save-user="${user.user}">Salvar</button></td>
    </tr>
  `,
    )
    .join("");
  renderUserPermissions();
}

async function createAccessUser(name, email, password, role) {
  const cleanEmail = String(email || "")
    .trim()
    .toLowerCase();
  const userKey = cleanEmail.split("@")[0];
  if (!cleanEmail.includes("@") || password.length < 6 || !userKey) {
    showToast("Informe e-mail válido e senha com pelo menos 6 caracteres.");
    return false;
  }
  if (
    users.some(
      (item) =>
        item.user === userKey ||
        String(item.email || "").toLowerCase() === cleanEmail,
    )
  ) {
    showToast("Este usuário já está cadastrado.");
    return false;
  }
  if (!window.CIMENTO_FIREBASE?.enabled || !window.firebase) {
    showToast("Firebase não está disponível para cadastrar o usuário.");
    return false;
  }
  let secondaryApp = null;
  try {
    secondaryApp = window.firebase.initializeApp(
      window.CIMENTO_FIREBASE.config,
      `cadastro-${Date.now()}`,
    );
    const secondaryAuth = secondaryApp.auth();
    await secondaryAuth.createUserWithEmailAndPassword(cleanEmail, password);
    await secondaryAuth.signOut();
    users.push({
      user: userKey,
      email: cleanEmail,
      name: String(name || "").trim() || userKey,
      role: String(role || "").trim() || "Usuario",
      permissions: defaultPermissions(),
      updatedAt: new Date().toISOString(),
    });
    const cloudSaved = await saveUsersConfig();
    renderUsersSettings();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Usuário criado no login, mas as permissões ainda não foram confirmadas pelo Firebase.",
      );
      return true;
    }
    showToast("Usuário cadastrado com sucesso.");
    return true;
  } catch (error) {
    if (error?.code === "auth/email-already-in-use") {
      users.push({
        user: userKey,
        email: cleanEmail,
        name: String(name || "").trim() || userKey,
        role: String(role || "").trim() || "Usuario",
        permissions: defaultPermissions(),
        updatedAt: new Date().toISOString(),
      });
      const cloudSaved = await saveUsersConfig();
      renderUsersSettings();
      if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
        showCloudError(
          "O login já existe, mas o vínculo das permissões ainda não foi confirmado pelo Firebase.",
        );
        return true;
      }
      showToast(
        "Login existente vinculado aos acessos. Defina e salve as permissões.",
      );
      return true;
    }
    const messages = {
      "auth/invalid-email": "O e-mail informado é inválido.",
      "auth/weak-password": "A senha deve possuir pelo menos 6 caracteres.",
      "auth/operation-not-allowed":
        "O cadastro por e-mail e senha não está habilitado no Firebase.",
    };
    showToast(
      messages[error?.code] ||
        `Não foi possível cadastrar: ${error?.message || "erro desconhecido"}`,
    );
    return false;
  } finally {
    if (secondaryApp) await secondaryApp.delete().catch(() => {});
  }
}

function renderUserPermissions() {
  const table = qs("#user-permissions-table");
  if (!table) return;
  table.innerHTML = users
    .map((user) => {
      const permissions = userPermissions(user);
      return `
      <tr>
        <td><strong>${user.name}</strong></td>
        ${permissionModules
          .map(
            (module) => `
          <td class="center">
            <input class="permission-check" type="checkbox" data-permission-user="${user.user}" data-permission-view="${module.id}" ${permissions[module.id] !== false ? "checked" : ""} />
          </td>
        `,
          )
          .join("")}
        <td class="right"><button class="stage-btn" type="button" data-save-permissions="${user.user}">Salvar</button></td>
      </tr>
    `;
    })
    .join("");
}

export function renderSalespeopleSettings() {
  const options = salespersonOptions();
  qsa('[name="salesperson"]').forEach((select) => {
    const isSaleSelect = select.id === "salesperson";
    const current =
      select.value ||
      select.dataset.current ||
      (isSaleSelect ? "" : state.salespeople[0] || "");
    select.innerHTML = `${isSaleSelect ? '<option value="">Selecione o vendedor</option>' : ""}${options}`;
    select.value = state.salespeople.includes(current)
      ? current
      : state.salespeople[0] || "";
    if (isSaleSelect && !state.salespeople.includes(current)) select.value = "";
  });
  const count = qs("#salespeople-count");
  if (count) count.textContent = `${state.salespeople.length} vendedores`;
  const customerSellerFilter = qs("#customers-seller-filter");
  if (customerSellerFilter) {
    const current = customerSellerFilter.value || "";
    customerSellerFilter.innerHTML = [
      `<option value="">Todos os vendedores</option>`,
      ...state.salespeople.map(
        (seller) =>
          `<option value="${escapeAttr(seller)}" ${seller === current ? "selected" : ""}>${seller}</option>`,
      ),
    ].join("");
    customerSellerFilter.value = state.salespeople.includes(current)
      ? current
      : "";
  }
  const table = qs("#salespeople-table");
  if (!table) return;
  table.innerHTML = state.salespeople
    .map(
      (seller) => `
    <tr>
      <td><input class="settings-input" data-salesperson="${escapeAttr(seller)}" value="${escapeAttr(seller)}" /></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-salesperson="${escapeAttr(seller)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-salesperson="${escapeAttr(seller)}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
  renderCustomerSalespersonOptions();
  renderSellerCitiesSettings();
}

export function renderDriversSettings() {
  const count = qs("#drivers-count");
  if (count) count.textContent = `${state.drivers.length} motoristas`;
  const table = qs("#drivers-table");
  if (!table) return;
  table.innerHTML = state.drivers.length
    ? state.drivers
        .map(
          (driver) => `
    <tr>
      <td><input class="settings-input" data-driver="${escapeAttr(driver)}" value="${escapeAttr(driver)}" /></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-driver="${escapeAttr(driver)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-driver="${escapeAttr(driver)}">Excluir</button>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="2" class="empty-row">Nenhum motorista cadastrado.</td>
    </tr>
  `;
}

export function salespersonOptions(selected = "") {
  return state.salespeople
    .map(
      (seller) =>
        `<option value="${escapeAttr(seller)}" ${seller === selected ? "selected" : ""}>${seller}</option>`,
    )
    .join("");
}

export function renderCustomerSalespersonOptions(selected = "") {
  const select = qs("#customer-salesperson");
  if (!select) return;
  const savedValue = plainCustomerText(selected || "");
  const current = normalizeSalespersonName(savedValue) || savedValue;
  const sellers = [...state.salespeople];
  if (
    current &&
    !sellers.some(
      (seller) => normalizeSearch(seller) === normalizeSearch(current),
    )
  ) {
    sellers.push(current);
  }
  select.innerHTML =
    '<option value="">Sem vendedor definido</option>' +
    sellers
      .map(
        (seller) =>
          `<option value="${escapeAttr(seller)}">${escapeHtml(seller)}</option>`,
      )
      .join("");
  select.value =
    sellers.find(
      (seller) => normalizeSearch(seller) === normalizeSearch(current),
    ) || "";
}

export function normalizeSalespersonName(name) {
  const typedName = plainCustomerText(name || "");
  if (!typedName) return "";
  return (
    state.salespeople.find(
      (seller) => normalizeSearch(seller) === normalizeSearch(typedName),
    ) || ""
  );
}

export function canonicalPaymentMethod(value) {
  const payment = String(value || "").trim();
  if (!payment) return "";
  return (
    state.paymentMethods.find(
      (method) => normalizeSearch(method) === normalizeSearch(payment),
    ) || ""
  );
}

export function linkedCustomerSalesperson(customer) {
  if (!customer) return state.salespeople[0] || "";

  // 1) Primeiro respeita o vendedor salvo no cadastro do cliente.
  const customerSalesperson = normalizeSalespersonName(customer.salesperson);
  if (customerSalesperson) return customerSalesperson;

  // 2) Se o cliente não tiver vendedor cadastrado, aplica a regra por cidade/UF.
  const city = normalizeSearch(customerCityText(customer));
  const uf = normalizeSearch(customer.uf || customer.state || "");
  const address = normalizeSearch(customer.address || "");
  const rule = state.sellerCities.find((item) => {
    const cityMatches = city
      ? normalizeSearch(item.city) === city
      : address.includes(normalizeSearch(item.city));
    const ufMatches =
      !item.uf ||
      !uf ||
      normalizeSearch(item.uf) === uf ||
      address.includes(normalizeSearch(item.uf));
    return cityMatches && ufMatches;
  });
  return normalizeSalespersonName(rule?.salesperson) || "";
}

export function resolveCustomerSalesperson(customer) {
  return linkedCustomerSalesperson(customer);
}

export function renderSellerCitiesSettings() {
  const sellerSelect = qs("#seller-city-salesperson");
  if (sellerSelect)
    sellerSelect.innerHTML = salespersonOptions(
      sellerSelect.value || state.salespeople[0] || "",
    );
  const filterSelect = qs("#seller-city-filter");
  const currentFilter = filterSelect?.value || "";
  if (filterSelect) {
    filterSelect.innerHTML = [
      `<option value="">Todos os vendedores</option>`,
      ...state.salespeople.map(
        (seller) =>
          `<option value="${escapeAttr(seller)}" ${seller === currentFilter ? "selected" : ""}>${seller}</option>`,
      ),
    ].join("");
    filterSelect.value = state.salespeople.includes(currentFilter)
      ? currentFilter
      : "";
  }
  const filteredCities = state.sellerCities.filter(
    (rule) => !filterSelect?.value || rule.salesperson === filterSelect.value,
  );
  const count = qs("#seller-cities-count");
  if (count) count.textContent = `${filteredCities.length} cidades`;
  const table = qs("#seller-cities-table");
  if (!table) return;
  table.innerHTML = filteredCities.length
    ? filteredCities
        .map(
          (rule) => `
    <tr>
      <td><input class="settings-input" data-seller-city-name="${rule.id}" value="${escapeAttr(rule.city)}" /></td>
      <td><input class="settings-input" data-seller-city-uf="${rule.id}" value="${escapeAttr(rule.uf || "")}" maxlength="2" /></td>
      <td><select data-seller-city-salesperson="${rule.id}">${salespersonOptions(rule.salesperson)}</select></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-seller-city="${rule.id}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-seller-city="${rule.id}">Excluir</button>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="4" class="empty-row">Nenhuma cidade cadastrada.</td>
    </tr>
  `;
}

export function driverOptions() {
  return cleanDriverOptions([
    ...state.drivers,
    ...state.stockEntries.map((entry) => entry.loadedBy),
    ...state.notes.map((note) => note.loadedBy),
    ...state.orders.map((order) => order.driver),
  ]);
}

export function renderDriverOptions() {
  const options = driverOptions();
  const saleDriverSelect = qs("#sale-driver");
  if (saleDriverSelect) {
    const current = saleDriverSelect.value || "";
    const saleOptions =
      current && !options.includes(current) ? [current, ...options] : options;
    saleDriverSelect.innerHTML = [
      `<option value="">Selecione o motorista</option>`,
      ...saleOptions.map(
        (name) => `<option value="${escapeAttr(name)}">${name}</option>`,
      ),
    ].join("");
    saleDriverSelect.value = saleOptions.includes(current) ? current : "";
  }
}

export function renderConfigOrders() {
  const dateInput = qs("#config-orders-date-filter");
  if (dateInput && !dateInput.value) dateInput.value = today;
  const dateFilter = dateInput?.value || today;
  const numberFilter = normalizeSearch(
    qs("#config-orders-number-filter")?.value || "",
  );
  const orders = state.orders.filter((order) => {
    const dateMatches = !dateFilter || order.date === dateFilter;
    const numberMatches =
      !numberFilter || normalizeSearch(order.id).includes(numberFilter);
    return dateMatches && numberMatches;
  });
  const counter = qs("#config-orders-count");
  const table = qs("#config-orders-table");
  if (counter) counter.textContent = `${orders.length} pedidos`;
  if (table) {
    table.innerHTML = orders.length
      ? orders
          .map(
            (order) => `
      <tr>
        <td><strong>${order.id}</strong></td>
        <td>${formatDateBR(order.date)}</td>
        <td>${order.customer || "-"}</td>
        <td class="right">${money.format(Number(order.value || 0))}</td>
        <td><input class="settings-input order-delete-reason" data-order-delete-reason="${order.id}" placeholder="Informe o motivo da exclusão" /></td>
        <td class="right"><button class="danger-btn" type="button" data-config-delete-order="${order.id}">Excluir</button></td>
      </tr>
    `,
          )
          .join("")
      : `
      <tr><td colspan="6" class="center muted">Nenhum pedido encontrado.</td></tr>
    `;
  }

  const history = qs("#deleted-orders-table");
  const historyCount = qs("#deleted-orders-count");
  if (historyCount)
    historyCount.textContent = `${state.deletedOrders.length} exclusoes`;
  if (history) {
    history.innerHTML = state.deletedOrders.length
      ? state.deletedOrders
          .map(
            (record) => `
      <tr>
        <td><strong>${record.orderId || "-"}</strong></td>
        <td>${formatDateBR(record.orderDate)}</td>
        <td>${record.deletedAt ? new Date(record.deletedAt).toLocaleString("pt-BR") : "-"}</td>
        <td>${escapeAttr(record.deletedBy || "-")}</td>
        <td>${escapeAttr(record.reason || "-")}</td>
      </tr>
    `,
          )
          .join("")
      : `
      <tr><td colspan="5" class="center muted">Nenhum pedido excluído.</td></tr>
    `;
  }
}

export function cleanDriverName(value) {
  return String(value || "")
    .replace(
      /^(motorista|carregado por|quem carregou|condutor)\s*[:\-]?\s*/i,
      "",
    )
    .replace(/\b\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function driverFirstName(value) {
  return cleanDriverName(value).split(/\s+/).filter(Boolean)[0] || "";
}

function isUsefulDriverName(value) {
  const name = cleanDriverName(value);
  if (!name) return false;
  const normalized = normalizeSearch(name);
  if (
    [
      "fiscal",
      "nao informado",
      "nao informado.",
      "operador do sistema",
    ].includes(normalized)
  )
    return false;
  return name.split(/\s+/).filter(Boolean).length >= 2;
}

export function cleanDriverOptions(values) {
  const cleaned = (values || [])
    .map((value) => cleanDriverName(value))
    .filter(isUsefulDriverName);
  const byKey = new Map();
  cleaned.forEach((name) => {
    const key = normalizeSearch(name);
    const current = byKey.get(key);
    if (!current || name.length > current.length) byKey.set(key, name);
  });
  return Array.from(byKey.values()).sort((a, b) =>
    normalizeSearch(a).localeCompare(normalizeSearch(b)),
  );
}

function addSalesperson(name) {
  const cleanName = name.trim();
  if (!cleanName) return;
  if (
    state.salespeople.some(
      (seller) => normalizeSearch(seller) === normalizeSearch(cleanName),
    )
  ) {
    showToast("Vendedor ja cadastrado.");
    return;
  }
  state.salespeople.push(cleanName);
  saveState();
  renderAll();
  showToast("Vendedor adicionado.");
}

function saveSalesperson(oldName, newName) {
  const cleanName = newName.trim();
  const index = state.salespeople.indexOf(oldName);
  if (index < 0 || !cleanName) return;
  const duplicate = state.salespeople.some(
    (seller) =>
      seller !== oldName &&
      normalizeSearch(seller) === normalizeSearch(cleanName),
  );
  if (duplicate) {
    showToast("Ja existe vendedor com esse nome.");
    return;
  }
  state.salespeople[index] = cleanName;
  state.orders.forEach((order) => {
    if (order.salesperson === oldName) order.salesperson = cleanName;
  });
  state.receivables.forEach((receivable) => {
    if (receivable.salesperson === oldName) receivable.salesperson = cleanName;
  });
  state.customers.forEach((customer) => {
    if (customer.salesperson === oldName) customer.salesperson = cleanName;
  });
  state.sellerCities.forEach((rule) => {
    if (rule.salesperson === oldName) rule.salesperson = cleanName;
  });
  state.paymentRules.forEach((rule) => {
    if (
      rule.type === "seller" &&
      normalizeSearch(rule.reference) === normalizeSearch(oldName)
    )
      rule.reference = cleanName;
  });
  saveState();
  renderAll();
  showToast("Vendedor salvo.");
}

function deleteSalesperson(name) {
  if (state.salespeople.length <= 1) {
    showToast("Mantenha pelo menos um vendedor.");
    return;
  }
  const used =
    state.orders.some((order) => order.salesperson === name) ||
    state.receivables.some((receivable) => receivable.salesperson === name) ||
    state.customers.some((customer) => customer.salesperson === name) ||
    state.sellerCities.some((rule) => rule.salesperson === name) ||
    state.paymentRules.some(
      (rule) =>
        rule.type === "seller" &&
        normalizeSearch(rule.reference) === normalizeSearch(name),
    );
  if (used) {
    showToast("Nao e possivel excluir: vendedor ja usado em pedido.");
    return;
  }
  state.salespeople = state.salespeople.filter((seller) => seller !== name);
  saveState();
  renderAll();
  showToast("Vendedor excluído.");
}

function addDriver(name) {
  const cleanName = cleanDriverName(name);
  if (!cleanName) return;
  if (!isUsefulDriverName(cleanName)) {
    showToast("Informe o nome completo do motorista.");
    return;
  }
  if (
    state.drivers.some(
      (driver) => normalizeSearch(driver) === normalizeSearch(cleanName),
    )
  ) {
    showToast("Motorista ja cadastrado.");
    return;
  }
  state.drivers.push(cleanName);
  state.drivers = cleanDriverOptions(state.drivers);
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Motorista adicionado.");
}

function saveDriver(oldName, newName) {
  const cleanName = cleanDriverName(newName);
  const index = state.drivers.indexOf(oldName);
  if (index < 0 || !cleanName) return;
  if (!isUsefulDriverName(cleanName)) {
    showToast("Informe o nome completo do motorista.");
    return;
  }
  const duplicate = state.drivers.some(
    (driver) =>
      driver !== oldName &&
      normalizeSearch(driver) === normalizeSearch(cleanName),
  );
  if (duplicate) {
    showToast("Ja existe motorista com esse nome.");
    return;
  }
  state.drivers[index] = cleanName;
  state.drivers = cleanDriverOptions(state.drivers);
  state.orders.forEach((order) => {
    if (normalizeSearch(order.driver) === normalizeSearch(oldName))
      order.driver = cleanName;
  });
  state.stockEntries.forEach((entry) => {
    if (normalizeSearch(entry.loadedBy) === normalizeSearch(oldName))
      entry.loadedBy = cleanName;
  });
  state.notes.forEach((note) => {
    if (normalizeSearch(note.loadedBy) === normalizeSearch(oldName))
      note.loadedBy = cleanName;
  });
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Motorista salvo.");
}

function deleteDriver(name) {
  state.drivers = state.drivers.filter((driver) => driver !== name);
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Motorista excluido do cadastro.");
}

function addSellerCity(city, uf, salesperson) {
  const cleanCity = city.trim();
  const cleanUf = uf.trim().toUpperCase();
  if (!cleanCity || !state.salespeople.includes(salesperson)) {
    showToast("Informe cidade e vendedor.");
    return;
  }
  const duplicate = state.sellerCities.some(
    (rule) =>
      normalizeSearch(rule.city) === normalizeSearch(cleanCity) &&
      normalizeSearch(rule.uf || "") === normalizeSearch(cleanUf),
  );
  if (duplicate) {
    showToast("Cidade ja cadastrada para essa UF.");
    return;
  }
  const newRule = { city: cleanCity, uf: cleanUf };
  state.deletedSellerCityKeys = (state.deletedSellerCityKeys || []).filter(
    (key) => key !== sellerCityKey(newRule),
  );
  state.sellerCities.push({
    id: `cidade-${Date.now()}`,
    city: cleanCity,
    uf: cleanUf,
    salesperson,
  });
  saveState();
  renderAll();
  showToast("Cidade vinculada ao vendedor.");
}

function saveSellerCity(ruleId) {
  const rule = state.sellerCities.find((item) => item.id === ruleId);
  if (!rule) return;
  const city = qs(
    `[data-seller-city-name="${CSS.escape(ruleId)}"]`,
  )?.value.trim();
  const uf = qs(`[data-seller-city-uf="${CSS.escape(ruleId)}"]`)
    ?.value.trim()
    .toUpperCase();
  const salesperson = qs(
    `[data-seller-city-salesperson="${CSS.escape(ruleId)}"]`,
  )?.value;
  if (!city || !state.salespeople.includes(salesperson)) {
    showToast("Informe cidade e vendedor.");
    return;
  }
  const oldCity = rule.city;
  const oldKey = sellerCityKey(rule);
  rule.city = city;
  rule.uf = uf || "";
  rule.salesperson = salesperson;
  const newKey = sellerCityKey(rule);
  state.deletedSellerCityKeys = (state.deletedSellerCityKeys || []).filter(
    (key) => key !== newKey,
  );
  if (oldKey !== newKey && !state.deletedSellerCityKeys.includes(oldKey))
    state.deletedSellerCityKeys.push(oldKey);
  state.paymentRules.forEach((paymentRule) => {
    if (
      paymentRule.type === "city" &&
      normalizeSearch(paymentRule.reference) === normalizeSearch(oldCity)
    ) {
      paymentRule.reference = city;
    }
  });
  saveState();
  renderAll();
  showToast("Cidade salva.");
}

function deleteSellerCity(ruleId) {
  const rule = state.sellerCities.find((item) => item.id === ruleId);
  if (rule) {
    const key = sellerCityKey(rule);
    state.deletedSellerCityKeys = state.deletedSellerCityKeys || [];
    if (!state.deletedSellerCityKeys.includes(key))
      state.deletedSellerCityKeys.push(key);
  }
  state.sellerCities = state.sellerCities.filter((item) => item.id !== ruleId);
  saveState();
  renderAll();
  showToast("Cidade removida.");
}

function clearSellerCities() {
  if (!state.sellerCities.length) {
    showToast("Nao ha cidades cadastradas para excluir.");
    return;
  }
  if (
    !window.confirm(
      `Excluir todas as ${state.sellerCities.length} cidades cadastradas?`,
    )
  )
    return;
  state.deletedSellerCityKeys = state.deletedSellerCityKeys || [];
  state.sellerCities.forEach((rule) => {
    const key = sellerCityKey(rule);
    if (!state.deletedSellerCityKeys.includes(key))
      state.deletedSellerCityKeys.push(key);
  });
  state.sellerCities = [];
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Todas as cidades foram excluidas.");
}

export function showConfigTab(tabName) {
  qsa("[data-config-tab-button]").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.configTabButton === tabName,
    );
  });
  qsa("[data-config-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.configTabPanel !== tabName;
  });
}

export function bindSettingsEvents() {
  qs("#config-orders-date-filter").addEventListener(
    "input",
    renderConfigOrders,
  );
  qs("#config-orders-number-filter").addEventListener(
    "input",
    renderConfigOrders,
  );
  qs("#clear-config-orders-filter").addEventListener("click", () => {
    qs("#config-orders-date-filter").value = today;
    qs("#config-orders-number-filter").value = "";
    renderConfigOrders();
  });
  qs("#config-orders-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-config-delete-order]");
    if (!button) return;
    const reasonInput = qs(
      `[data-order-delete-reason="${CSS.escape(button.dataset.configDeleteOrder)}"]`,
    );
    deleteOrder(button.dataset.configDeleteOrder, reasonInput?.value || "");
  });
  qsa("[data-config-tab-button]").forEach((button) => {
    button.addEventListener("click", () =>
      showConfigTab(button.dataset.configTabButton),
    );
  });
  qs("#new-user-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    const created = await createAccessUser(
      qs("#new-user-name").value,
      qs("#new-user-email").value,
      qs("#new-user-password").value,
      qs("#new-user-role").value,
    );
    button.disabled = false;
    if (created) event.currentTarget.reset();
  });
  qs("#users-settings-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-save-user]");
    if (!button) return;
    const user = users.find((item) => item.user === button.dataset.saveUser);
    if (!user) return;

    const nameInput = qs(`[data-config-name="${user.user}"]`);
    const roleInput = qs(`[data-config-role="${user.user}"]`);
    const wasAdministrator = isAdministratorUser(user);
    user.name = nameInput.value.trim() || user.user;
    user.role = roleInput?.value.trim() || "Usuario";
    user.permissions =
      wasAdministrator && !isAdministratorUser(user)
        ? defaultPermissions()
        : permissionsForUser(user);
    user.updatedAt = new Date().toISOString();

    const cloudSaved = await saveUsersConfig();
    refreshCurrentUserLabel();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        `Alteração do acesso de ${user.name} ainda não foi confirmada pelo Firebase.`,
      );
      return;
    }
    showToast(`Acesso de ${user.name} salvo.`);
  });
  qs("#user-permissions-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-save-permissions]");
    if (!button) return;
    const user = users.find(
      (item) => item.user === button.dataset.savePermissions,
    );
    if (!user) return;
    user.permissions = defaultPermissions();
    permissionModules.forEach((module) => {
      const checkbox = qs(
        `[data-permission-user="${CSS.escape(user.user)}"][data-permission-view="${CSS.escape(module.id)}"]`,
      );
      user.permissions[module.id] = Boolean(checkbox?.checked);
    });
    user.updatedAt = new Date().toISOString();
    const cloudSaved = await saveUsersConfig();
    refreshCurrentUserLabel();
    applyUserPermissions(getLoggedUser());
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        `Permissões de ${user.name} ainda não foram confirmadas pelo Firebase.`,
      );
      return;
    }
    showToast(`Permissoes de ${user.name} salvas.`);
  });
  qs("#salesperson-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addSalesperson(qs("#salesperson-name").value);
    event.currentTarget.reset();
  });
  qs("#salespeople-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-salesperson]");
    if (saveButton) {
      const input = qs(
        `[data-salesperson="${CSS.escape(saveButton.dataset.saveSalesperson)}"]`,
      );
      saveSalesperson(saveButton.dataset.saveSalesperson, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-salesperson]");
    if (deleteButton) deleteSalesperson(deleteButton.dataset.deleteSalesperson);
  });
  qs("#driver-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addDriver(qs("#driver-name").value);
    event.currentTarget.reset();
  });
  qs("#drivers-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-driver]");
    if (saveButton) {
      const input = qs(
        `[data-driver="${CSS.escape(saveButton.dataset.saveDriver)}"]`,
      );
      saveDriver(saveButton.dataset.saveDriver, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-driver]");
    if (deleteButton) deleteDriver(deleteButton.dataset.deleteDriver);
  });
  qs("#seller-city-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addSellerCity(
      qs("#seller-city-name").value,
      qs("#seller-city-uf").value,
      qs("#seller-city-salesperson").value,
    );
    event.currentTarget.reset();
    renderSellerCitiesSettings();
  });
  qs("#seller-city-filter").addEventListener(
    "change",
    renderSellerCitiesSettings,
  );
  qs("#clear-seller-city-filter").addEventListener("click", () => {
    qs("#seller-city-filter").value = "";
    renderSellerCitiesSettings();
  });
  qs("#clear-seller-cities").addEventListener("click", clearSellerCities);
  qs("#seller-cities-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-seller-city]");
    if (saveButton) {
      saveSellerCity(saveButton.dataset.saveSellerCity);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-seller-city]");
    if (deleteButton) deleteSellerCity(deleteButton.dataset.deleteSellerCity);
  });
}
