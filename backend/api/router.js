import { apiMiddleware, apiErrors, allow, handle } from "./http.js";
import { workspaceRoutes } from "../routes/workspace.js";
import { operationsRoutes } from "../routes/operations.js";
import { financeRoutes } from "../routes/finance.js";
import { commercialRoutes } from "../routes/commercial.js";
import { viewQuery } from "./queries.js";

export function createApiRouter(express, env, fetcher = fetch) {
  const router = express.Router({ caseSensitive: true });
  const { prepare, authenticate, small, board, payload } = apiMiddleware(express, env, fetcher);
  router.use(prepare);
  const version = express.Router({ caseSensitive: true });
  router.use("/v1", version);
  function route(path, ...methods) {
    return version.route(path).all(allow(...methods), authenticate);
  }
  function query(view) {
    route("/" + view + "/consulta", "POST").post(
      small,
      handle(viewQuery(view), { cancelOnClose: true }),
    );
  }
  const api = { route, query, small, board, payload, fetcher };
  workspaceRoutes(api);
  operationsRoutes(api);
  financeRoutes(api);
  commercialRoutes(api);
  apiErrors(router);
  return router;
}
