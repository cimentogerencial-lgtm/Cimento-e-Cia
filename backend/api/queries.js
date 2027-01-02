import { isValidIsoDate } from "../../supabase/functions/_shared/payload-validation.mjs";
import { commercialPage } from "./commercial.js";
import { deliveryPage } from "./logistics.js";
import { InvalidInput } from "./operations.js";

const setup =
  "salespeople sellerCities drivers paymentMethods paymentTerms paymentRules freightTypes freightRates";
const inventory =
  "stock stockEntries stockLockDate manualStockSequence deletedManualStockEntryIds deletedProductKeys deletedStockMovementKeys movements";
const sales = "orders receivables customers deletedCustomerKeys deletedOrders reusableOrderIds";
const common = [setup, inventory, sales, "notes"].join(" ");
const dependencies = {
  dashboard: "dashboard",
  clientes: setup + " customers deletedCustomerKeys",
  financeiro: "financialAccounts financePage paymentMethods salespeople",
  relatorios: "orders stock salespeople sellerCities freightRates",
  fretes: "orders customers sellerCities stockEntries freightRates freightTypes salespeople",
  notas: "notes drivers stock stockEntries stockLockDate deletedProductKeys",
  produtos: "stock stockLockDate deletedProductKeys",
  estoque: "notes orders drivers " + inventory,
  pedidos: setup + " deletedCustomerKeys stock stockLockDate",
  configuracoes:
    setup +
    " financialAccounts deletedOrders deletedPaymentRuleKeys deletedSellerCityKeys dashboardLockOverrides",
};

export const viewNames = Object.freeze([...Object.keys(dependencies), "logistica", "comercial"]);

function invalid() {
  throw new InvalidInput({
    status: 400,
    code: "INVALID_PAGE",
    message: "Parâmetros de consulta inválidos.",
  });
}
function allowed(profile, view) {
  if (profile?.administrator !== true && profile?.permissions?.[view] !== true) {
    throw new InvalidInput({ status: 403, code: "FORBIDDEN", message: "Módulo não autorizado." });
  }
}

function options(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const { offset = 0, day, search, filters, mode = "page", knownRevision } = input;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) invalid();
  if (day != null && day !== "" && !isValidIsoDate(day)) invalid();
  if (search != null && (typeof search !== "string" || search.length > 1024)) invalid();
  if (
    filters != null &&
    (typeof filters !== "object" || Array.isArray(filters) || JSON.stringify(filters).length > 1024)
  )
    invalid();
  if (!["page", "complete", "directory"].includes(mode)) invalid();
  if (knownRevision != null && (!Number.isSafeInteger(knownRevision) || knownRevision < 0)) invalid();
  return { offset, day, search, filters, mode, knownRevision };
}

