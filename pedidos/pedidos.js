import { customerCityText, destinationCity } from "../clientes/clientes.js";
import { cleanDriverName } from "../configuracoes/configuracoes.js";
import {
  renderInvoiceDestinationsSummary,
  updateInvoiceDistributionStatus,
} from "../estoque/distribuicao.js";
import {
  changeOrderItemsStock,
  normalizeLocation,
} from "../estoque/estoque.js";
import {
  orderFinancialStatus,
  orderHasFinancialPayment,
} from "../financeiro/financeiro.js";
import { getLoggedUser } from "../login/login.js";
import {
  saleExtraItemDrafts,
  startEditOrder,
  syncSaleExtraItemDrafts,
} from "./formulario.js";
import { qs, showToast, statusClass } from "../shared/dom.js";
import { saveState, saveStateToCloudNow } from "../shared/firebase.js";
import {
  cleanDocument,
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
import { state } from "../shared/state.js";

export const invoiceOrderFilter = {
  orderIds: [],
  entryId: "",
};

export function orderItems(order) {
  if (Array.isArray(order?.items) && order.items.length) return order.items;
  if (Array.isArray(order?.directLoadItems) && order.directLoadItems.length) {
    return order.directLoadItems.map((item) => ({
      productId: item.productId || "",
      product: item.product,
      qty: Number(item.qty || 0),
      price: Number(item.price || 0),
      value: Number(item.value || 0),
      stockLocation: order.stockLocation || "",
    }));
  }
  return [
    {
      productId: order?.productId || "",
      product: order?.product || "",
      qty: Number(order?.qty || 0),
      price: Number(order?.price || 0),
      value: Number(order?.value || 0),
      stockLocation: order?.stockLocation || "",
    },
  ];
}

export function orderItemsHtml(order) {
  return orderItems(order)
    .map(
      (item) =>
        `${escapeHtml(item.product || "-")} <small>${formatQty(item.qty)}</small>`,
    )
    .join("<br>");
}

export function buildStandardOrderItems(
  mainProduct,
  mainQty,
  mainPrice,
  stockLocation,
) {
  syncSaleExtraItemDrafts();
  const items = [
    {
      productId: mainProduct.id,
      product: mainProduct.product,
      qty: Number(mainQty || 0),
      price: Number(mainPrice || 0),
      stockLocation,
    },
  ];
  saleExtraItemDrafts.forEach((draft) => {
    const product = state.stock.find((item) => item.id === draft.productId);
    if (!product) return;
    items.push({
      productId: product.id,
      product: product.product,
      qty: Number(draft.qty || 0),
      price: Number(draft.price || 0),
      stockLocation,
    });
  });
  return items.map((item) => ({
    ...item,
    value: Number(item.qty || 0) * Number(item.price || 0),
  }));
}

export function renderOrders() {
  renderInvoiceDestinationsSummary();
  const filterStartDate = qs("#orders-date-start-filter")?.value || "";
  const filterEndDate = qs("#orders-date-end-filter")?.value || "";
  const filterCustomer = normalizeSearch(
    qs("#orders-customer-filter")?.value || "",
  );
  const filterCustomerDoc = cleanDocument(
    qs("#orders-customer-filter")?.value || "",
  );
  const filterFinance = qs("#orders-finance-filter")?.value || "";
  const orders = state.orders.filter((order) => {
    const dateMatches =
      (!filterStartDate || order.date >= filterStartDate) &&
      (!filterEndDate || order.date <= filterEndDate);
    const customerText = normalizeSearch(
      [
        order.customer,
        order.customerDoc,
        formatDocument(order.customerDoc),
      ].join(" "),
    );
    const customerMatches =
      !filterCustomer ||
      customerText.includes(filterCustomer) ||
      (filterCustomerDoc &&
        cleanDocument(order.customerDoc).includes(filterCustomerDoc));
    const financeMatches =
      !filterFinance || orderFinancialStatus(order) === filterFinance;
    const invoiceMatches =
      !invoiceOrderFilter.entryId ||
      invoiceOrderFilter.orderIds.includes(order.id);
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
      <td><strong>${order.id}</strong></td>
      <td>${order.date.split("-").reverse().join("/")}</td>
      <td>${order.customer}</td>
      <td>${orderItemsHtml(order)}</td>
      <td>${order.salesperson || "Nao informado"}</td>
      <td>${order.sellerName || "Nao informado"}</td>
      <td class="right">${money.format(order.value)}</td>
      <td><span class="status ${statusClass(orderFinancialStatus(order))}">${orderFinancialStatus(order)}</span></td>
      <td class="right">
        <div class="order-actions">
          ${
            orderHasFinancialPayment(order.id)
              ? `<button class="print-btn" type="button" disabled title="Pedido bloqueado porque possui baixa financeira">Bloqueado</button>`
              : `<button class="print-btn" type="button" data-edit-order="${order.id}">Editar</button>`
          }
          <button class="print-btn" type="button" data-print-order="${order.id}">Imprimir</button>
        </div>
      </td>
    </tr>
  `,
    )
    .join("");
}

function formatOrderPrintDateTime(order) {
  const date = formatDateBR(order?.date || today);
  const time = formatTimeBR(
    order?.issuedAt || order?.createdAt || order?.updatedAt || "",
  );
  return time ? `${date} ${time}` : date;
}

export function orderStockDate(order) {
  return order?.deliveryForecast || order?.date || today;
}

function customerFromOrder(order) {
  const cleanDoc = cleanDocument(order.customerDoc || order.document || "");
  if (cleanDoc) {
    const byDocument = state.customers.find(
      (customer) => cleanDocument(customer.document) === cleanDoc,
    );
    if (byDocument) return byDocument;
  }
  const orderName = normalizeSearch(order.customer || "");
  return (
    state.customers.find(
      (customer) => normalizeSearch(customer.name || "") === orderName,
    ) || null
  );
}

export function cityFromOrder(order) {
  const customer = customerFromOrder(order);
  const customerCity = customer ? customerCityText(customer) : "";
  if (customerCity) return customerCity;
  const city = destinationCity(customer, order.address || "");
  return city && city !== "-"
    ? city.replace(/\s*\/\s*[A-Z]{2}$/i, "")
    : "NAO INFORMADO";
}

export function nextOrderId(prefix = "PV") {
  const usedOrderIds = state.orders.map((order) => order.id).filter(Boolean);
  const deletedOrderIds = (state.deletedOrders || [])
    .map((record) => record.orderId || record.id)
    .filter(Boolean);
  const reusableId = (state.reusableOrderIds || [])
    .filter((id) =>
      String(id || "")
        .toUpperCase()
        .startsWith(`${prefix.toUpperCase()}-`),
    )
    .filter((id) => !usedOrderIds.includes(id))
    .filter((id) => !deletedOrderIds.includes(id))
    .sort(
      (a, b) =>
        Number(String(a).split("-").pop()) - Number(String(b).split("-").pop()),
    )[0];
  if (reusableId) return reusableId;
  const orderIdsForSequence = [...usedOrderIds, ...deletedOrderIds];
  const maxNumber = orderIdsForSequence.reduce((max, orderId) => {
    const id = String(orderId || "");
    if (!/^PVN?-\d+$/i.test(id)) return max;
    const number = Number(id.split("-").pop());
    return Number.isFinite(number) ? Math.max(max, number) : max;
  }, 0);
  return `${prefix}-${String(maxNumber + 1).padStart(2, "0")}`;
}

export function deleteOrder(orderId, reasonValue = "") {
  const reason = String(reasonValue || "").trim();
  if (!reason) {
    showToast("Informe a observacao da exclusão.");
    return;
  }
  const orderIndex = state.orders.findIndex((item) => item.id === orderId);
  if (orderIndex < 0) return;
  const order = state.orders[orderIndex];
  if (
    !window.confirm(`Excluir o pedido ${orderId}? Esta acao ficara registrada.`)
  )
    return;

  if (order.stockPosted && !order.directLoad) {
    changeOrderItemsStock(order, 1, "Exclusao de pedido");
    order.stockPosted = false;
  }

  state.deletedOrders.unshift({
    id: `EXC-${Date.now()}`,
    orderId: order.id,
    orderDate: order.date,
    customer: order.customer,
    value: Number(order.value || 0),
    reason,
    deletedAt: new Date().toISOString(),
    deletedBy: getLoggedUser()?.name || "Operador do sistema",
    order: { ...order },
  });
  state.orders.splice(orderIndex, 1);
  state.stockEntries.forEach((entry) => {
    if (Array.isArray(entry.allocations)) {
      entry.allocations = entry.allocations.filter(
        (allocation) => allocation.orderId !== orderId,
      );
      const firstOrderAllocation = entry.allocations.find(
        (allocation) => allocation.type === "order",
      );
      if (entry.generatedOrderId === orderId)
        entry.generatedOrderId = firstOrderAllocation?.orderId || "";
      if (entry.linkedOrderId === orderId)
        entry.linkedOrderId = firstOrderAllocation?.orderId || "";
      if (
        entry.sourceEntryId === order.sourceEntryId ||
        entry.id === order.sourceEntryId
      ) {
        updateInvoiceDistributionStatus(entry);
      }
    }
    if (entry.generatedOrderId === orderId) entry.generatedOrderId = "";
    if (entry.linkedOrderId === orderId) entry.linkedOrderId = "";
  });
  state.notes.forEach((note) => {
    if (Array.isArray(note.linkedOrderIds)) {
      note.linkedOrderIds = note.linkedOrderIds.filter((id) => id !== orderId);
    }
    if (note.linkedOrderId === orderId) {
      note.linkedOrderId = note.linkedOrderIds?.[0] || "";
    }
  });
  state.receivables = state.receivables.filter(
    (item) => item.origin !== orderId,
  );
  saveState();
  saveStateToCloudNow();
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
        <title>Pedido ${order.id}</title>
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
        <button onclick="window.print()">Imprimir agora</button>
        <div class="receipt">
          <div class="head">
            <img class="print-logo" src="${logoSrc}" alt="Cimento & Cia">
            <div class="order-title">Pedido de venda ${order.id} | Data: ${date}</div>
          </div>
          <section class="box">
            <strong>Cliente</strong><br>
            ${order.customer}<br>
            CPF/CNPJ: ${formatDocument(order.customerDoc)}<br>
            Endereco: ${order.address || "-"}<br>
            Telefone: ${order.phone || "-"}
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
            Vendedor: ${order.salesperson || "Nao informado"}<br>
            Motorista: ${cleanDriverName(order.driver) || "Nao informado"}<br>
            Unidade do estoque: ${order.directLoad ? "Carga direta vinculada a NF" : normalizeLocation(order.stockLocation)}<br>
            Forma de pagamento: ${order.payment || "-"}${order.paymentTerm ? ` - Prazo ${order.paymentTerm}` : ""}<br>
            NF vinculada: ${order.sourceInvoice || "-"}<br>
            Observação: ${order.observation || "-"}
          </section>
          <div class="signatures">
            <div class="line">Assinatura do cliente</div>
          </div>
        </div>
        <script>window.addEventListener("load", () => setTimeout(() => window.print(), 250));</script>
      </body>
    </html>
  `;
}

function printOrder(orderId) {
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  if (!order.issuedAt) {
    order.issuedAt = new Date().toISOString();
    saveState();
  }
  const printWindow = window.open("", "_blank", "width=900,height=700");
  if (!printWindow) {
    showToast("Libere pop-ups para imprimir o pedido.");
    return;
  }
  printWindow.document.open();
  printWindow.document.write(orderPrintHtml(order));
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
  qs("#orders-date-start-filter").addEventListener("input", renderOrders);
  qs("#orders-date-end-filter").addEventListener("input", renderOrders);
  qs("#orders-customer-filter").addEventListener("input", renderOrders);
  qs("#orders-finance-filter").addEventListener("change", renderOrders);
  qs("#clear-orders-filter").addEventListener("click", () => {
    invoiceOrderFilter.orderIds = [];
    invoiceOrderFilter.entryId = "";
    qs("#orders-date-start-filter").value = "";
    qs("#orders-date-end-filter").value = "";
    qs("#orders-customer-filter").value = "";
    qs("#orders-finance-filter").value = "";
    renderOrders();
  });
  qs("#orders-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-print-order]");
    if (button) {
      printOrder(button.dataset.printOrder);
      return;
    }
    const editButton = event.target.closest("[data-edit-order]");
    if (editButton) {
      startEditOrder(editButton.dataset.editOrder);
      return;
    }
  });
}
