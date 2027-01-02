import { salespersonOptions } from "./opcoes.js";
import {
  normalizeSalespersonName,
  cleanDriverName,
  cleanDriverOptions,
  isUsefulDriverName,
} from "./regras.js";
import { getLoggedUser } from "../shared/session.js";
import { createAccount } from "../shared/http.js";
import {
  cloudReady,
  isCompleteView,
  refreshProfiles,
  refreshView,
  saveAndConfirm,
  saveStateToCloudNow,
  sellerCityKey,
  showCloudError,
} from "../shared/sync.js";
import { refreshCurrentUserLabel, saveUsersConfig } from "../login/login.js";
import { deleteOrder } from "../pedidos/pedidos.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  money,
  normalizeSearch,
  plainCustomerText,
  today,
} from "../shared/format.js";
import { applyUserPermissions, renderAll, userPermissions } from "../shared/navigation.js";
import { state } from "../shared/store.js";
import {
  defaultPermissions,
  isAdministratorRole,
  isAdministratorUser,
  permissionModules,
  permissionsForUser,
  users,
} from "../shared/users.js";

let savingAccess = false;
const adminConfigTabs = new Set(["acessos", "permissoes"]);

function canManageAccess() {
  return isAdministratorUser(getLoggedUser());
}

function syncAdminConfigTabs() {
  const isAdmin = canManageAccess();
  qsa("[data-config-tab-button]").forEach((button) => {
    if (adminConfigTabs.has(button.dataset.configTabButton)) {
      button.hidden = !isAdmin;
    }
  });
  const activeTab = qs("[data-config-tab-button].active")?.dataset.configTabButton;
  if (!isAdmin && (!activeTab || adminConfigTabs.has(activeTab))) {
    showConfigTab("vendedores");
  }
}

export function renderUsersSettings() {
  syncAdminConfigTabs();
  qs("#users-settings-count").textContent = `${users.length} acessos`;
  qs("#users-settings-table").innerHTML = users
    .map(
      (user) => `
    <tr>
      <td><strong>${escapeHtml(user.email || user.user)}</strong></td>
      <td><input class="settings-input" data-config-name="${escapeAttr(user.user)}" value="${escapeAttr(user.name)}" /></td>
      <td><input class="settings-input" data-config-role="${escapeAttr(user.user)}" value="${escapeAttr(user.role || "Usuario")}" /></td>
      <td class="right"><button class="stage-btn" type="button" data-save-user="${escapeAttr(user.user)}">Salvar</button></td>
    </tr>
  `,
    )
    .join("");
  renderUserPermissions();
}

async function createAccessUser(name, email, password, role) {
  if (!canManageAccess()) {
    showToast("Somente administradores podem gerenciar acessos.");
    return false;
  }
  try {
    if (!(await saveStateToCloudNow())) return false;
    await createAccount({
      name,
      email: String(email || "")
        .trim()
        .toLowerCase(),
      password,
      role,
    });
    await refreshProfiles();
    renderUsersSettings();
    showToast("Usuário cadastrado com sucesso.");
    return true;
  } catch (error) {
    showToast(error.message);
    return false;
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
        <td><strong>${escapeHtml(user.name)}</strong></td>
        ${permissionModules
          .map(
            (module) => `
          <td class="center">
            <input class="permission-check" type="checkbox" data-permission-user="${escapeAttr(user.user)}" data-permission-view="${escapeAttr(module.id)}" ${permissions[module.id] !== false ? "checked" : ""} />
          </td>
        `,
          )
          .join("")}
        <td class="right"><button class="stage-btn" type="button" data-save-permissions="${escapeAttr(user.user)}">Salvar</button></td>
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
      select.value || select.dataset.current || (isSaleSelect ? "" : state.salespeople[0] || "");
    select.innerHTML = `${isSaleSelect ? '<option value="">Selecione o vendedor</option>' : ""}${options}`;
    select.value = state.salespeople.includes(current) ? current : state.salespeople[0] || "";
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
          `<option value="${escapeAttr(seller)}" ${seller === current ? "selected" : ""}>${escapeHtml(seller)}</option>`,
      ),
    ].join("");
    customerSellerFilter.value = state.salespeople.includes(current) ? current : "";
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

export function renderCustomerSalespersonOptions(selected = "") {
  const select = qs("#customer-salesperson");
  if (!select) return;
  const savedValue = plainCustomerText(selected || "");
  const current = normalizeSalespersonName(savedValue) || savedValue;
  const sellers = [...state.salespeople];
  if (current && !sellers.some((seller) => normalizeSearch(seller) === normalizeSearch(current))) {
    sellers.push(current);
  }
  select.innerHTML =
    '<option value="">Sem vendedor definido</option>' +
    sellers
      .map((seller) => `<option value="${escapeAttr(seller)}">${escapeHtml(seller)}</option>`)
      .join("");
  select.value = sellers.find((seller) => normalizeSearch(seller) === normalizeSearch(current)) || "";
}

