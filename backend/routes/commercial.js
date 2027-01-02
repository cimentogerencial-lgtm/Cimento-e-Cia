import { handle } from "../api/http.js";
import {
  commercialPage,
  createCompetitor,
  exportCommercial,
  invalidateCommercialQuote,
  registerVisit,
  saveTerritory,
} from "../api/commercial.js";

export function commercialRoutes({ route, small, payload }) {
  route("/comercial/consulta", "POST").post(small, handle(commercialPage, { cancelOnClose: true }));
  route("/comercial/visitas", "POST").post(payload, handle(registerVisit, { session: "requireKey" }));
  route("/comercial/territorios", "POST").post(small, handle(saveTerritory));
  route("/comercial/concorrentes", "POST").post(small, handle(createCompetitor));
  route("/comercial/pesquisas/invalidar", "POST").post(small, handle(invalidateCommercialQuote));
  route("/comercial/exportacao", "POST").post(small, handle(exportCommercial, { cancelOnClose: true }));
}
