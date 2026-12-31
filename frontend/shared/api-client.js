import { apiRequest } from "./http.js";

function buildQueryString(params = {}) {
  const pairs = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && String(item).trim() !== "") {
          pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item).trim())}`);
        }
      }
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return pairs.length ? `?${pairs.join("&")}` : "";
}

export async function checkApiHealth() {
  return apiRequest("/v1/health", { method: "GET" });
}

// Perfis e revisão apenas. Dados de negócio são lidos sob demanda.
export async function loadWorkspace({ background = false } = {}) {
  return apiRequest("/v1/modulo", {
    method: "GET",
    headers: background ? { "X-Cimento-Poll": "1" } : {},
  });
}

export async function saveWorkspaceMutations({ expectedRevision, changes, idempotencyKey } = {}) {
  const scopes = {
    customers: "clientes",
    orders: "pedidos",
    receivables: "financeiro",
    stockEntries: "estoque",
  };
  const keys = Object.keys(changes || {});
  const key = keys[0];
  const single = keys.length === 1 && Object.hasOwn(scopes, key) && changes[key]?.upserts;
  return apiRequest(single ? "/v1/" + scopes[key] + "/salvar" : "/v1/workspace/mutations", {
    method: "POST",
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
    body: {
      expectedRevision,
      ...(single ? { records: changes[key].upserts } : { changes }),
    },
  });
}

export function postSettlement(action, body, idempotencyKey) {
  return apiRequest("/v1/financeiro/" + action, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body,
  });
}

export async function updateAccessProfiles({ expectedRevision, profiles } = {}) {
  return apiRequest("/v1/profiles", {
    method: "PUT",
    body: {
      expectedRevision,
      profiles,
    },
  });
}

export async function queryOrdersReport(filters = {}) {
  return apiRequest(`/v1/relatorios/pedidos${buildQueryString(filters)}`, {
    method: "GET",
  });
}

export async function querySalesWeightedAverage(filters = {}) {
  return apiRequest(`/v1/relatorios/media-ponderada-vendas${buildQueryString(filters)}`, {
    method: "GET",
  });
}

export async function queryStockBalances(filters = {}) {
  return apiRequest(`/v1/estoque/saldos${buildQueryString(filters)}`, {
    method: "GET",
  });
}

export async function queryReceivablesSummary(filters = {}) {
  return apiRequest(`/v1/financeiro/recebiveis-resumo${buildQueryString(filters)}`, { method: "GET" });
}
