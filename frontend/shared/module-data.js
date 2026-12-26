import { apiRequest } from "./supabase-client.js";

const cadastros =
  "salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates";
const estoque =
  "stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements";
const vendas =
  "orders receivables customers deletedCustomerKeys deletedOrders reusableOrderIds";
const domains = {
  dashboard: "dashboard",
  clientes: cadastros + " customers deletedCustomerKeys",
  financeiro: "financialAccounts financePage paymentMethods salespeople",
  logistica: "drivers orders " + estoque,
  relatorios: "orders stock salespeople customers sellerCities freightRates",
  fretes:
    "orders customers sellerCities stockEntries freightRates freightTypes salespeople",
  notas: "notes orders drivers " + estoque,
  produtos: "orders " + estoque,
  estoque: estoque + " " + vendas + " notes " + cadastros,
  pedidos: vendas + " " + cadastros + " " + estoque + " notes",
  configuracoes:
    cadastros +
    " " +
    vendas +
    " " +
    estoque +
    " notes financialAccounts deletedPaymentRuleKeys deletedSellerCityKeys dashboardLockOverrides",
};

export function readPage(keys = [], options = {}) {
  const params = new URLSearchParams();
  for (const key of keys) params.append("key", key);
  for (const field of ["limit", "offset", "day", "search"]) {
    if (options[field] !== undefined && options[field] !== "")
      params.set(field, String(options[field]));
  }
  const query = params.toString();
  return apiRequest("/v1/modulo" + (query ? "?" + query : ""), {
    method: "GET",
  });
}

// As páginas pertencem à mesma revisão. Não aplicar uma resposta incompleta
// nem misturar uma página de antes de uma gravação com uma de depois.
export function createModuleReader(fetchPage = readPage) {
  const cache = new Map();
  async function read(view, options = {}, current = () => true) {
    if (!Object.hasOwn(domains, view)) throw new Error("Tela desconhecida.");
    if (view === "dashboard") {
      const result = await fetchPage(["dashboard"], { day: options.day });
      return current() ? result : null;
    }
    const keys = [...new Set(domains[view].split(" "))];
    const sales = view === "pedidos" && !options.complete;
    if (sales) {
      keys.splice(
        0,
        keys.length,
        ...cadastros.split(" "),
        "customers",
        "deletedCustomerKeys",
        "stock",
        "stockLockDate",
        "orderPage",
      );
    }
    if (view === "clientes" && options.complete)
      keys.push("orders", "receivables");
    const compact =
      view === "clientes" && !options.complete && !options.allCustomers;
    const first = await fetchPage([], {});
    if (!current()) return null;
    const data = { ...first.state };
    // Edições de pedidos e entradas também podem alterar o saldo projetado.
    const versionOf = (key) =>
      key === "stock"
        ? first.revision
        : (first.versions?.[key] ?? first.revision);
    const missing = [];
    for (const key of keys) {
      const cached = cache.get(key);
      const version = versionOf(key);
      if (
        cached &&
        cached.version === version &&
        !compact &&
        key !== "dashboard"
      ) {
        data[key] = cached.rows;
      } else missing.push(key);
    }
    const partial = [];
    let panel = null;
    let finance = null;
    let orderPage = null;
    const batch = async (group, offset = 0) => {
      const isOrders = group.includes("orderPage");
      const result = await fetchPage(group, {
        limit: compact || isOrders || view === "financeiro" ? 50 : 500,
        offset,
        day: view === "dashboard" ? options.day : undefined,
        search:
          view === "financeiro" || isOrders
            ? JSON.stringify(options.filters || {})
            : compact
              ? options.search
              : undefined,
      });
      if (!current()) return;
      if (result.revision !== first.revision)
        throw new Error(
          "A base mudou durante a leitura. Abra a tela novamente.",
        );
      if (result.orderPage) orderPage = result.orderPage;
      if (result.dashboard) panel = result.dashboard;
      if (result.finance) finance = result.finance;
      for (const [key, rows] of Object.entries(result.state)) {
        if (key === "usersConfig") continue;
        if (offset && Array.isArray(data[key])) data[key].push(...rows);
        else data[key] = rows;
      }
      if (compact) partial.push(...result.more);
      else if (result.more.length) await batch(result.more, offset + 500);
    };
    if (sales) {
      missing.splice(missing.indexOf("orderPage"), 1);
      await batch(["orderPage"], options.offset || 0);
      if (!current()) return null;
    }
    if (missing.length)
      await batch(
        missing,
        compact || view === "financeiro" ? options.offset || 0 : 0,
      );
    if (!current()) return null;
    if (!compact && !panel && view !== "financeiro") {
      for (const key of missing)
        cache.set(key, {
          rows: data[key],
          version: versionOf(key),
        });
    }
    return {
      ...first,
      state: structuredClone(data),
      dashboard: panel,
      orderPage,
      finance,
      more: partial,
      compact,
    };
  }
  return { read, clear: () => cache.clear() };
}
