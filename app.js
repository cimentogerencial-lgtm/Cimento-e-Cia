import { bindCustomerEvents } from "./clientes/clientes.js";
import { bindSettingsEvents } from "./configuracoes/configuracoes.js";
import { bindDashboardEvents } from "./dashboard/dashboard.js";
import { bindDistributionEvents } from "./estoque/distribuicao.js";
import {
  bindStockEvents,
  migrateLegacyEntryAllocations,
  normalizeDirectLoadDeliveries,
  repairPendingOrderStockPostings,
} from "./estoque/estoque.js";
import { bindStockMovementEvents } from "./estoque/movimentacoes.js";
import { bindFinanceEvents } from "./financeiro/financeiro.js";
import { bindFreightEvents } from "./fretes/fretes.js";
import { initLogin } from "./login/login.js";
import { bindLogisticsEvents } from "./logistica/logistica.js";
import { bindInvoiceEvents } from "./notas/notas.js";
import { bindOrderFormEvents } from "./pedidos/formulario.js";
import {
  bindOrderEvents,
  initializeOrderDateFilters,
} from "./pedidos/pedidos.js";
import { bindProductEvents } from "./produtos/produtos.js";
import { bindReportEvents } from "./relatorios/relatorios.js";
import { qs, qsa, showToast } from "./shared/dom.js";
import { initFirebaseAppOnly } from "./shared/firebase.js";
import {
  bindNavigationEvents,
  bindTopbarEvents,
  renderAll,
  renderNavigation,
} from "./shared/navigation.js";
import { bindPaymentEvents } from "./shared/payments.js";
import { initializeLocalState } from "./shared/state.js";

function showStartupError(error) {
  const message = qs("#login-error") || qs("#startup-message");
  message.textContent =
    "Erro ao abrir o sistema. Atualize a página ou chame o suporte.";
  document.body.classList.add("login-active");
  console.error(error);
}

async function loadScreens() {
  const placeholders = qsa("template[data-screen]");
  const screens = await Promise.all(
    placeholders.map(async (placeholder) => {
      const name = placeholder.dataset.screen;
      const url = new URL(`./${name}/${name}.html`, import.meta.url);
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(
          `Não foi possível carregar a tela ${name} (HTTP ${response.status}).`,
        );
      }

      const template = document.createElement("template");
      template.innerHTML = await response.text();
      const screen = template.content.firstElementChild;
      const expectedId = name === "login" ? "login-screen" : name;
      if (
        !screen ||
        screen.id !== expectedId ||
        template.content.childElementCount !== 1
      ) {
        throw new Error(`Arquivo inválido para a tela ${name}.`);
      }
      return { placeholder, screen };
    }),
  );

  screens.forEach(({ placeholder, screen }) => placeholder.replaceWith(screen));
}

async function bootSystem() {
  await initFirebaseAppOnly();
  renderNavigation();
  initLogin();
}

async function start() {
  await loadScreens();
  qs("#startup-screen").remove();
  initializeLocalState();
  bindNavigationEvents();
  bootSystem().catch(showStartupError);

  try {
    bindDashboardEvents();
    bindStockEvents();
    bindStockMovementEvents();
    bindDistributionEvents();
    bindInvoiceEvents();
    bindCustomerEvents();
    bindProductEvents();
    bindOrderFormEvents();
    bindOrderEvents();
    bindSettingsEvents();
    bindLogisticsEvents();
    bindFinanceEvents();
    bindReportEvents();
    bindFreightEvents();
    bindTopbarEvents();
    bindPaymentEvents();
    initializeOrderDateFilters();
  } catch (error) {
    console.error("Erro ao ativar botoes:", error);
    showToast("Sistema aberto. Alguns botoes precisam ser revisados.");
  }

  try {
    normalizeDirectLoadDeliveries();
    migrateLegacyEntryAllocations();
    repairPendingOrderStockPostings();
    renderAll();
  } catch (error) {
    console.error("Erro ao carregar dados locais:", error);
    showToast("Sistema aberto. Algum lançamento local precisa ser revisado.");
  }
}

window.addEventListener("error", (event) =>
  showStartupError(event.error || event.message),
);
start().catch(showStartupError);
