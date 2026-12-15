import { apiRequest } from "./supabase-client.js";

function buildQueryString(params = {}) {
  const pairs = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && String(item).trim() !== "") {
          pairs.push(
            `${encodeURIComponent(key)}=${encodeURIComponent(String(item).trim())}`,
          );
        }
      }
    } else {
      pairs.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
      );
    }
  }
  return pairs.length ? `?${pairs.join("&")}` : "";
}

export async function checkApiHealth() {
  return apiRequest("/v1/health", { method: "GET" });
}

export async function loadWorkspace({ knownRevision = null } = {}) {
  const query =
    knownRevision !== undefined && knownRevision !== null
      ? buildQueryString({ knownRevision })
      : "";
  return apiRequest(`/v1/workspace${query}`, { method: "GET" });
}

export async function saveWorkspaceMutations({
  expectedRevision,
  changes,
  idempotencyKey,
} = {}) {
  return apiRequest("/v1/workspace/mutations", {
    method: "POST",
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
    body: {
      expectedRevision,
      changes,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    },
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
  return apiRequest(
    `/v1/relatorios/media-ponderada-vendas${buildQueryString(filters)}`,
    { method: "GET" },
  );
}

export async function queryStockBalances(filters = {}) {
  return apiRequest(`/v1/estoque/saldos${buildQueryString(filters)}`, {
    method: "GET",
  });
}

export async function queryReceivablesSummary(filters = {}) {
  return apiRequest(
    `/v1/financeiro/recebiveis-resumo${buildQueryString(filters)}`,
    { method: "GET" },
  );
}
