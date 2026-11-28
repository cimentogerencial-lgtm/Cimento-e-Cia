import {
  cleanDriverOptions,
  driverFirstName,
} from "../configuracoes/configuracoes.js";
import {
  assertStockDateUnlocked,
  changeOrderItemsStock,
  hasStockForOrderItems,
  normalizeLocation,
} from "../estoque/estoque.js";
import {
  orderItems,
  orderItemsHtml,
  orderStockDate,
} from "../pedidos/pedidos.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  escapeAttr,
  escapeHtml,
  formatQty,
  normalizeSearch,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

export function renderLogistics() {
  const startDateInput = qs("#logistics-date-start-filter");
  const endDateInput = qs("#logistics-date-end-filter");
  if (startDateInput && !startDateInput.value) startDateInput.value = today;
  if (endDateInput && !endDateInput.value) endDateInput.value = today;
  const filterStartDate = startDateInput?.value || today;
  const filterEndDate = endDateInput?.value || today;
  const filterStage = qs("#logistics-stage-filter")?.value || "";

  const orders = state.orders.filter((order) => {
    const dateMatches =
      order.date >= filterStartDate && order.date <= filterEndDate;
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
      <td><strong>${order.id}</strong><br><small>${order.date.split("-").reverse().join("/")}</small></td>
      <td>${order.customer}<br><small>${order.address || "-"}</small></td>
      <td>${orderItemsHtml(order)}</td>
      <td class="right">${formatQty(order.qty)}</td>
      <td>
        <select data-logistics-field="${order.id}" data-field="driver" style="width: 100%; max-width: 100%;">
          <option value="">Selecione o motorista</option>
          ${cleanDriverOptions([...(state.drivers || []), order.driver || ""])
            .map(
              (driver) =>
                `<option value="${escapeAttr(driver)}" ${normalizeSearch(driver) === normalizeSearch(order.driver) ? "selected" : ""}>${escapeHtml(driverFirstName(driver))}</option>`,
            )
            .join("")}
        </select>
      </td>
      <td><input type="date" value="${escapeAttr(order.deliveryForecast)}" data-logistics-field="${order.id}" data-field="deliveryForecast" /></td>
      <td>
        <div class="order-actions">
          ${
            order.directLoad
              ? `<span class="stage-btn logistics-static-action">Entregue</span>`
              : order.deliveryStatus === "Entregue"
                ? `<button class="stage-btn" type="button" title="Clique para estornar a baixa" data-logistics-action="${order.id}" data-stage="Pedido">Entregue</button>`
                : `<button class="danger-btn" type="button" data-logistics-action="${order.id}" data-stage="Entregue">Baixar</button>`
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

async function updateOrderStage(orderId, nextStage) {
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  if (["Em carregamento", "Saiu para entrega"].includes(nextStage)) {
    nextStage = "Pedido";
  }

  let stockReversed = false;

  if (order.stockPosted && nextStage !== "Entregue" && !order.directLoad) {
    if (
      !assertStockDateUnlocked(
        orderStockDate(order),
        "estornar a baixa deste pedido",
      )
    )
      return;
    changeOrderItemsStock(order, 1, "Estorno de entrega");
    order.stockPosted = false;
    stockReversed = true;
  }

  if (["Pedido", "Nao entregue"].includes(nextStage)) {
    order.deliveryStatus = nextStage;
    order.updatedAt = new Date().toISOString();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Baixa logística mantida neste computador e aguardando confirmação do Firebase. Não feche esta página.",
      );
      showToast("Alteração logística ainda não confirmada pelo Firebase.");
      return;
    }
    showToast(
      stockReversed
        ? "Baixa estornada e quantidade devolvida ao estoque."
        : `Pedido marcado como ${nextStage}.`,
    );
    return;
  }

  if (nextStage === "Entregue") {
    if (!order.stockPosted && !order.directLoad) {
      if (!assertStockDateUnlocked(orderStockDate(order), "baixar este pedido"))
        return;
      const location = normalizeLocation(order.stockLocation);
      const stockCheck = hasStockForOrderItems(orderItems(order), location);
      if (!stockCheck.ok) {
        showToast(
          `Estoque insuficiente para concluir a entrega. Saldo de ${stockCheck.product}: ${formatQty(stockCheck.availableQty)}.`,
        );
        return;
      }
      changeOrderItemsStock(order, -1, "Entrega");
      order.stockPosted = true;
    }
    if (order.directLoad) order.stockPosted = true;
    order.deliveryStatus = "Entregue";
    order.updatedAt = new Date().toISOString();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Baixa logística mantida neste computador e aguardando confirmação do Firebase. Não feche esta página.",
      );
      showToast("Baixa ainda não confirmada pelo Firebase.");
      return;
    }
    showToast(
      order.directLoad
        ? "Pedido de carga direta marcado como entregue."
        : "Pedido entregue e estoque baixado.",
    );
    return;
  }
}

function updateOrderLogisticsField(orderId, field, value) {
  const allowed = ["driver", "deliveryForecast", "deliveryNote"];
  const order = state.orders.find((item) => item.id === orderId);
  if (!order || !allowed.includes(field)) return;
  order[field] = value.trim();
  saveState();
  saveStateToCloudNow();
}

export function bindLogisticsEvents() {
  qs("#logistics-date-start-filter").addEventListener("input", renderLogistics);
  qs("#logistics-date-end-filter").addEventListener("input", renderLogistics);
  qs("#logistics-stage-filter").addEventListener("change", renderLogistics);
  qs("#clear-logistics-filter").addEventListener("click", () => {
    qs("#logistics-date-start-filter").value = today;
    qs("#logistics-date-end-filter").value = today;
    qs("#logistics-stage-filter").value = "";
    renderLogistics();
  });
  qs("#logistics-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-logistics-action]");
    if (!button) return;
    updateOrderStage(button.dataset.logisticsAction, button.dataset.stage);
  });
  qs("#logistics-table").addEventListener("change", (event) => {
    const field = event.target.closest("[data-logistics-field]");
    if (field) {
      updateOrderLogisticsField(
        field.dataset.logisticsField,
        field.dataset.field,
        field.value,
      );
    }
  });
}
