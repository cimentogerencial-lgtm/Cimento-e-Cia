import { receivableBalance, receiveReceivableValue } from "./regras.js";
import { getLoggedUser } from "../shared/session.js";
import { startEditOrder } from "../pedidos/formulario.js";
import { qs, showToast, statusClass } from "../shared/dom.js";
import { saveState, financePage, refreshView } from "../shared/sync.js";
import {
  escapeAttr,
  escapeHtml,
  makeId,
  money,
  normalizeSearch,
  parseMoneyInput,
  today,
} from "../shared/format.js";
import { renderAll, forceOpenView } from "../shared/navigation.js";
import { renderPaymentMethods } from "../shared/payments.js";
import { state } from "../shared/store.js";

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
        <td>${escapeHtml(account.name)}</td>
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
      <td><input class="settings-input" data-account-name="${escapeAttr(account.id)}" value="${escapeAttr(account.name)}" /></td>
      <td class="right">${money.format(account.balance || 0)}</td>
      <td class="right">
        <button class="stage-btn" type="button" data-save-account="${escapeAttr(account.id)}">Salvar</button>
        <button class="danger-btn" type="button" data-delete-account="${escapeAttr(account.id)}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
}

export function financeOptions() {
  const filter = (field) => qs("#finance-filter-" + field)?.value.trim() || "";
  return {
    offset: (financeCurrentPage - 1) * financePageSize,
    filters: {
      cliente: filter("client"),
      pedido: filter("order"),
      vendedor: filter("seller"),
      pagamento: filter("payment"),
      status: filter("status"),
      vencimento: filter("due"),
      valor: parseMoneyInput(filter("value")) || 0,
    },
  };
}

let financeTimer;
function fetchFinancePage(delay = 0) {
  if (!financePage) return renderReceivables();
  clearTimeout(financeTimer);
  financeTimer = setTimeout(
    () => refreshView("financeiro", financeOptions()),
    delay,
  );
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
  const summary = financePage?.summary;
  const count = summary?.count ?? receivables.length;
  if (financePage)
    financeCurrentPage = 1 + Math.floor(financePage.offset / financePageSize);
  const receivablesCount = qs("#receivables-count");
  if (receivablesCount) receivablesCount.textContent = `${count} recebimentos`;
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
  const totalPages = Math.max(1, Math.ceil(count / financePageSize));
  financeCurrentPage = Math.min(Math.max(1, financeCurrentPage), totalPages);
  const pageStart = (financeCurrentPage - 1) * financePageSize;
  const pageRows = financePage
    ? financePage.ids
        .map((id) => receivables.find((r) => r.id === id))
        .filter(Boolean)
    : receivables.slice(pageStart, pageStart + financePageSize);
  const pageEnd = count ? pageStart + pageRows.length : 0;
  qs("#finance-value-total").textContent = money.format(
    summary?.value ?? valueTotal,
  );
  qs("#finance-paid-total").textContent = money.format(
    summary?.paid ?? paidTotal,
  );
  qs("#finance-balance-total").textContent = money.format(
    summary ? summary.value - summary.paid : balanceTotal,
  );
  qs("#finance-open").textContent = money.format(
    summary ? summary.value - summary.paid : balanceTotal,
  );
  qs("#finance-overdue").textContent = money.format(
    summary?.overdue ?? overdueTotal,
  );
  const pageInfo = qs("#finance-page-info");
  if (pageInfo)
    pageInfo.textContent = count
      ? `${pageStart + 1} - ${pageEnd} de ${count} recebimentos`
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
      <td>${escapeHtml(item.due.split("-").reverse().join("/"))}</td>
      <td>
        <div class="finance-order-control">
          <strong>${escapeHtml(item.origin)}</strong>
          <span class="muted">${escapeHtml(item.installment || "")}</span>
          <button class="print-btn" type="button" data-finance-order="${escapeAttr(item.origin)}">Abrir</button>
        </div>
      </td>
      <td class="finance-customer-name" title="${escapeAttr(item.customer)}"><span>${escapeHtml(item.customer)}</span></td>
      <td>
        <select class="table-select" data-receivable-payment="${escapeAttr(item.id)}" data-current="${escapeAttr(item.payment || "")}" ${isSettled ? "disabled" : ""}></select>
      </td>
      <td class="right">${money.format(item.value)}</td>
      <td class="right">${money.format(paidValue)}</td>
      <td>
        ${escapeHtml(item.paymentDate ? item.paymentDate.split("-").reverse().join("/") : "-")}
        ${item.receivedBy ? `<small class="finance-paid-by" title="Baixado por ${escapeAttr(item.receivedBy)}">Por: ${escapeHtml(item.receivedBy)}</small>` : ""}
      </td>
      <td class="right"><strong>${money.format(balance)}</strong></td>
      <td><span class="status ${statusClass(item.status)}">${escapeHtml(item.status)}</span></td>
      <td class="right">
        <div class="finance-pay-control">
          ${
            !isSettled
              ? `
              <input type="text" inputmode="decimal" placeholder="${balance.toFixed(2)}" data-partial-pay="${escapeAttr(item.id)}" />
              <input type="date" value="${escapeAttr(item.paymentDate || today)}" data-payment-date="${escapeAttr(item.id)}" />
              <button class="stage-btn" type="button" data-receivable-pay="${escapeAttr(item.id)}">Baixar</button>
            `
              : ""
          }
          ${paidValue > 0 ? `<button class="danger-btn" type="button" data-receivable-cancel="${escapeAttr(item.id)}">Cancelar</button>` : ""}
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
  if (financePage) fetchFinancePage(150);
  showToast("Recebimento cancelado.");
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
  if (financePage) fetchFinancePage(150);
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
  if (financePage) fetchFinancePage(150);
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
  if (financePage) fetchFinancePage(150);
  showToast("Conta financeira adicionada.");
}

function saveFinancialAccount(accountId, name) {
  const account = state.financialAccounts.find((item) => item.id === accountId);
  if (!account) return;
  account.name = name.trim() || account.name;
  account.updatedAt = new Date().toISOString();
  saveState();
  renderAll();
  if (financePage) fetchFinancePage(150);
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
  if (financePage) fetchFinancePage(150);
  showToast("Conta financeira excluida.");
}

export function bindFinanceEvents() {
  qs("#receivables-table").addEventListener("click", async (event) => {
    const orderButton = event.target.closest("[data-finance-order]");
    if (orderButton) {
      const id = orderButton.dataset.financeOrder;
      if (financePage) await forceOpenView("pedidos", null, { complete: true });
      if (qs("#pedidos").classList.contains("active")) startEditOrder(id);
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
      fetchFinancePage(280);
    });
    field.addEventListener("change", () => {
      financeCurrentPage = 1;
      fetchFinancePage(280);
    });
  });
  qs("#finance-prev-page")?.addEventListener("click", () => {
    if (financeCurrentPage > 1) {
      financeCurrentPage -= 1;
      fetchFinancePage();
    }
  });
  qs("#finance-next-page")?.addEventListener("click", () => {
    financeCurrentPage += 1;
    fetchFinancePage();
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
    fetchFinancePage();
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
