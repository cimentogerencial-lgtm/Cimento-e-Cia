import { getLoggedUser } from "../shared/session.js";
import { today } from "../shared/format.js";
import { state } from "../shared/store.js";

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

export function addDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function paymentDueDays(paymentName) {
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
  const paidTotalCents = existing.reduce(
    (sum, item) => sum + Math.round(Number(item.paidValue || 0) * 100),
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

  let remainingPaidCents = paidTotalCents;
  const rebuilt = buildReceivablesForOrder(order).map((item) => {
    const valueCents = Math.round(Number(item.value || 0) * 100);
    const paidCents = Math.min(valueCents, Math.max(0, remainingPaidCents));
    remainingPaidCents -= paidCents;
    const paidValue = paidCents / 100;

    return {
      ...item,
      billingStatus,
      paidValue,
      paymentDate: paidCents > 0 ? lastPaymentDate || today : "",
      receivedBy: paidCents > 0 ? lastReceivedBy : "",
      updatedAt: new Date().toISOString(),
      status:
        paidCents >= valueCents && valueCents > 0
          ? "Recebido"
          : paidCents > 0
            ? "Parcial"
            : "Aberto",
    };
  });

  state.receivables.unshift(...rebuilt);
}

export function receiveAccount(receivable, amount = receivable.value) {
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

export function receiveReceivableValue(
  receivable,
  amount,
  paymentDate = today,
) {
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
