import { renderCustomers } from "../clientes/clientes.js";
import {
  renderConfigOrders,
  renderCustomerSalespersonOptions,
  renderDriverOptions,
  renderDriversSettings,
  renderSalespeopleSettings,
  renderSellerCitiesSettings,
  renderUsersSettings,
} from "../configuracoes/configuracoes.js";
import {
  renderDashboard,
  renderDashboardLockSettings,
} from "../dashboard/dashboard.js";
import { renderStock, renderStockLockSettings } from "../estoque/estoque.js";
import {
  renderManualStockSettings,
  renderStockAdjustmentOptions,
} from "../estoque/movimentacoes.js";
import {
  renderFinancialAccounts,
  renderReceivables,
} from "../financeiro/financeiro.js";
import { renderFreights, renderFreightSettings } from "../fretes/fretes.js";
import { getLoggedUser } from "../login/login.js";
import { renderLogistics } from "../logistica/logistica.js";
import { renderNotes } from "../notas/notas.js";
import {
  renderCustomerOptions,
  renderSaleProductOptions,
} from "../pedidos/formulario.js";
import { renderOrders } from "../pedidos/pedidos.js";
import { renderProducts } from "../produtos/produtos.js";
import {
  renderSalesReport,
  renderWeightedAverageReport,
} from "../relatorios/relatorios.js";
import { qs, qsa, showToast } from "./dom.js";
import { refreshToday } from "./format.js";
import {
  renderPaymentMethods,
  renderPaymentRulesSettings,
} from "./payments.js";
import { permissionsForUser } from "./users.js";

let activeViewId = "dashboard";

export function renderNavigation() {
  qsa(".nav-item").forEach((button) => {
    button.addEventListener("click", () => {
      const user = getLoggedUser();
      if (user && !canAccessView(user, button.dataset.view)) {
        showToast("Acesso nao liberado para este usuario.");
        return;
      }
      qsa(".nav-item").forEach((item) => item.classList.remove("active"));
      qsa(".view").forEach((view) => view.classList.remove("active"));
      button.classList.add("active");
      qs(`#${button.dataset.view}`).classList.add("active");
      qs("#page-title").textContent = button.textContent;
      activeViewId = button.dataset.view;
      renderActiveView(activeViewId);
    });
  });
}

function forceOpenView(viewId, sourceButton = null) {
  const view = qs(`#${viewId}`);
  if (!view) return;
  const user = getLoggedUser();
  if (user && !canAccessView(user, viewId)) {
    showToast("Acesso nao liberado para este usuario.");
    return;
  }
  const button =
    sourceButton || qs(`.nav-item[data-view="${CSS.escape(viewId)}"]`);
  qsa(".nav-item").forEach((item) => item.classList.remove("active"));
  qsa(".view").forEach((item) => item.classList.remove("active"));
  button?.classList.add("active");
  view.classList.add("active");
  qs("#page-title").textContent = button?.textContent?.trim() || viewId;
  activeViewId = viewId;
  renderActiveView(viewId);
}

export function userPermissions(user) {
  return permissionsForUser(user);
}

function canAccessView(user, viewId) {
  return userPermissions(user)[viewId] !== false;
}

export function applyUserPermissions(user) {
  const permissions = userPermissions(user);
  qsa(".nav-item").forEach((button) => {
    button.hidden = permissions[button.dataset.view] === false;
  });
  const activeButton = qs(".nav-item.active");
  if (activeButton && activeButton.hidden) {
    const nextButton = qsa(".nav-item").find((button) => !button.hidden);
    if (nextButton) nextButton.click();
  }
}

function renderActiveView(viewId = activeViewId) {
  switch (viewId) {
    case "dashboard":
      renderDashboard();
      break;
    case "estoque":
      renderStock();
      break;
    case "clientes":
      renderCustomers();
      break;
    case "produtos":
      renderProducts();
      break;
    case "pedidos":
      renderOrders();
      break;
    case "logistica":
      renderLogistics();
      break;
    case "fretes":
      renderFreights();
      break;
    case "financeiro":
      renderReceivables();
      renderFinancialAccounts();
      break;
    case "relatorios":
      renderSalesReport();
      renderWeightedAverageReport();
      break;
    case "notas":
      renderNotes();
      break;
    case "configuracoes":
      renderDashboardLockSettings();
      renderSalespeopleSettings();
      renderDriversSettings();
      renderSellerCitiesSettings();
      renderPaymentRulesSettings();
      renderFreightSettings();
      renderPaymentMethods();
      renderUsersSettings();
      renderConfigOrders();
      renderStockAdjustmentOptions();
      renderStockLockSettings();
      renderManualStockSettings();
      break;
    default:
      renderDashboard();
  }
}

function renderCommonFastParts() {
  renderCustomerOptions();
  renderSaleProductOptions();
  renderCustomerSalespersonOptions();
  renderPaymentMethods();
  renderDriverOptions();
}

export function renderAll() {
  refreshToday();
  renderCommonFastParts();
  renderActiveView(activeViewId);
}

export function bindTopbarEvents() {
  qs("#new-sale-btn").addEventListener("click", () =>
    qs('[data-view="pedidos"]').click(),
  );
}

export function bindNavigationEvents() {
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest(".nav-item[data-view]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      forceOpenView(button.dataset.view, button);
    },
    true,
  );
}
