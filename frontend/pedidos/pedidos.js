import { orderItems, orderStockDate } from "./regras.js";
import { deletePreparedOrder } from "./edicao.js";
import { cleanDriverName } from "../configuracoes/regras.js";
import { renderInvoiceDestinationsSummary } from "../estoque/distribuicao.js";
import { assertStockDateUnlocked } from "../estoque/guards.js";
import { normalizeLocation } from "../estoque/regras.js";
import { orderFinancialStatus, orderHasFinancialPayment } from "../financeiro/regras.js";
import { getLoggedUser } from "../shared/session.js";
import { startEditOrder } from "./formulario.js";
import { qs, showToast, statusClass } from "../shared/dom.js";
import { saveStateToCloudNow, saveAndConfirm, refreshView, orderPage } from "../shared/sync.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatDocument,
  formatQty,
  formatTimeBR,
  money,
  normalizeSearch,
  refreshToday,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

export const invoiceOrderFilter = {
  orderIds: [],
  entryId: "",
};

export function orderItemsHtml(order) {
  return orderItems(order)
    .map((item) => `${escapeHtml(item.product || "-")} <small>${formatQty(item.qty)}</small>`)
    .join("<br>");
}

export function orderOptions(offset = 0) {
  if (invoiceOrderFilter.entryId) return { complete: true };
  return {
    offset,
    filters: {
      inicio: qs("#orders-date-start-filter").value,
      fim: qs("#orders-date-end-filter").value,
      status: qs("#orders-finance-filter").value,
      cliente: qs("#orders-customer-filter").value.trim(),
    },
  };
}
let pageTimer;
function requestOrders(offset = 0, delay = 0) {
  clearTimeout(pageTimer);
  if (!orderPage) return renderOrders();
  pageTimer = setTimeout(() => refreshView("pedidos", orderOptions(offset)), delay);
}
export function renderOrders() {
  const pager = qs("#orders-pagination");
  if (pager) {
    pager.hidden = !orderPage;
    if (orderPage) {
      qs("#orders-prev").disabled = orderPage.offset === 0;
      qs("#orders-next").disabled = !orderPage.more;
      qs("#orders-page").textContent = "Página " + (1 + orderPage.offset / 50);
    }
  }
  renderInvoiceDestinationsSummary();
  const filterStartDate = qs("#orders-date-start-filter")?.value || "";
  const filterEndDate = qs("#orders-date-end-filter")?.value || "";
  const filterCustomer = normalizeSearch(qs("#orders-customer-filter")?.value || "");
  const filterCustomerDoc = cleanDocument(qs("#orders-customer-filter")?.value || "");
  const filterFinance = qs("#orders-finance-filter")?.value || "";
  const orders = state.orders.filter((order) => {
    const dateMatches =
      (!filterStartDate || order.date >= filterStartDate) &&
      (!filterEndDate || order.date <= filterEndDate);
    const customerText = normalizeSearch(
      [order.customer, order.customerDoc, formatDocument(order.customerDoc)].join(" "),
    );
    const customerMatches =
      !filterCustomer ||
      customerText.includes(filterCustomer) ||
      (filterCustomerDoc && cleanDocument(order.customerDoc).includes(filterCustomerDoc));
    const financeMatches = !filterFinance || orderFinancialStatus(order) === filterFinance;
    const invoiceMatches = !invoiceOrderFilter.entryId || invoiceOrderFilter.orderIds.includes(order.id);
    return dateMatches && customerMatches && financeMatches && invoiceMatches;
  });
  qs("#orders-count").textContent = `${orders.length} pedidos`;
  qs("#orders-value-total").textContent = money.format(
    orders.reduce((sum, order) => sum + Number(order.value || 0), 0),
  );
  qs("#orders-table").innerHTML = orders
    .map(
      (order) => `
    <tr>
      <td><strong>${escapeHtml(order.id)}</strong></td>
      <td>${escapeHtml(order.date.split("-").reverse().join("/"))}</td>
      <td>${escapeHtml(order.customer)}</td>
      <td>${orderItemsHtml(order)}</td>
      <td>${escapeHtml(order.salesperson || "Nao informado")}</td>
      <td>${escapeHtml(order.sellerName || "Nao informado")}</td>
      <td class="right">${money.format(order.value)}</td>
      <td><span class="status ${statusClass(orderFinancialStatus(order))}">${escapeHtml(orderFinancialStatus(order))}</span></td>
      <td class="right">
        <div class="order-actions">
          ${
            orderHasFinancialPayment(order.id)
              ? `<button class="print-btn" type="button" disabled title="Pedido bloqueado porque possui baixa financeira">Bloqueado</button>`
              : `<button class="print-btn" type="button" data-edit-order="${escapeAttr(order.id)}">Editar</button>`
          }
          <button class="print-btn" type="button" data-print-order="${escapeAttr(order.id)}">Imprimir</button>
        </div>
      </td>
    </tr>
  `,
    )
    .join("");
}

