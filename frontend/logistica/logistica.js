import { transitionOrderStage } from "./regras.js";
import { assertStockDateUnlocked } from "../estoque/guards.js";
import { cleanDriverOptions, driverFirstName } from "../configuracoes/regras.js";
import { orderItemsHtml } from "../pedidos/pedidos.js";
import { orderStockDate } from "../pedidos/regras.js";
import { qs, showToast } from "../shared/dom.js";
import {
  refreshView,
  saveAndConfirm,
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import { escapeAttr, escapeHtml, formatQty, normalizeSearch, today } from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

const updatingOrderIds = new Set();

export function renderLogistics() {
  const startDateInput = qs("#logistics-date-start-filter");
  const endDateInput = qs("#logistics-date-end-filter");
  if (startDateInput && !startDateInput.value) startDateInput.value = today;
  if (endDateInput && !endDateInput.value) endDateInput.value = today;
  const filterStartDate = startDateInput?.value || today;
  const filterEndDate = endDateInput?.value || today;
  const filterStage = qs("#logistics-stage-filter")?.value || "";

  const orders = state.orders.filter((order) => {
    const dateMatches = order.date >= filterStartDate && order.date <= filterEndDate;
    const stageMatches =
      !filterStage ||
      (filterStage === "Nao entregue"
        ? order.deliveryStatus !== "Entregue"
        : order.deliveryStatus === filterStage);
    return dateMatches && stageMatches;
  });

  qs("#logistics-count").textContent = `${orders.length} pedidos`;
  qs("#logistics-table").innerHTML = orders.length
    ? orders
        .map(
          (order) => `
    <tr>
      <td><strong>${escapeHtml(order.id)}</strong><br><small>${escapeHtml(order.date.split("-").reverse().join("/"))}</small></td>
      <td>${escapeHtml(order.customer)}<br><small>${escapeHtml(order.address || "-")}</small></td>
      <td>${orderItemsHtml(order)}</td>
      <td class="right">${formatQty(order.qty)}</td>
      <td>
        <select data-logistics-field="${escapeAttr(order.id)}" data-field="driver" style="width: 100%; max-width: 100%;">
          <option value="">Selecione o motorista</option>
          ${cleanDriverOptions([...(state.drivers || []), order.driver || ""])
            .map(
              (driver) =>
                `<option value="${escapeAttr(driver)}" ${normalizeSearch(driver) === normalizeSearch(order.driver) ? "selected" : ""}>${escapeHtml(driverFirstName(driver))}</option>`,
            )
            .join("")}
        </select>
      </td>
      <td><input type="date" value="${escapeAttr(order.deliveryForecast)}" data-logistics-field="${escapeAttr(order.id)}" data-field="deliveryForecast" /></td>
      <td>
        <div class="order-actions">
          ${
            order.directLoad
              ? `<span class="stage-btn logistics-static-action">Entregue</span>`
              : order.deliveryStatus === "Entregue"
                ? `<button class="stage-btn" type="button" title="Clique para estornar a baixa" data-logistics-action="${escapeAttr(order.id)}" data-stage="Pedido">Entregue</button>`
                : `<button class="danger-btn" type="button" data-logistics-action="${escapeAttr(order.id)}" data-stage="Entregue">Baixar</button>`
          }
        </div>
      </td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="7" class="empty-row">Nenhum pedido encontrado na logistica.</td>
    </tr>
  `;
}

async function updateOrderStage(orderId, nextStage, button = null) {
  if (!orderId || updatingOrderIds.has(orderId)) return;
  updatingOrderIds.add(orderId);
  if (button) button.disabled = true;
  try {
    const order = state.orders.find((item) => item.id === orderId);
    if (!order) return;
    const result = transitionOrderStage(order, nextStage);
    if (!result.ok) {
      if (result.reason === "locked")
        assertStockDateUnlocked(
          orderStockDate(order),
          result.nextStage === "Entregue" ? "baixar este pedido" : "estornar a baixa deste pedido",
        );
      if (result.reason === "stock")
        showToast(
          `Estoque insuficiente para concluir a entrega. Saldo de ${result.stockCheck.product}: ${formatQty(result.stockCheck.availableQty)}.`,
        );
      return;
    }
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (!cloudSaved) {
      showCloudError(
        "Baixa logística mantida neste computador e aguardando confirmação do Supabase. Não feche esta página.",
      );
      showToast("Alteração logística ainda não confirmada pelo Supabase.");
      return;
    }
    showToast(
      result.stockReversed
        ? "Baixa estornada e quantidade devolvida ao estoque."
        : result.nextStage === "Entregue"
          ? order.directLoad
            ? "Pedido de carga direta marcado como entregue."
            : "Pedido entregue e estoque baixado."
          : `Pedido marcado como ${result.nextStage}.`,
    );
  } finally {
    updatingOrderIds.delete(orderId);
    if (button) button.disabled = false;
  }
}

async function updateOrderLogisticsField(orderId, field, value) {
  const allowed = ["driver", "deliveryForecast", "deliveryNote"];
  const order = state.orders.find((item) => item.id === orderId);
  if (!order || !allowed.includes(field)) return;
  order[field] = value.trim();
  if (!(await saveAndConfirm())) return false;
}

export function logisticsOptions() {
  return {
    filters: {
      inicio: qs("#logistics-date-start-filter").value || today,
      fim: qs("#logistics-date-end-filter").value || today,
    },
  };
}
function filterLogistics() {
  const options = logisticsOptions();
  if (options.filters.inicio > options.filters.fim) return showToast("Confira o período da logística.");
  return refreshView("logistica", options);
}

export function bindLogisticsEvents() {
  qs("#logistics-date-start-filter").addEventListener("change", filterLogistics);
  qs("#logistics-date-end-filter").addEventListener("change", filterLogistics);
  qs("#logistics-stage-filter").addEventListener("change", renderLogistics);
  qs("#clear-logistics-filter").addEventListener("click", () => {
    qs("#logistics-date-start-filter").value = today;
    qs("#logistics-date-end-filter").value = today;
    qs("#logistics-stage-filter").value = "";
    filterLogistics();
  });
  qs("#logistics-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-logistics-action]");
    if (!button) return;
    updateOrderStage(button.dataset.logisticsAction, button.dataset.stage, button);
  });
  qs("#logistics-table").addEventListener("change", (event) => {
    const field = event.target.closest("[data-logistics-field]");
    if (field) {
      updateOrderLogisticsField(field.dataset.logisticsField, field.dataset.field, field.value);
    }
  });
}
