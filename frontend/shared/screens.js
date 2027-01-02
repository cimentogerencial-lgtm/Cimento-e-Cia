import { configureDistribution } from "../pedidos/workflow.js";
import {
  distributionDraft,
  editingOrderId,
  resetSaleForm,
  setSaleExtraItemsVisible,
  updateDirectLoadItemTotals,
  renderCustomerOptions,
  renderSaleProductOptions,
} from "../pedidos/formulario.js";
import { invoiceOrderFilter, renderOrders, orderOptions } from "../pedidos/pedidos.js";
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
import { renderDashboard, renderDashboardLockSettings } from "../dashboard/dashboard.js";
import { renderStock, renderStockLockSettings } from "../estoque/estoque.js";
import { renderManualStockSettings, renderStockAdjustmentOptions } from "../estoque/movimentacoes.js";
import { financeOptions, renderFinancialAccounts, renderReceivables } from "../financeiro/financeiro.js";
import { renderFreights, renderFreightSettings } from "../fretes/fretes.js";
import { renderLogistics, logisticsOptions } from "../logistica/logistica.js";
import { renderNotes } from "../notas/notas.js";
import { renderProducts } from "../produtos/produtos.js";
import { renderSalesReport, renderWeightedAverageReport } from "../relatorios/relatorios.js";
import { renderCommercial } from "../comercial/comercial.js";
import { renderPaymentMethods, renderPaymentRulesSettings } from "./payments.js";
import { configureNavigation } from "./navigation.js";

function renderActiveView(viewId) {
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
    case "comercial":
      renderCommercial();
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
  renderSalespeopleSettings();
  renderCustomerSalespersonOptions();
  renderPaymentMethods();
  renderDriverOptions();
}

export function initializeScreens() {
  configureDistribution({
    form: {
      distributionDraft,
      get editingOrderId() {
        return editingOrderId;
      },
      resetSaleForm,
      setSaleExtraItemsVisible,
      updateDirectLoadItemTotals,
      renderSaleProductOptions,
    },
    orders: { invoiceOrderFilter, renderOrders },
  });
  configureNavigation({
    options: (view) =>
      view === "logistica"
        ? logisticsOptions()
        : view === "financeiro"
          ? financeOptions()
          : view === "pedidos"
            ? orderOptions()
            : {},
    renderView: renderActiveView,
    renderCommon: renderCommonFastParts,
  });
}
