import { apiRequest } from "./http.js";

export function lastPrice(document, product) {
  return apiRequest("/v1/pedidos/ultimo-preco", { method: "POST", body: { document, product } });
}

export function createModuleReader() {
  let catalog;
  async function read(view, options = {}, current = () => true, background = false) {
    const orders = view === "pedidos" && !options.complete;
    const snapshot = orders ? catalog : null;
    const result = await apiRequest("/v1/" + view + "/consulta", {
      method: "POST",
      headers: background ? { "X-Cimento-Poll": "1" } : {},
      body: {
        offset: options.offset,
        day: options.day,
        filters: options.filters,
        search: options.search,
        mode: options.complete ? "complete" : options.allCustomers ? "directory" : "page",
        knownRevision: snapshot?.revision,
      },
    });
    if (!current()) return null;
    if (orders) {
      if (result.reuse) {
        if (!snapshot || snapshot.revision !== result.revision) throw new Error("Atualize os pedidos.");
        Object.assign(result.state, structuredClone(snapshot.rows));
      } else {
        const { orders, receivables, reusableOrderIds, usersConfig, ...rows } = result.state;
        catalog = { revision: result.revision, rows: structuredClone(rows) };
      }
    }
    return result;
  }
  return {
    read,
    clear: () => {
      catalog = null;
    },
  };
}