function formatOrderPrintDateTime(order) {
  const date = formatDateBR(order?.date || today);
  const time = formatTimeBR(order?.issuedAt || order?.createdAt || order?.updatedAt || "");
  return time ? `${date} ${time}` : date;
}

export async function deleteOrder(orderId, reasonValue = "") {
  const reason = String(reasonValue || "").trim();
  if (!reason) {
    showToast("Informe a observacao da exclusão.");
    return;
  }
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  if (orderHasFinancialPayment(order.id)) {
    showToast("Nao e possivel excluir: pedido possui baixa financeira registrada.");
    return;
  }
  if (
    order.stockPosted &&
    !order.directLoad &&
    !assertStockDateUnlocked(
      orderStockDate(order),
      "excluir este pedido entregando devolucao ao estoque",
    )
  ) {
    return;
  }
  if (!window.confirm(`Excluir o pedido ${orderId}? Esta acao ficara registrada.`)) return;

  const result = deletePreparedOrder(orderId, reason, getLoggedUser()?.name || "Operador do sistema");
  if (!result.ok) {
    showToast(
      result.reason === "financial"
        ? "Nao e possivel excluir: pedido possui baixa financeira registrada."
        : "Nao foi possivel excluir o pedido.",
    );
    return;
  }
  if (!(await saveAndConfirm())) return false;
  renderAll();
  showToast("Pedido excluído e registrado no historico.");
}

function orderPrintHtml(order) {
  const date = formatOrderPrintDateTime(order);
  const logoSrc = new URL("./logo-nova.jpeg", window.location.href).href;
  const printItems = orderItems(order);
  const itemsRows = printItems
    .map(
      (item) => `
    <tr>
      <td>${escapeHtml(item.product || "-")}</td>
      <td class="right">${formatQty(item.qty)}</td>
      <td class="right">${money.format(Number(item.price || 0))}</td>
      <td class="right">${money.format(Number(item.value || 0))}</td>
    </tr>
  `,
    )
    .join("");
  return `
    <!doctype html>
    <html lang="pt-BR">
      <head>
        <meta charset="utf-8">
        <title>Pedido ${escapeHtml(order.id)}</title>
        <style>
          @page { size: A4 portrait; margin: 8mm; }
          body { font-family: Arial, sans-serif; color: #17211b; margin: 0; text-transform: uppercase; }
          .receipt { width: 100%; max-height: 132mm; }
          .head { display: grid; justify-items: center; text-align: center; gap: 2px; border-bottom: 2px solid #17211b; padding-bottom: 4px; margin-bottom: 6px; }
          .print-logo { width: 125px; height: 74px; object-fit: contain; }
          .order-title { font-size: 12px; font-weight: 800; }
          .box { border: 1px solid #dce4dc; border-radius: 6px; padding: 6px; margin-bottom: 6px; font-size: 11px; }
          table { width: 100%; border-collapse: collapse; margin-top: 4px; font-size: 11px; }
          th, td { border-bottom: 1px solid #dce4dc; padding: 5px; text-align: left; }
          .right { text-align: right; }
          .total { font-size: 14px; font-weight: 700; margin: 6px 0 0; }
          .signatures { display: grid; grid-template-columns: 1fr; width: 72%; max-width: 430px; margin: 34px auto 0; font-size: 12px; }
          .line { border-top: 1px solid #17211b; padding-top: 8px; text-align: center; }
          @media print { button { display: none; } }
        </style>
      </head>
      <body>
        <button id="print-now">Imprimir agora</button>
        <div class="receipt">
          <div class="head">
            <img class="print-logo" src="${escapeAttr(logoSrc)}" alt="Cimento & Cia">
            <div class="order-title">Pedido de venda ${escapeHtml(order.id)} | Data: ${escapeHtml(date)}</div>
          </div>
          <section class="box">
            <strong>Cliente</strong><br>
            ${escapeHtml(order.customer)}<br>
            CPF/CNPJ: ${escapeHtml(formatDocument(order.customerDoc))}<br>
            Endereco: ${escapeHtml(order.address || "-")}<br>
            Telefone: ${escapeHtml(order.phone || "-")}
          </section>
          <section class="box">
            <strong>Itens do pedido</strong>
            <table>
              <thead>
                <tr><th>Produto</th><th class="right">Qtd.</th><th class="right">Unit.</th><th class="right">Total</th></tr>
              </thead>
              <tbody>
                ${itemsRows}
              </tbody>
            </table>
            <p class="right total">Total: ${money.format(order.value)}</p>
          </section>
          <section class="box">
            <strong>Informações internas</strong><br>
            Vendedor: ${escapeHtml(order.salesperson || "Nao informado")}<br>
            Motorista: ${escapeHtml(cleanDriverName(order.driver) || "Nao informado")}<br>
            Unidade do estoque: ${escapeHtml(order.directLoad ? "Carga direta vinculada a NF" : normalizeLocation(order.stockLocation))}<br>
            Forma de pagamento: ${escapeHtml(order.payment || "-")}${order.paymentTerm ? ` - Prazo ${escapeHtml(order.paymentTerm)}` : ""}<br>
            NF vinculada: ${escapeHtml(order.sourceInvoice || "-")}<br>
            Observação: ${escapeHtml(order.observation || "-")}
          </section>
          <div class="signatures">
            <div class="line">Assinatura do cliente</div>
          </div>
        </div>

      </body>
    </html>
  `;
}

