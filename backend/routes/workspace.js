import { handle } from "../api/http.js";
import { health, modulePage, load, save, profiles } from "../api/operations.js";

export function workspaceRoutes({ route, payload, query }) {
  query("configuracoes");
  route("/health", "GET").get(handle(health));
  route("/modulo", "GET").get(handle(modulePage, { session: "profile" }));
  const mutation = handle(save, { session: "requireKey" });
  route("/workspace", "GET", "PATCH")
    .get(handle(load, { session: "deny" }))
    .patch(payload, mutation);
  route("/workspace/mutations", "POST").post(payload, mutation);
  route("/profiles", "PUT").put(payload, handle(profiles));
}