export function renderSellerCitiesSettings() {
  const sellerSelect = qs("#seller-city-salesperson");
  if (sellerSelect)
    sellerSelect.innerHTML = salespersonOptions(sellerSelect.value || state.salespeople[0] || "");
  const filterSelect = qs("#seller-city-filter");
  const currentFilter = filterSelect?.value || "";
  if (filterSelect) {
    filterSelect.innerHTML = [
      `<option value="">Todos os vendedores</option>`,
      ...state.salespeople.map(
        (seller) =>
          `<option value="${escapeAttr(seller)}" ${seller === currentFilter ? "selected" : ""}>${escapeHtml(seller)}</option>`,
      ),
    ].join("");
    filterSelect.value = state.salespeople.includes(currentFilter) ? currentFilter : "";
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
      <td><input class="settings-input" data-seller-city-name="${escapeAttr(rule.id)}" value="${escapeAttr(rule.city)}" /></td>
      <td><input class="settings-input" data-seller-city-uf="${escapeAttr(rule.id)}" value="${escapeAttr(rule.uf || "")}" maxlength="2" /></td>
      <td><select data-seller-city-salesperson="${escapeAttr(rule.id)}">${salespersonOptions(rule.salesperson)}</select></td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-seller-city="${escapeAttr(rule.id)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-seller-city="${escapeAttr(rule.id)}">Excluir</button>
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
    const saleOptions = current && !options.includes(current) ? [current, ...options] : options;
    saleDriverSelect.innerHTML = [
      `<option value="">Selecione o motorista</option>`,
      ...saleOptions.map((name) => `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`),
    ].join("");
    saleDriverSelect.value = saleOptions.includes(current) ? current : "";
  }
}

export function renderConfigOrders() {
  const dateInput = qs("#config-orders-date-filter");
  if (dateInput && !dateInput.value) dateInput.value = today;
  const dateFilter = dateInput?.value || today;
  const numberFilter = normalizeSearch(qs("#config-orders-number-filter")?.value || "");
  const orders = state.orders.filter((order) => {
    const dateMatches = !dateFilter || order.date === dateFilter;
    const numberMatches = !numberFilter || normalizeSearch(order.id).includes(numberFilter);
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
        <td><strong>${escapeHtml(order.id)}</strong></td>
        <td>${escapeHtml(formatDateBR(order.date))}</td>
        <td>${escapeHtml(order.customer || "-")}</td>
        <td class="right">${money.format(Number(order.value || 0))}</td>
        <td><input class="settings-input order-delete-reason" data-order-delete-reason="${escapeAttr(order.id)}" placeholder="Informe o motivo da exclusão" /></td>
        <td class="right"><button class="danger-btn" type="button" data-config-delete-order="${escapeAttr(order.id)}">Excluir</button></td>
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
  if (historyCount) historyCount.textContent = `${state.deletedOrders.length} exclusoes`;
  if (history) {
    history.innerHTML = state.deletedOrders.length
      ? state.deletedOrders
          .map(
            (record) => `
      <tr>
        <td><strong>${escapeHtml(record.orderId || "-")}</strong></td>
        <td>${escapeHtml(formatDateBR(record.orderDate))}</td>
        <td>${escapeHtml(record.deletedAt ? new Date(record.deletedAt).toLocaleString("pt-BR") : "-")}</td>
        <td>${escapeHtml(record.deletedBy || "-")}</td>
        <td>${escapeHtml(record.reason || "-")}</td>
      </tr>
    `,
          )
          .join("")
      : `
      <tr><td colspan="5" class="center muted">Nenhum pedido excluído.</td></tr>
    `;
  }
}

async function addSalesperson(name) {
  const cleanName = name.trim();
  if (!cleanName) return;
  if (state.salespeople.some((seller) => normalizeSearch(seller) === normalizeSearch(cleanName))) {
    showToast("Vendedor ja cadastrado.");
    return;
  }
  state.salespeople.push(cleanName);
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Vendedor adicionado.");
  return true;
}

async function ensureCompleteConfig() {
  if (cloudReady && !isCompleteView("configuracoes")) {
    await refreshView("configuracoes", { complete: true });
  }
}

async function saveSalesperson(oldName, newName) {
  await ensureCompleteConfig();
  const cleanName = newName.trim();
  const index = state.salespeople.indexOf(oldName);
  if (index < 0 || !cleanName) return;
  const duplicate = state.salespeople.some(
    (seller) => seller !== oldName && normalizeSearch(seller) === normalizeSearch(cleanName),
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
    if (rule.type === "seller" && normalizeSearch(rule.reference) === normalizeSearch(oldName))
      rule.reference = cleanName;
  });
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Vendedor salvo.");
}

async function deleteSalesperson(name) {
  await ensureCompleteConfig();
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
      (rule) => rule.type === "seller" && normalizeSearch(rule.reference) === normalizeSearch(name),
    );
  if (used) {
    showToast("Nao e possivel excluir: vendedor ja usado em pedido.");
    return;
  }
  state.salespeople = state.salespeople.filter((seller) => seller !== name);
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Vendedor excluído.");
}