async function printOrder(orderId) {
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  const printWindow = window.open("", "_blank", "width=900,height=700");
  if (!printWindow) {
    showToast("Libere pop-ups para imprimir o pedido.");
    return;
  }
  if (!order.issuedAt) {
    order.issuedAt = new Date().toISOString();
    if (!(await saveAndConfirm())) {
      printWindow.close();
      return;
    }
  } else if (!(await saveStateToCloudNow())) {
    printWindow.close();
    return;
  }
  if (printWindow.closed) return;
  printWindow.document.open();
  printWindow.document.write(orderPrintHtml(order));
  printWindow.document.getElementById("print-now")?.addEventListener("click", () => printWindow.print());
  printWindow.addEventListener(
    "load",
    () =>
      setTimeout(() => {
        if (!printWindow.closed) printWindow.print();
      }, 250),
    { once: true },
  );
  printWindow.document.close();
}

export function initializeOrderDateFilters() {
  refreshToday();
  const startInput = qs("#orders-date-start-filter");
  const endInput = qs("#orders-date-end-filter");
  if (startInput && !startInput.value) startInput.value = today;
  if (endInput && !endInput.value) endInput.value = today;
}

export function bindOrderEvents() {
  qs("#orders-prev")?.addEventListener("click", () => requestOrders(Math.max(0, orderPage.offset - 50)));
  qs("#orders-next")?.addEventListener("click", () => requestOrders(orderPage.offset + 50));
  qs("#orders-date-start-filter").addEventListener("input", () => requestOrders(0, 280));
  qs("#orders-date-end-filter").addEventListener("input", () => requestOrders(0, 280));
  qs("#orders-customer-filter").addEventListener("input", () => requestOrders(0, 280));
  qs("#orders-finance-filter").addEventListener("change", () => requestOrders());
  qs("#clear-orders-filter").addEventListener("click", () => {
    invoiceOrderFilter.orderIds = [];
    invoiceOrderFilter.entryId = "";
    qs("#orders-date-start-filter").value = "";
    qs("#orders-date-end-filter").value = "";
    qs("#orders-customer-filter").value = "";
    qs("#orders-finance-filter").value = "";
    requestOrders();
  });
  qs("#orders-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-print-order]");
    if (button) {
      printOrder(button.dataset.printOrder);
      return;
    }
    const editButton = event.target.closest("[data-edit-order]");
    if (editButton) {
      const id = editButton.dataset.editOrder;
      if (!orderPage || (await refreshView("pedidos", { complete: true }))) startEditOrder(id);
      return;
    }
  });
}
