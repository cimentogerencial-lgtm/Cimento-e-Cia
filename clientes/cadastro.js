import {
  canonicalPaymentMethod,
  normalizeSalespersonName,
} from "../configuracoes/regras.js";
import { cleanDocument, plainCustomerText } from "../shared/format.js";
import { state } from "../shared/store.js";

export function normalizeCustomerRecord(customer, onChange) {
  if (!customer) return customer;
  [
    "name",
    "fantasy",
    "address",
    "street",
    "number",
    "complement",
    "neighborhood",
    "city",
    "uf",
    "zip",
    "paymentTerm",
  ].forEach((field) => {
    const oldValue = customer[field] || "";
    const newValue = plainCustomerText(oldValue);
    if (oldValue && oldValue !== newValue) onChange?.();
    customer[field] = newValue;
  });
  return customer;
}

export async function fetchCnpjData(cnpj, { signal } = {}) {
  const response = await fetch(
    `https://brasilapi.com.br/api/cnpj/v1/${cnpj}`,
    signal ? { signal } : undefined,
  );
  if (!response.ok) {
    throw new Error("CNPJ nao encontrado.");
  }

  const data = await response.json();
  const address = [
    data.descricao_tipo_de_logradouro,
    data.logradouro,
    data.numero,
    data.complemento,
    data.bairro,
    data.municipio,
    data.uf,
    data.cep ? `CEP ${data.cep}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  return {
    document: cnpj,
    name: data.razao_social || data.nome_fantasia || "",
    address,
    phone: data.ddd_telefone_1 || data.ddd_telefone_2 || "",
    city: data.municipio || "",
    uf: data.uf || "",
  };
}

export function upsertCustomer(data) {
  const documentValue = cleanDocument(data.document);
  state.deletedCustomerKeys = (state.deletedCustomerKeys || []).filter(
    (key) => key !== documentValue,
  );
  let customer = state.customers.find(
    (item) => item.document === documentValue,
  );
  if (!customer) {
    customer = {
      document: documentValue,
      name: "",
      address: "",
      phone: "",
      lastPrices: {},
    };
    state.customers.push(customer);
  }
  customer.name = plainCustomerText(data.name || customer.name);
  customer.fantasy = plainCustomerText(data.fantasy || customer.fantasy || "");
  customer.address = plainCustomerText(data.address || customer.address);
  customer.phone = data.phone || customer.phone;
  customer.street = plainCustomerText(data.street || customer.street || "");
  customer.number = plainCustomerText(data.number || customer.number || "");
  customer.complement = plainCustomerText(
    data.complement || customer.complement || "",
  );
  customer.neighborhood = plainCustomerText(
    data.neighborhood || customer.neighborhood || "",
  );
  customer.zip = plainCustomerText(data.zip || customer.zip || "");
  customer.city = plainCustomerText(data.city || customer.city || "");
  customer.uf = plainCustomerText(data.uf || customer.uf || "");
  const incomingSalesperson = plainCustomerText(data.salesperson || "");
  customer.salesperson =
    normalizeSalespersonName(incomingSalesperson) ||
    incomingSalesperson ||
    customer.salesperson ||
    "";
  const incomingPayment = plainCustomerText(data.payment || "");
  customer.payment =
    canonicalPaymentMethod(incomingPayment) ||
    incomingPayment ||
    customer.payment ||
    "";
  customer.paymentTerm = plainCustomerText(
    data.paymentTerm || customer.paymentTerm || "",
  );
  customer.lastPrices = data.lastPrices || customer.lastPrices || {};
  customer.updatedAt = new Date().toISOString();
  return normalizeCustomerRecord(customer);
}