// O navegador escolhe uma tela. Só o servidor escolhe os domínios e o tamanho da página.
export function viewQuery(view) {
  if (view === "logistica") return deliveryPage;
  if (view === "comercial") return commercialPage;
  return async ({ body, rpc }) => {
    const { offset, day, search, filters, mode, knownRevision } = options(body);
    if (mode === "directory" && view !== "clientes") invalid();
    if (filters && ["pedidos", "financeiro"].includes(view)) {
      for (const name of view !== "financeiro" ? ["inicio", "fim"] : ["vencimento"]) {
        const date = filters[name];
        if (date != null && date !== "" && !isValidIsoDate(date)) invalid();
      }
      if (view !== "financeiro" && filters.inicio && filters.fim && filters.inicio > filters.fim)
        invalid();
      if (
        view === "financeiro" &&
        filters.valor != null &&
        (!Number.isFinite(filters.valor) || filters.valor < 0)
      )
        invalid();
    }
    const complete = mode === "complete";
    const compact = view === "clientes" && mode === "page";
    const pagedOrders = view === "pedidos" && !complete;
    const paged = compact || pagedOrders || view === "financeiro";
    let keyList = dependencies[view];
    if (complete && view === "pedidos") keyList = common;
    if (complete && view === "clientes") keyList += " orders receivables";
    if (complete && view === "notas") keyList = "notes orders drivers " + inventory;
    if (complete && view === "produtos") keyList = "orders " + inventory;
    if (complete && view === "configuracoes")
      keyList =
        common +
        " financialAccounts deletedPaymentRuleKeys deletedSellerCityKeys dashboardLockOverrides";

    async function load(keys, start, size, filter) {
      const result = await rpc("cimento_ler_modulo", {
        p_chaves: keys,
        p_inicio: start,
        p_tamanho: size,
        p_busca: filter || null,
        p_dia: view === "dashboard" ? day || null : null,
      });
      allowed(result.profile, view);
      if (
        !Number.isSafeInteger(result.revision) ||
        !result.state ||
        !Array.isArray(result.more) ||
        result.more.some(
          (key) =>
            !keys.includes(key) ||
            !Array.isArray(result.state[key]) ||
            result.state[key].length !== size,
        )
      )
        throw new Error("Página incompleta recebida do banco.");
      return result;
    }

    const keys = keyList.split(" ");
    const first = await load(
      pagedOrders ? ["orderPage"] : keys,
      paged ? offset : 0,
      paged ? 50 : 500,
      compact ? search : paged ? JSON.stringify(filters || {}) : null,
    );
    const revision = first.revision;
    // Na troca de página, catálogo e clientes já estão no navegador se a revisão for a mesma.
    const reuse = pagedOrders && knownRevision === revision;
    async function appendPages(next, start) {
      if (!next.length) return;
      if (start === 0) {
        const rows = await load(next, 0, 500, null);
        if (rows.revision !== revision)
          throw new InvalidInput({
            status: 409,
            code: "REVISION_CONFLICT",
            message: "Os dados mudaram durante a leitura. Atualize a tela.",
          });
        for (const key of next) first.state[key] = rows.state[key];
        next = rows.more;
        start = 500;
      }
      await Promise.all(
        next.map(async (key) => {
          let offsetPos = start;
          for (;;) {
            const rows = await load([key], offsetPos, 500, null);
            if (rows.revision !== revision)
              throw new InvalidInput({
                status: 409,
                code: "REVISION_CONFLICT",
                message: "Os dados mudaram durante a leitura. Atualize a tela.",
              });
            if (!Array.isArray(first.state[key])) first.state[key] = [];
            first.state[key].push(...rows.state[key]);
            if (!rows.more.includes(key)) break;
            offsetPos += 500;
          }
        }),
      );
    }
    if (!compact) await appendPages(first.more, 500);
    if (pagedOrders && !reuse) await appendPages(keys, 0);
    return { ...first, more: compact ? first.more : [], compact, reuse };
  };
}

export async function lastPrice({ rpc, body }) {
  const { document, product } = body || {};
  if (
    typeof document !== "string" ||
    !/^\d{1,20}$/.test(document) ||
    typeof product !== "string" ||
    !product ||
    product.length > 150
  )
    invalid();
  const data = await rpc("cimento_ler_modulo", {
    p_chaves: ["lastPrice"],
    p_busca: JSON.stringify({ document, product }),
    p_tamanho: 1,
    p_inicio: 0,
    p_dia: null,
  });
  allowed(data.profile, "pedidos");
  return { lastPrice: data.lastPrice };
}

export async function searchOrderCustomers({ rpc, body }) {
  const raw = typeof body?.search === "string" ? body.search.trim() : "";
  if (!raw || raw.length > 120) invalid();
  const data = await rpc("cimento_ler_modulo", {
    p_chaves: ["customers"],
    p_busca: raw,
    p_tamanho: 20,
    p_inicio: 0,
    p_dia: null,
  });
  if (
    data?.profile?.administrator !== true &&
    data?.profile?.permissions?.pedidos !== true &&
    data?.profile?.permissions?.clientes !== true
  ) {
    throw new InvalidInput({ status: 403, code: "FORBIDDEN", message: "Módulo não autorizado." });
  }
  return {
    customers: Array.isArray(data.state?.customers) ? data.state.customers : [],
    revision: data.revision,
  };
}
