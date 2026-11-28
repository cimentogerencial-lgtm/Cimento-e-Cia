import { getLoggedUser } from "../login/login.js";
import { startEditOrder } from "../pedidos/formulario.js";
import { qs, showToast, statusClass } from "../shared/dom.js";
import { saveState } from "../shared/firebase.js";
import {
  escapeAttr,
  escapeHtml,
  makeId,
  money,
  normalizeSearch,
  parseMoneyInput,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { renderPaymentMethods } from "../shared/payments.js";
import { state } from "../shared/state.js";

const financePageSize = 50;

let financeCurrentPage = 1;

export function renderFinancialAccounts() {
  const accountsCount = qs("#financial-accounts-count");
  if (accountsCount)
    accountsCount.textContent = `${state.financialAccounts.length} contas`;
  const accountsTable = qs("#financial-accounts-table");
  if (accountsTable) {
    accountsTable.innerHTML = state.financialAccounts
      .map(
        (account) => `
      <tr>
        <td>${account.name}</td>
        <td class="right">${money.format(account.balance || 0)}</td>
      </tr>
    `,
      )
      .join("");
  }
  qs("#accounts-settings-count").textContent =
    `${state.financialAccounts.length} contas`;
  qs("#accounts-settings-table").innerHTML = state.financialAccounts
    .map(
      (account) => `
    <tr>
      <td><input class="settings-input" data-account-name="${account.id}" value="${escapeAttr(account.name)}" /></td>
      <td class="right">${money.format(account.balance || 0)}</td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-account="${account.id}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-account="${account.id}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
}

export function orderFinancialStatus(order) {
  const receivables = state.receivables.filter(
    (item) => item.origin === order.id,
  );
  if (!receivables.length) return order.status || "Aberto";
  if (
    receivables.every(
      (item) => item.status === "Recebido" || receivableBalance(item) <= 0,
    )
  )
    return "Recebido";
  if (
    receivables.some(
      (item) => Number(item.paidValue || 0) > 0 || item.status === "Parcial",
    )
  )
    return "Parcial";
  return "Aberto";
}

export function orderHasFinancialPayment(orderId) {
  return state.receivables.some(
    (item) =>
      item.origin === orderId &&
      (Number(item.paidValue || 0) > 0 ||
        ["Parcial", "Recebido"].includes(item.status)),
  );
}

function addDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function paymentDueDays(paymentName) {
  const numbers =
    String(paymentName || "")
      .match(/\d+/g)
      ?.map(Number)
      .filter((day) => day >= 0) || [];
  if (numbers.length) return numbers;
  return [0];
}

export function receivableBalance(receivable) {
  return Math.max(
    0,
    Number(receivable.value || 0) - Number(receivable.paidValue || 0),
  );
}

export function buildReceivablesForOrder(order) {
  const dueDays = paymentDueDays(order.paymentTerm || order.payment);
  const installments = dueDays.length;
  const cents = Math.round(Number(order.value || 0) * 100);
  const baseCents = Math.floor(cents / installments);
  let usedCents = 0;

  return dueDays.map((days, index) => {
    const installmentCents =
      index === installments - 1 ? cents - usedCents : baseCents;
    usedCents += installmentCents;
    return {
      id: `${order.id}-P${index + 1}`,
      due: addDays(order.date || today, days),
      customer: order.customer,
      origin: order.id,
      installment: `${index + 1}/${installments}`,
      value: installmentCents / 100,
      paidValue: 0,
      status: "Aberto",
      payment: order.payment,
      salesperson: order.salesperson || "Nao informado",
      billingStatus: "Nao faturado",
      accountId: "",
      paymentDate: "",
      receivedBy: "",
      cancelledBy: "",
      cancelledAt: "",
      updatedAt: new Date().toISOString(),
    };
  });
}

export function replaceOpenReceivablesForOrder(order) {
  const existing = state.receivables.filter((item) => item.origin === order.id);
  const paidTotal = existing.reduce(
    (sum, item) => sum + Number(item.paidValue || 0),
    0,
  );
  const lastPaymentDate =
    existing.find((item) => item.paymentDate)?.paymentDate || "";
  const lastReceivedBy =
    existing.find((item) => item.receivedBy)?.receivedBy || "";
  const billingStatus =
    existing.find((item) => item.billingStatus)?.billingStatus ||
    "Nao faturado";

  state.receivables = state.receivables.filter(
    (item) => item.origin !== order.id,
  );

  let remainingPaid = paidTotal;
  const rebuilt = buildReceivablesForOrder(order).map((item) => {
    const value = Number(item.value || 0);
    const paidValue = Math.min(value, Math.max(0, remainingPaid));
    remainingPaid -= paidValue;

    return {
      ...item,
      billingStatus,
      paidValue,
      paymentDate: paidValue > 0 ? lastPaymentDate || today : "",
      receivedBy: paidValue > 0 ? lastReceivedBy : "",
      updatedAt: new Date().toISOString(),
      status:
        paidValue >= value - 0.01 && value > 0
          ? "Recebido"
          : paidValue > 0
            ? "Parcial"
            : "Aberto",
    };
  });

  state.receivables.unshift(...rebuilt);
}

export function renderReceivables() {
  const clientFilter = normalizeSearch(
    qs("#finance-filter-client")?.value || "",
  );
  const orderFilter = normalizeSearch(qs("#finance-filter-order")?.value || "");
  const dueDate = qs("#finance-filter-due")?.value || "";
  const valueFilter = parseMoneyInput(qs("#finance-filter-value")?.value || "");
  const sellerFilter = normalizeSearch(
    qs("#finance-filter-seller")?.value || "",
  );
  const paymentFilter = normalizeSearch(
    qs("#finance-filter-payment")?.value || "",
  );
  const statusFilter = qs("#finance-filter-status")?.value || "";
  const receivables = state.receivables
    .filter((item) => {
      const value = Number(item.value || 0);
      const clientMatches =
        !clientFilter || normalizeSearch(item.customer).includes(clientFilter);
      const orderMatches =
        !orderFilter || normalizeSearch(item.origin).includes(orderFilter);
      const dueMatches = !dueDate || item.due === dueDate;
      const valueMatches =
        !valueFilter || Math.abs(value - valueFilter) <= 0.009;
      const sellerMatches =
        !sellerFilter ||
        normalizeSearch(item.salesperson).includes(sellerFilter);
      const paymentMatches =
        !paymentFilter || normalizeSearch(item.payment).includes(paymentFilter);
      const statusMatches = !statusFilter || item.status === statusFilter;
      return (
        clientMatches &&
        orderMatches &&
        dueMatches &&
        valueMatches &&
        sellerMatches &&
        paymentMatches &&
        statusMatches
      );
    })
    .sort((a, b) => String(a.due || "").localeCompare(String(b.due || "")));
  const receivablesCount = qs("#receivables-count");
  if (receivablesCount)
    receivablesCount.textContent = `${receivables.length} recebimentos`;
  const valueTotal = receivables.reduce(
    (sum, item) => sum + Number(item.value || 0),
    0,
  );
  const paidTotal = receivables.reduce(
    (sum, item) => sum + Number(item.paidValue || 0),
    0,
  );
  const balanceTotal = receivables.reduce(
    (sum, item) => sum + receivableBalance(item),
    0,
  );
  const overdueTotal = receivables.reduce((sum, item) => {
    const balance = receivableBalance(item);
    return balance > 0 && item.due && item.due < today ? sum + balance : sum;
  }, 0);
  const totalPages = Math.max(
    1,
    Math.ceil(receivables.length / financePageSize),
  );
  financeCurrentPage = Math.min(Math.max(1, financeCurrentPage), totalPages);
  const pageStart = (financeCurrentPage - 1) * financePageSize;
  const pageRows = receivables.slice(pageStart, pageStart + financePageSize);
  const pageEnd = receivables.length ? pageStart + pageRows.length : 0;
  qs("#finance-value-total").textContent = money.format(valueTotal);
  qs("#finance-paid-total").textContent = money.format(paidTotal);
  qs("#finance-balance-total").textContent = money.format(balanceTotal);
  qs("#finance-open").textContent = money.format(balanceTotal);
  qs("#finance-overdue").textContent = money.format(overdueTotal);
  const pageInfo = qs("#finance-page-info");
  if (pageInfo)
    pageInfo.textContent = receivables.length
      ? `${pageStart + 1} - ${pageEnd} de ${receivables.length} recebimentos`
      : "0 recebimentos";
  const pageLabel = qs("#finance-page-label");
  if (pageLabel)
    pageLabel.textContent = `Pagina ${financeCurrentPage} de ${totalPages}`;
  const prevButton = qs("#finance-prev-page");
  if (prevButton) prevButton.disabled = financeCurrentPage <= 1;
  const nextButton = qs("#finance-next-page");
  if (nextButton) nextButton.disabled = financeCurrentPage >= totalPages;
  qs("#receivables-table").innerHTML =
    pageRows
      .map((item) => {
        const paidValue = Number(item.paidValue || 0);
        const balance = receivableBalance(item);
        const isSettled = item.status === "Recebido";

        return `
    <tr>
      <td>${item.due.split("-").reverse().join("/")}</td>
      <td>
        <div class="finance-order-control">
          <strong>${item.origin}</strong>
          <span class="muted">${item.installment || ""}</span>
          <button class="print-btn" type="button" data-finance-order="${item.origin}">Abrir</button>
        </div>
      </td>
      <td class="finance-customer-name" title="${escapeAttr(item.customer)}"><span>${escapeHtml(item.customer)}</span></td>
      <td>
        <select class="table-select" data-receivable-payment="${item.id}" data-current="${escapeAttr(item.payment || "")}" ${isSettled ? "disabled" : ""}></select>
      </td>
      <td class="right">${money.format(item.value)}</td>
      <td class="right">${money.format(paidValue)}</td>
      <td>
        ${item.paymentDate ? item.paymentDate.split("-").reverse().join("/") : "-"}
        ${item.receivedBy ? `<small class="finance-paid-by" title="Baixado por ${escapeAttr(item.receivedBy)}">Por: ${escapeHtml(item.receivedBy)}</small>` : ""}
      </td>
      <td class="right"><strong>${money.format(balance)}</strong></td>
      <td><span class="status ${statusClass(item.status)}">${item.status}</span></td>
      <td class="right">
        <div class="finance-pay-control">
          ${
            !isSettled
              ? `
              <input type="text" inputmode="decimal" placeholder="${balance.toFixed(2)}" data-partial-pay="${item.id}" />
              <input type="date" value="${item.paymentDate || today}" data-payment-date="${item.id}" />
              <button class="stage-btn" type="button" data-receivable-pay="${item.id}">Baixar</button>
            `
              : ""
          }
          ${paidValue > 0 ? `<button class="danger-btn" type="button" data-receivable-cancel="${item.id}">Cancelar</button>` : ""}
        </div>
      </td>
    </tr>
  `;
      })
      .join("") ||
    `
    <tr>
      <td colspan="10" class="center muted">Nenhum recebimento encontrado para os filtros selecionados.</td>
    </tr>
  `;
  renderPaymentMethods();
}

function receiveAccount(receivable, amount = receivable.value) {
  receivable.accountId =
    receivable.accountId || state.financialAccounts[0]?.id || "";
  if (!receivable.accountId) return false;
  const account = state.financialAccounts.find(
    (item) => item.id === receivable.accountId,
  );
  if (!account) return false;
  account.balance = Number(account.balance || 0) + Number(amount || 0);
  account.updatedAt = new Date().toISOString();
  return true;
}

function cancelReceivablePayment(receivableId) {
  const receivable = state.receivables.find((item) => item.id === receivableId);
  if (!receivable || Number(receivable.paidValue || 0) <= 0) return;
  const paidValue = Number(receivable.paidValue || 0);
  if (receivable.accountId) {
    const account = state.financialAccounts.find(
      (item) => item.id === receivable.accountId,
    );
    if (account) {
      account.balance = Number(account.balance || 0) - paidValue;
      account.updatedAt = new Date().toISOString();
    }
  }
  receivable.paidValue = 0;
  receivable.paymentDate = "";
  receivable.status = "Aberto";
  receivable.cancelledBy =
    getLoggedUser()?.name || getLoggedUser()?.user || "Usuario nao informado";
  receivable.cancelledAt = new Date().toISOString();
  receivable.receivedBy = "";
  receivable.updatedAt = new Date().toISOString();
  const order = state.orders.find((item) => item.id === receivable.origin);
  if (order) order.status = "Aberto";
  saveState();
  renderAll();
  showToast("Recebimento cancelado.");
}

function receiveReceivableValue(receivable, amount, paymentDate = today) {
  const balance = receivableBalance(receivable);
  const payAmount = Math.min(balance, Number(amount || 0));
  if (payAmount <= 0) return false;
  if (!receiveAccount(receivable, payAmount)) return false;
  receivable.paidValue = Number(receivable.paidValue || 0) + payAmount;
  receivable.paymentDate = paymentDate || today;
  receivable.status =
    receivableBalance(receivable) <= 0.009 ? "Recebido" : "Parcial";
  receivable.receivedBy =
    getLoggedUser()?.name || getLoggedUser()?.user || "Usuario nao informado";
  receivable.cancelledBy = "";
  receivable.cancelledAt = "";
  receivable.updatedAt = new Date().toISOString();
  return true;
}

function updateReceivableField(receivableId, field, value) {
  const receivable = state.receivables.find((item) => item.id === receivableId);
  if (
    !receivable ||
    (receivable.status === "Recebido" && field !== "billingStatus")
  )
    return;
  receivable[field] = value;
  receivable.updatedAt = new Date().toISOString();
  const order = state.orders.find((item) => item.id === receivable.origin);
  if (order && field === "payment") order.payment = value;
  saveState();
  renderAll();
}

function payReceivable(receivableId, requestedAmount = 0, paymentDate = today) {
  const receivable = state.receivables.find((item) => item.id === receivableId);
  if (!receivable || receivable.status === "Recebido") return;
  receivable.accountId =
    receivable.accountId || state.financialAccounts[0]?.id || "";
  const balance = receivableBalance(receivable);
  const amount = requestedAmount > 0 ? requestedAmount : balance;
  if (amount > balance + 0.009) {
    showToast("Valor da baixa maior que o saldo em aberto.");
    return;
  }
  if (!receiveReceivableValue(receivable, amount, paymentDate)) {
    showToast("Conta financeira nao encontrada.");
    return;
  }
  const order = state.orders.find((item) => item.id === receivable.origin);
  if (order) {
    const openReceivables = state.receivables.some(
      (item) => item.origin === order.id && item.status !== "Recebido",
    );
    order.status = openReceivables ? "Aberto" : "Recebido";
  }
  saveState();
  renderAll();
  showToast(
    receivable.status === "Recebido"
      ? "Conta baixada no financeiro."
      : "Baixa parcial registrada.",
  );
}

function addFinancialAccount(name) {
  const cleanName = name.trim();
  if (!cleanName) return;
  state.financialAccounts.push({
    id: makeId(cleanName),
    name: cleanName,
    balance: 0,
    updatedAt: new Date().toISOString(),
  });
  saveState();
  renderAll();
  showToast("Conta financeira adicionada.");
}

function saveFinancialAccount(accountId, name) {
  const account = state.financialAccounts.find((item) => item.id === accountId);
  if (!account) return;
  account.name = name.trim() || account.name;
  account.updatedAt = new Date().toISOString();
  saveState();
  renderAll();
  showToast("Conta financeira salva.");
}

function deleteFinancialAccount(accountId) {
  const used = state.receivables.some((item) => item.accountId === accountId);
  if (used) {
    showToast("Esta conta ja foi usada em baixa financeira.");
    return;
  }
  state.financialAccounts = state.financialAccounts.filter(
    (item) => item.id !== accountId,
  );
  saveState();
  renderAll();
  showToast("Conta financeira excluida.");
}

export function bindFinanceEvents() {
  qs("#receivables-table").addEventListener("click", (event) => {
    const orderButton = event.target.closest("[data-finance-order]");
    if (orderButton) {
      startEditOrder(orderButton.dataset.financeOrder);
      return;
    }
    const cancelButton = event.target.closest("[data-receivable-cancel]");
    if (cancelButton) {
      cancelReceivablePayment(cancelButton.dataset.receivableCancel);
      return;
    }
    const button = event.target.closest("[data-receivable-pay]");
    if (!button) return;
    const input = qs(
      `[data-partial-pay="${CSS.escape(button.dataset.receivablePay)}"]`,
    );
    const paymentDate =
      qs(`[data-payment-date="${CSS.escape(button.dataset.receivablePay)}"]`)
        ?.value || today;
    payReceivable(
      button.dataset.receivablePay,
      parseMoneyInput(input?.value || ""),
      paymentDate,
    );
  });
  qs("#receivables-table").addEventListener("keydown", (event) => {
    const input = event.target.closest("[data-partial-pay]");
    if (!input || event.key !== "Enter") return;
    event.preventDefault();
    const paymentDate =
      qs(`[data-payment-date="${CSS.escape(input.dataset.partialPay)}"]`)
        ?.value || today;
    payReceivable(
      input.dataset.partialPay,
      parseMoneyInput(input.value || ""),
      paymentDate,
    );
  });
  qs("#receivables-table").addEventListener("change", (event) => {
    const payment = event.target.closest("[data-receivable-payment]");
    if (payment) {
      updateReceivableField(
        payment.dataset.receivablePayment,
        "payment",
        payment.value,
      );
      return;
    }
  });
  [
    "#finance-filter-client",
    "#finance-filter-order",
    "#finance-filter-due",
    "#finance-filter-value",
    "#finance-filter-seller",
    "#finance-filter-payment",
    "#finance-filter-status",
  ].forEach((selector) => {
    const field = qs(selector);
    field.addEventListener("input", () => {
      financeCurrentPage = 1;
      renderReceivables();
    });
    field.addEventListener("change", () => {
      financeCurrentPage = 1;
      renderReceivables();
    });
  });
  qs("#finance-prev-page")?.addEventListener("click", () => {
    if (financeCurrentPage > 1) {
      financeCurrentPage -= 1;
      renderReceivables();
    }
  });
  qs("#finance-next-page")?.addEventListener("click", () => {
    financeCurrentPage += 1;
    renderReceivables();
  });
  qs("#clear-finance-filter").addEventListener("click", () => {
    [
      "#finance-filter-client",
      "#finance-filter-order",
      "#finance-filter-due",
      "#finance-filter-value",
      "#finance-filter-seller",
      "#finance-filter-payment",
      "#finance-filter-status",
    ].forEach((selector) => {
      qs(selector).value = "";
    });
    financeCurrentPage = 1;
    renderReceivables();
  });
  qs("#financial-account-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addFinancialAccount(qs("#financial-account-name").value);
    event.currentTarget.reset();
  });
  qs("#accounts-settings-table").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-account]");
    if (saveButton) {
      const input = qs(
        `[data-account-name="${CSS.escape(saveButton.dataset.saveAccount)}"]`,
      );
      saveFinancialAccount(saveButton.dataset.saveAccount, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-account]");
    if (deleteButton)
      deleteFinancialAccount(deleteButton.dataset.deleteAccount);
  });
}
