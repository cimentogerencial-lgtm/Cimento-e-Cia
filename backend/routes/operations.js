import { handle } from "../api/http.js";
import { lookupCnpj, saveRecords, report } from "../api/operations.js";
import { lastPrice, searchOrderCustomers } from "../api/queries.js";
import { moveCard } from "../api/dashboard.js";
import { updateDelivery } from "../api/logistics.js";

export function operationsRoutes({ route, query, small, board, payload, fetcher }) {
  query("dashboard");
  route("/dashboard/mover", "POST").post(board, handle(moveCard));
  query("logistica");
  route("/logistica/atualizar", "POST").post(small, handle(updateDelivery));
  query("clientes");
  route("/clientes/salvar", "POST").post(payload, handle(saveRecords("customers")));
  route("/clientes/cnpj/:cnpj", "GET").get(handle(lookupCnpj(fetcher), { cancelOnClose: true }));
  query("estoque");
  route("/estoque/salvar", "POST").post(payload, handle(saveRecords("stockEntries")));
  route("/estoque/saldos", "GET").get(handle(report("saldos_estoque")));
  query("pedidos");
  route("/pedidos/salvar", "POST").post(payload, handle(saveRecords("orders")));
  route("/pedidos/ultimo-preco", "POST").post(small, handle(lastPrice));
  route("/pedidos/clientes", "POST").post(small, handle(searchOrderCustomers, { cancelOnClose: true }));
  query("produtos");
  query("fretes");
  query("notas");
}
