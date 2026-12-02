import { customerCityText } from "../clientes/consulta.js";
import { normalizeSearch, plainCustomerText } from "../shared/format.js";
import { state } from "../shared/store.js";

export function normalizeSalespersonName(name) {
  const typedName = plainCustomerText(name || "");
  if (!typedName) return "";
  return (
    state.salespeople.find(
      (seller) => normalizeSearch(seller) === normalizeSearch(typedName),
    ) || ""
  );
}

export function canonicalPaymentMethod(value) {
  const payment = String(value || "").trim();
  if (!payment) return "";
  return (
    state.paymentMethods.find(
      (method) => normalizeSearch(method) === normalizeSearch(payment),
    ) || ""
  );
}

export function linkedCustomerSalesperson(customer) {
  if (!customer) return state.salespeople[0] || "";

  // 1) Primeiro respeita o vendedor salvo no cadastro do cliente.
  const customerSalesperson = normalizeSalespersonName(customer.salesperson);
  if (customerSalesperson) return customerSalesperson;

  // 2) Se o cliente não tiver vendedor cadastrado, aplica a regra por cidade/UF.
  const city = normalizeSearch(customerCityText(customer));
  const uf = normalizeSearch(customer.uf || customer.state || "");
  const address = normalizeSearch(customer.address || "");
  const rule = state.sellerCities.find((item) => {
    const cityMatches = city
      ? normalizeSearch(item.city) === city
      : address.includes(normalizeSearch(item.city));
    const ufMatches =
      !item.uf ||
      !uf ||
      normalizeSearch(item.uf) === uf ||
      address.includes(normalizeSearch(item.uf));
    return cityMatches && ufMatches;
  });
  return normalizeSalespersonName(rule?.salesperson) || "";
}

export function resolveCustomerSalesperson(customer) {
  return linkedCustomerSalesperson(customer);
}

export function cleanDriverName(value) {
  return String(value || "")
    .replace(
      /^(motorista|carregado por|quem carregou|condutor)\s*[:\-]?\s*/i,
      "",
    )
    .replace(/\b\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function driverFirstName(value) {
  return cleanDriverName(value).split(/\s+/).filter(Boolean)[0] || "";
}

export function isUsefulDriverName(value) {
  const name = cleanDriverName(value);
  if (!name) return false;
  const normalized = normalizeSearch(name);
  if (
    [
      "fiscal",
      "nao informado",
      "nao informado.",
      "operador do sistema",
    ].includes(normalized)
  )
    return false;
  return name.split(/\s+/).filter(Boolean).length >= 2;
}

export function cleanDriverOptions(values) {
  const cleaned = (values || [])
    .map((value) => cleanDriverName(value))
    .filter(isUsefulDriverName);
  const byKey = new Map();
  cleaned.forEach((name) => {
    const key = normalizeSearch(name);
    const current = byKey.get(key);
    if (!current || name.length > current.length) byKey.set(key, name);
  });
  return Array.from(byKey.values()).sort((a, b) =>
    normalizeSearch(a).localeCompare(normalizeSearch(b)),
  );
}
