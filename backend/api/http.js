import {
  MAX_PAYLOAD_BYTES,
  buildApiHeaders,
  buildErrorEnvelope,
  buildSuccessEnvelope,
  createRequestId,
  extractBearerToken,
  mapUpstreamError,
} from "../../supabase/functions/_shared/api-contract.mjs";
import { publicSupabaseConfig } from "../../supabase/functions/_shared/security.mjs";
import { createGateway } from "./supabase.js";
import { InvalidInput } from "./operations.js";

function fail(res, status, code, message, details, sqlState) {
  const { requestId, secrets } = res.locals;
  return res.status(status).json(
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

export function apiMiddleware(express, env, fetcher) {
  const allowedOrigin = env.ALLOWED_ORIGIN || "null";
  function prepare(req, res, next) {
    const requestId = createRequestId(req.get("x-request-id"));
    res.locals.requestId = requestId;
    res.set(buildApiHeaders({ allowedOrigin, requestId }));
    if (!env.ALLOWED_ORIGIN) res.removeHeader("Access-Control-Allow-Origin");
    if (req.method === "OPTIONS") return res.status(204).end();
    try {
      res.locals.config = publicSupabaseConfig(env);
    } catch {
      return fail(res, 500, "SERVER_MISCONFIGURED", "Configuração do servidor indisponível.");
    }
    next();
  }
  async function authenticate(req, res, next) {
    const { config, session } = res.locals;
    let bearer = session
      ? { token: session.access, header: "Bearer " + session.access }
      : extractBearerToken(req.get("authorization"));
    if (!bearer) return fail(res, 401, "AUTH_REQUIRED", "Token de autenticação ausente ou malformado.");
    const expired = () => {
      res.locals.revoke?.();
      return fail(res, 401, "INVALID_TOKEN", "Sessão inválida ou expirada.");
    };
    let gateway = createGateway(config, bearer, fetcher);
    try {
      let user;
      try {
        user = await gateway.user();
      } catch (error) {
        if (!session || error.status !== 401) throw error;
        const token = await res.locals.renew(bearer.token);
        bearer = { token, header: "Bearer " + token };
        gateway = createGateway(config, bearer, fetcher);
        user = await gateway.user();
      }
      if (!user?.id || typeof user.id !== "string" || (session && user.id !== session.id))
        return expired();
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) return expired();
      return fail(res, 503, "AUTH_UNAVAILABLE", "Autenticação temporariamente indisponível.");
    }
    // O usuário pode sair enquanto o Auth valida o token.
    if (session && !res.locals.isActive()) return expired();
    res.locals.secrets = [config.publishableKey, bearer.header, bearer.token];
    res.locals.rpc = gateway.rpc;
    next();
  }

  function json(limit, strict = true) {
    const parse = express.json({ limit, inflate: false, strict });
    return (req, res, next) => {
      if (!req.is("application/json"))
        return fail(res, 400, "INVALID_CONTENT_TYPE", "Envie um corpo application/json.");
      parse(req, res, next);
    };
  }
  return {
    prepare,
    authenticate,
    small: json("8kb"),
    board: json("512kb"),
    payload: json(MAX_PAYLOAD_BYTES, false),
  };
}

export function allow(...methods) {
  return (req, res, next) => {
    if (methods.includes(req.method)) return next();
    res.set("Allow", [...methods, "OPTIONS"].join(", "));
    return fail(res, 405, "METHOD_NOT_ALLOWED", "Método HTTP não permitido nesta rota.");
  };
}

export function handle(operation, { cancelOnClose = false, session = "allow" } = {}) {
  return async (req, res) => {
    const { locals } = res;
    const key = req.get("idempotency-key") || "";
    if (locals.session) {
      if (session === "deny" || (session === "profile" && req.originalUrl.includes("?")))
        return fail(res, 403, "FORBIDDEN", "Use a consulta da tela.");
      if (!locals.isActive())
        return fail(res, 401, "SESSION_EXPIRED", "Entre novamente para continuar.");
      if (session === "requireKey" && !key)
        return fail(res, 400, "MISSING_IDEMPOTENCY_KEY", "Informe a chave da operação.");
    }
    if (res.destroyed) return;
    const controller = cancelOnClose ? new AbortController() : null;
    if (controller) res.once("close", () => controller.abort());
    const data = await operation({
      params: new URL(req.originalUrl, "http://localhost").searchParams,
      routeParams: req.params || {},
      body: req.body,
      idempotencyKey: key,
      signal: controller?.signal,
      rpc: controller ? (name, values) => locals.rpc(name, values, controller.signal) : locals.rpc,
    });
    if (!res.destroyed) res.json(buildSuccessEnvelope(data, { requestId: locals.requestId }));
  };
}
export function apiErrors(router) {
  router.use((_req, res) => fail(res, 404, "NOT_FOUND", "Endpoint não encontrado."));
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large")
      return fail(res, 413, "PAYLOAD_TOO_LARGE", "Corpo da requisição acima do limite.");
    if (error.type === "entity.parse.failed")
      return fail(res, 400, "INVALID_JSON", "Corpo JSON malformado.");
    if (error.type === "encoding.unsupported" || error.type === "charset.unsupported")
      return fail(res, 415, "UNSUPPORTED_ENCODING", "Codificação não suportada.");
    const problem = error instanceof InvalidInput ? error.problem : mapUpstreamError(error);
    return fail(res, problem.status, problem.code, problem.message, problem.details, problem.sqlState);
  });
}
