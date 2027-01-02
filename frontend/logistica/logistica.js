import { cleanDriverName, cleanDriverOptions, driverFirstName } from "../configuracoes/regras.js";
import { orderItemsHtml } from "../pedidos/pedidos.js";
import { qs, showToast } from "../shared/dom.js";
import { refreshView, logisticsPage, atualizarEntrega } from "../shared/sync.js";
import { escapeAttr, escapeHtml, formatQty, normalizeSearch } from "../shared/format.js";
import { state } from "../shared/store.js";

let changing = false;
let filterRequest = 0;

function driverOptions(current) {
  const names = [...state.drivers, current || ""];
  const rawNames = new Map(names.map((name) => [normalizeSearch(cleanDriverName(name)), name]));
  const selected = normalizeSearch(cleanDriverName(current));
  return cleanDriverOptions(names)
    .map((label) => {
      const key = normalizeSearch(label);
      return `<option value="${escapeAttr(rawNames.get(key))}" ${key === selected ? "selected" : ""}>${escapeHtml(driverFirstName(label))}</option>`;
    })
    .join("");
}

export function renderLogistics() {
  const {
    offset = 0,
    total = 0,
    more = false,
    inicio = "",
    fim = "",
    status = "",
    actions = {},
    pageNumber = 1,
  } = logisticsPage ?? {};
  qs("#logistics-date-start-filter").value = inicio;
  qs("#logistics-date-end-filter").value = fim;
  qs("#logistics-stage-filter").value = status;
  const orders = state.orders;
  qs("#logistics-count").textContent = total + (total === 1 ? " pedido" : " pedidos");
  qs("#logistics-pagination").hidden = offset === 0 && !more;
  qs("#logistics-prev").disabled = offset === 0;
  qs("#logistics-next").disabled = !more;
  qs("#logistics-page").textContent = "Página " + pageNumber;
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
          ${driverOptions(order.driver)}
        </select>
      </td>
      <td><input type="date" value="${escapeAttr(order.deliveryForecast)}" data-logistics-field="${escapeAttr(order.id)}" data-field="deliveryForecast" /></td>
      <td>
        <div class="order-actions">
          ${
            actions[order.id] === null
              ? `<span class="stage-btn logistics-static-action">Entregue</span>`
              : actions[order.id] === "Pedido"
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

async function changeDelivery(id, field, value) {
  if (changing || !logisticsPage || qs("#logistics-table").inert) return;
  const row = state.orders.find((order) => order.id === id);
  if (!row || row[field] === value) return;
  const panel = qs("#logistica");
  const { offset, status } = logisticsPage;
  const lastOnPage = field === "deliveryStatus" && status && offset > 0 && state.orders.length === 1;
  changing = true;
  panel.inert = true;
  panel.setAttribute("aria-busy", "true");
  try {
    await atualizarEntrega(id, field, value);
    if (await refreshView("logistica", logisticsOptions(lastOnPage ? offset - 50 : offset))) {
      const message =
        field !== "deliveryStatus"
          ? "Dados da entrega atualizados."
          : value === "Entregue"
            ? "Pedido entregue e estoque baixado."
            : "Baixa estornada e quantidade devolvida ao estoque.";
      showToast(message);
    } else if (logisticsPage) {
      showToast("Operação confirmada. Atualize a lista para conferir o pedido.");
    }
  } catch (error) {
    if (error.status === 409) {
      if (await refreshView("logistica", logisticsOptions(offset)))
        showToast("Os dados mudaram. Confira o pedido antes de repetir a operação.");
    } else {
      if (logisticsPage) renderLogistics();
      showToast(error.message);
    }
  } finally {
    changing = false;
    panel.inert = false;
    panel.removeAttribute("aria-busy");
  }
}

export function logisticsOptions(offset = 0) {
  return {
    offset,
    filters: {
      inicio: qs("#logistics-date-start-filter").value || null,
      fim: qs("#logistics-date-end-filter").value || null,
      status: qs("#logistics-stage-filter").value,
    },
  };
}

async function filterLogistics(offset = 0) {
  const options = logisticsOptions(offset);
  const table = qs("#logistics-table");
  if (
    Boolean(options.filters.inicio) !== Boolean(options.filters.fim) ||
    options.filters.inicio > options.filters.fim
  ) {
    if (logisticsPage) renderLogistics();
    showToast("Confira o período da logística.");
    return;
  }
  const request = ++filterRequest;
  table.inert = true;
  try {
    const loaded = await refreshView("logistica", options);
    if (!loaded && request === filterRequest && logisticsPage) renderLogistics();
  } finally {
    if (request === filterRequest) table.inert = false;
  }
}

export function bindLogisticsEvents() {
  for (const id of [
    "logistics-date-start-filter",
    "logistics-date-end-filter",
    "logistics-stage-filter",
  ]) {
    qs("#" + id).addEventListener("change", () => filterLogistics());
  }
  qs("#logistics-prev").addEventListener("click", () =>
    filterLogistics(Math.max(0, logisticsPage.offset - 50)),
  );
  qs("#logistics-next").addEventListener("click", () => filterLogistics(logisticsPage.offset + 50));
  qs("#clear-logistics-filter").addEventListener("click", () => {
    qs("#logistics-date-start-filter").value = "";
    qs("#logistics-date-end-filter").value = "";
    qs("#logistics-stage-filter").value = "";
    filterLogistics();
  });
  qs("#logistics-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-logistics-action]");
    if (button) changeDelivery(button.dataset.logisticsAction, "deliveryStatus", button.dataset.stage);
  });
  qs("#logistics-table").addEventListener("change", (event) => {
    const field = event.target.closest("[data-logistics-field]");
    if (field) changeDelivery(field.dataset.logisticsField, field.dataset.field, field.value);
  });
}
