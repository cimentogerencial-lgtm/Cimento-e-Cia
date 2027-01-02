import { handle } from "../api/http.js";
import { saveRecords, report, settleReceivable } from "../api/operations.js";

export function financeRoutes({ route, query, small, payload }) {
  query("financeiro");
  route("/financeiro/receber", "POST").post(small, handle(settleReceivable("receber")));
  route("/financeiro/estornar", "POST").post(small, handle(settleReceivable("estornar")));
  route("/financeiro/salvar", "POST").post(payload, handle(saveRecords("receivables")));
  route("/financeiro/recebiveis-resumo", "GET").get(handle(report("recebiveis_resumo")));
  query("relatorios");
  route("/relatorios/pedidos", "GET").get(handle(report("pedidos_relatorio")));
  route("/relatorios/media-ponderada-vendas", "GET").get(handle(report("media_ponderada_vendas")));
}