async function addDriver(name) {
  const cleanName = cleanDriverName(name);
  if (!cleanName) return;
  if (!isUsefulDriverName(cleanName)) {
    showToast("Informe o nome completo do motorista.");
    return;
  }
  if (state.drivers.some((driver) => normalizeSearch(driver) === normalizeSearch(cleanName))) {
    showToast("Motorista ja cadastrado.");
    return;
  }
  state.drivers.push(cleanName);
  state.drivers = cleanDriverOptions(state.drivers);
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Motorista adicionado.");
  return true;
}

async function saveDriver(oldName, newName) {
  await ensureCompleteConfig();
  const cleanName = cleanDriverName(newName);
  const index = state.drivers.indexOf(oldName);
  if (index < 0 || !cleanName) return;
  if (!isUsefulDriverName(cleanName)) {
    showToast("Informe o nome completo do motorista.");
    return;
  }
  const duplicate = state.drivers.some(
    (driver) => driver !== oldName && normalizeSearch(driver) === normalizeSearch(cleanName),
  );
  if (duplicate) {
    showToast("Ja existe motorista com esse nome.");
    return;
  }
  state.drivers[index] = cleanName;
  state.drivers = cleanDriverOptions(state.drivers);
  state.orders.forEach((order) => {
    if (normalizeSearch(order.driver) === normalizeSearch(oldName)) order.driver = cleanName;
  });
  state.stockEntries.forEach((entry) => {
    if (normalizeSearch(entry.loadedBy) === normalizeSearch(oldName)) entry.loadedBy = cleanName;
  });
  state.notes.forEach((note) => {
    if (normalizeSearch(note.loadedBy) === normalizeSearch(oldName)) note.loadedBy = cleanName;
  });
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Motorista salvo.");
}

async function deleteDriver(name) {
  state.drivers = state.drivers.filter((driver) => driver !== name);
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Motorista excluido do cadastro.");
}

async function addSellerCity(city, uf, salesperson) {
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
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Cidade vinculada ao vendedor.");
  return true;
}

async function saveSellerCity(ruleId) {
  const rule = state.sellerCities.find((item) => item.id === ruleId);
  if (!rule) return;
  const city = qs(`[data-seller-city-name="${CSS.escape(ruleId)}"]`)?.value.trim();
  const uf = qs(`[data-seller-city-uf="${CSS.escape(ruleId)}"]`)
    ?.value.trim()
    .toUpperCase();
  const salesperson = qs(`[data-seller-city-salesperson="${CSS.escape(ruleId)}"]`)?.value;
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
  state.deletedSellerCityKeys = (state.deletedSellerCityKeys || []).filter((key) => key !== newKey);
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
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Cidade salva.");
}

async function deleteSellerCity(ruleId) {
  const rule = state.sellerCities.find((item) => item.id === ruleId);
  if (rule) {
    const key = sellerCityKey(rule);
    state.deletedSellerCityKeys = state.deletedSellerCityKeys || [];
    if (!state.deletedSellerCityKeys.includes(key)) state.deletedSellerCityKeys.push(key);
  }
  state.sellerCities = state.sellerCities.filter((item) => item.id !== ruleId);
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Cidade removida.");
}

async function clearSellerCities() {
  if (!state.sellerCities.length) {
    showToast("Nao ha cidades cadastradas para excluir.");
    return;
  }
  if (!window.confirm(`Excluir todas as ${state.sellerCities.length} cidades cadastradas?`)) return;
  state.deletedSellerCityKeys = state.deletedSellerCityKeys || [];
  state.sellerCities.forEach((rule) => {
    const key = sellerCityKey(rule);
    if (!state.deletedSellerCityKeys.includes(key)) state.deletedSellerCityKeys.push(key);
  });
  state.sellerCities = [];
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Todas as cidades foram excluidas.");
}

export function showConfigTab(tabName) {
  const resolvedTab = !canManageAccess() && adminConfigTabs.has(tabName) ? "vendedores" : tabName;
  qsa("[data-config-tab-button]").forEach((button) => {
    button.classList.toggle("active", button.dataset.configTabButton === resolvedTab);
  });
  qsa("[data-config-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.configTabPanel !== resolvedTab;
  });
  if (resolvedTab === "pedidos") {
    void ensureCompleteConfig();
  }
}

