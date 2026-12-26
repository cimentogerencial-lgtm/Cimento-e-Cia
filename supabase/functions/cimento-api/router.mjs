import {
  MAX_PAYLOAD_BYTES,
  buildApiHeaders,
  buildErrorEnvelope,
  buildSuccessEnvelope,
  createRequestId,
  extractBearerToken,
  mapUpstreamError,
} from "../_shared/api-contract.mjs";
import { publicSupabaseConfig } from "../_shared/security.mjs";
import { createGateway } from "./supabase.mjs";
import {
  health,
  modulePage,
  load,
  save,
  profiles,
  report,
  InvalidInput,
} from "./operations.mjs";

const routes = {
  "/v1/health": { GET: health },
  "/v1/modulo": { GET: modulePage },
  "/v1/workspace": { GET: load, PATCH: save },
  "/v1/workspace/mutations": { POST: save },
  "/v1/profiles": { PUT: profiles },
  "/v1/relatorios/pedidos": { GET: report("pedidos_relatorio") },
  "/v1/relatorios/media-ponderada-vendas": {
    GET: report("media_ponderada_vendas"),
  },
  "/v1/estoque/saldos": { GET: report("saldos_estoque") },
  "/v1/financeiro/recebiveis-resumo": { GET: report("recebiveis_resumo") },
};

function fail(res, status, code, message, details, sqlState) {
  const { requestId, secrets } = res.locals;
  return res
    .status(status)
    .json(
      buildErrorEnvelope({
        status,
        code,
        message,
        details,
        sqlState,
        requestId,
        secrets,
      }),
    );
}

export function createApiRouter(express, env, fetcher = fetch) {
  const router = express.Router({ caseSensitive: true });
  const allowedOrigin = env.ALLOWED_ORIGIN || "null";
  const parse = express.json({
    limit: MAX_PAYLOAD_BYTES,
    inflate: false,
    strict: false,
  });
  router.use((req, res, next) => {
    const requestId = createRequestId(req.get("x-request-id"));
    res.locals.requestId = requestId;
    res.set(buildApiHeaders({ allowedOrigin, requestId }));
    if (!env.ALLOWED_ORIGIN) res.removeHeader("Access-Control-Allow-Origin");
    if (req.method === "OPTIONS") return res.status(204).end();
    try {
      res.locals.config = publicSupabaseConfig(env);
    } catch {
      return fail(
        res,
        500,
        "SERVER_MISCONFIGURED",
        "Configuração do servidor indisponível.",
      );
    }
    next();
  });

  async function authenticate(req, res, next) {
    const bearer = extractBearerToken(req.get("authorization"));
    if (!bearer)
      return fail(
        res,
        401,
        "AUTH_REQUIRED",
        "Token de autenticação ausente ou malformado.",
      );
    const { config } = res.locals;
    res.locals.secrets = [config.publishableKey, bearer.header, bearer.token];
    const gateway = createGateway(config, bearer, fetcher);
    try {
      const user = await gateway.user();
      if (typeof user?.id !== "string" || !user.id.trim())
        return fail(res, 401, "INVALID_TOKEN", "Sessão inválida ou expirada.");
    } catch (error) {
      if ([400, 401, 403].includes(error.status))
        return fail(res, 401, "INVALID_TOKEN", "Sessão inválida ou expirada.");
      return fail(
        res,
        503,
        "AUTH_UNAVAILABLE",
        "Autenticação temporariamente indisponível.",
      );
    }
    res.locals.rpc = gateway.rpc;
    next();
  }

  function json(req, res, next) {
    if (!req.is("application/json"))
      return fail(
        res,
        400,
        "INVALID_CONTENT_TYPE",
        "Envie um corpo application/json.",
      );
    parse(req, res, next);
  }

  for (const [path, methods] of Object.entries(routes)) {
    router.all(path, (req, res, next) => {
      if (Object.hasOwn(methods, req.method)) return next();
      res.set("Allow", [...Object.keys(methods), "OPTIONS"].join(", "));
      return fail(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Método HTTP não permitido nesta rota.",
      );
    });
    for (const [method, operation] of Object.entries(methods)) {
      router[method.toLowerCase()](
        path,
        authenticate,
        ...(method === "GET" ? [] : [json]),
        async (req, res) => {
          const data = await operation({
            params: new URL(req.originalUrl, "http://localhost").searchParams,
            body: req.body,
            idempotencyKey: req.get("idempotency-key") || "",
            rpc: res.locals.rpc,
          });
          res.json(
            buildSuccessEnvelope(data, { requestId: res.locals.requestId }),
          );
        },
      );
    }
  }
  router.use((_req, res) =>
    fail(res, 404, "NOT_FOUND", "Endpoint não encontrado."),
  );
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large")
      return fail(
        res,
        413,
        "PAYLOAD_TOO_LARGE",
        "Corpo da requisição acima do limite.",
      );
    if (error.type === "entity.parse.failed")
      return fail(res, 400, "INVALID_JSON", "Corpo JSON malformado.");
    if (
      error.type === "encoding.unsupported" ||
      error.type === "charset.unsupported"
    )
      return fail(
        res,
        415,
        "UNSUPPORTED_ENCODING",
        "Codificação não suportada.",
      );
    const problem =
      error instanceof InvalidInput ? error.problem : mapUpstreamError(error);
    return fail(
      res,
      problem.status,
      problem.code,
      problem.message,
      problem.details,
      problem.sqlState,
    );
  });
  return router;
}
