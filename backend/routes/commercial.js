import { handle } from "../api/http.js";
import { commercialPage, registerVisit, saveTerritory } from "../api/commercial.js";

export function commercialRoutes({ route, small, payload }) {
  route("/comercial/consulta", "POST").post(small, handle(commercialPage, { cancelOnClose: true }));
  route("/comercial/visitas", "POST").post(payload, handle(registerVisit, { session: "requireKey" }));
  route("/comercial/territorios", "POST").post(small, handle(saveTerritory));
}