export function bindSettingsEvents() {
  qs("#config-orders-date-filter").addEventListener("input", renderConfigOrders);
  qs("#config-orders-number-filter").addEventListener("input", renderConfigOrders);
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
    button.addEventListener("click", () => showConfigTab(button.dataset.configTabButton));
  });
  qs("#new-user-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (savingAccess) return;
    savingAccess = true;
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const created = await createAccessUser(
        qs("#new-user-name").value,
        qs("#new-user-email").value,
        qs("#new-user-password").value,
        qs("#new-user-role").value,
      );
      if (created) form.reset();
    } finally {
      if (button) button.disabled = false;
      savingAccess = false;
    }
  });
  qs("#users-settings-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-save-user]");
    if (!button || savingAccess) return;
    if (!canManageAccess()) {
      showToast("Somente administradores podem gerenciar acessos.");
      return;
    }
    const user = users.find((item) => item.user === button.dataset.saveUser);
    if (!user) return;
    savingAccess = true;
    button.disabled = true;
    try {
      const escapedUser = CSS.escape(user.user);
      const nameInput = qs(`[data-config-name="${escapedUser}"]`);
      const roleInput = qs(`[data-config-role="${escapedUser}"]`);
      const wasAdministrator = isAdministratorUser(user);
      const nextRole = roleInput?.value.trim() || "Usuario";
      const nextAdmin = isAdministratorRole(nextRole);
      const candidateUser = {
        ...user,
        name: nameInput?.value.trim() || user.user,
        role: nextRole,
        administrator: nextAdmin,
        updatedAt: new Date().toISOString(),
      };
      candidateUser.permissions =
        wasAdministrator && !nextAdmin ? defaultPermissions() : permissionsForUser(candidateUser);

      const cloudSaved = await saveUsersConfig([candidateUser]);
      if (!cloudSaved) {
        showCloudError(
          `Alteração do acesso de ${candidateUser.name} ainda não foi confirmada pelo Supabase.`,
        );
        return;
      }
      Object.assign(user, candidateUser);
      refreshCurrentUserLabel();
      showToast(`Acesso de ${user.name} salvo.`);
    } finally {
      button.disabled = false;
      savingAccess = false;
    }
  });
  qs("#user-permissions-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-save-permissions]");
    if (!button || savingAccess) return;
    if (!canManageAccess()) {
      showToast("Somente administradores podem gerenciar acessos.");
      return;
    }
    const user = users.find((item) => item.user === button.dataset.savePermissions);
    if (!user) return;
    savingAccess = true;
    button.disabled = true;
    try {
      const nextPermissions = defaultPermissions();
      permissionModules.forEach((module) => {
        const checkbox = qs(
          `[data-permission-user="${CSS.escape(user.user)}"][data-permission-view="${CSS.escape(module.id)}"]`,
        );
        nextPermissions[module.id] = Boolean(checkbox?.checked);
      });
      const candidateUser = {
        ...user,
        permissions: nextPermissions,
        updatedAt: new Date().toISOString(),
      };
      const cloudSaved = await saveUsersConfig([candidateUser]);
      if (!cloudSaved) {
        showCloudError(`Permissões de ${candidateUser.name} ainda não foram confirmadas pelo Supabase.`);
        return;
      }
      user.permissions = nextPermissions;
      user.updatedAt = candidateUser.updatedAt;
      refreshCurrentUserLabel();
      applyUserPermissions(getLoggedUser());
      showToast(`Permissoes de ${user.name} salvas.`);
    } finally {
      button.disabled = false;
      savingAccess = false;
    }
  });
  qs("#salesperson-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(await addSalesperson(qs("#salesperson-name").value))) return;
    form.reset();
  });
  qs("#salespeople-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-salesperson]");
    if (saveButton) {
      const input = qs(`[data-salesperson="${CSS.escape(saveButton.dataset.saveSalesperson)}"]`);
      saveSalesperson(saveButton.dataset.saveSalesperson, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-salesperson]");
    if (deleteButton) deleteSalesperson(deleteButton.dataset.deleteSalesperson);
  });
  qs("#driver-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(await addDriver(qs("#driver-name").value))) return;
    form.reset();
  });
  qs("#drivers-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-driver]");
    if (saveButton) {
      const input = qs(`[data-driver="${CSS.escape(saveButton.dataset.saveDriver)}"]`);
      saveDriver(saveButton.dataset.saveDriver, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-driver]");
    if (deleteButton) deleteDriver(deleteButton.dataset.deleteDriver);
  });
  qs("#seller-city-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (
      !(await addSellerCity(
        qs("#seller-city-name").value,
        qs("#seller-city-uf").value,
        qs("#seller-city-salesperson").value,
      ))
    )
      return;
    form.reset();
    renderSellerCitiesSettings();
  });
  qs("#seller-city-filter").addEventListener("change", renderSellerCitiesSettings);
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
