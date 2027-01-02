// Contrato HTTP/JSON padronizado, cabeçalhos de segurança e mapeamento de erros (Etapa 4.1).
import { redactSecrets } from "./security.mjs";

export const API_VERSION = "v1";
export const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;

export function createRequestId(existingHeader) {
  const cleaned = typeof existingHeader === "string" ? existingHeader.trim() : "";
  if (cleaned && /^[A-Za-z0-9._:-]{4,128}$/.test(cleaned)) {
    return cleaned;
  }
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildApiHeaders({
  allowedOrigin = "*",
  requestId = "",
  allowMethods = "GET, POST, PUT, PATCH, OPTIONS",
  extraHeaders = {},
} = {}) {
  const origin = String(allowedOrigin || "*").trim() || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-request-id, idempotency-key",
    "Access-Control-Allow-Methods": allowMethods,
    "Access-Control-Expose-Headers": "x-request-id",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(requestId ? { "X-Request-Id": requestId } : {}),
    ...(origin !== "*" ? { Vary: "Origin" } : {}),
    ...extraHeaders,
  };
}

export function buildSuccessEnvelope(data, { requestId, meta = {} } = {}) {
  return {
    ok: true,
    data,
    meta: {
      apiVersion: API_VERSION,
      requestId: requestId || createRequestId(),
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };
}

export function buildErrorEnvelope({
  status,
  code,
  message,
  details = [],
  sqlState = null,
  requestId,
  secrets = [],
} = {}) {
  const safeStatus = Number.isInteger(status) ? status : 500;
  const safeDetails = Array.isArray(details)
    ? details.map((item) => ({
        field: String(item?.field || ""),
        code: String(item?.code || "INVALID_VALUE"),
        message: redactSecrets(String(item?.message || "Valor inválido."), secrets),
      }))
    : [];
  return {
    ok: false,
    error: {
      code: String(code || "INTERNAL_ERROR"),
      status: safeStatus,
      message: redactSecrets(String(message || "Falha ao processar a requisição."), secrets),
      details: safeDetails,
      ...(sqlState ? { sqlState: String(sqlState) } : {}),
    },
    meta: {
      apiVersion: API_VERSION,
      requestId: requestId || createRequestId(),
      timestamp: new Date().toISOString(),
    },
  };
}

export function extractBearerToken(authorizationHeader) {
  const raw = typeof authorizationHeader === "string" ? authorizationHeader.trim() : "";
  const match = /^Bearer\s+(\S+)$/i.exec(raw);
  if (!match || !match[1]) return null;
  return { header: `Bearer ${match[1]}`, token: match[1] };
}

// As mensagens são locais. Não enviar ao cliente detalhes brutos da RPC.
const deliveryErrors = {
  CE001: "Carga direta não permite baixa ou estorno no estoque.",
  CE002: "Estoque travado para a data desta entrega.",
  CE003: "Confira produtos, quantidades e unidades do pedido.",
  CE004: "Estoque insuficiente na unidade de entrega.",
  CE005: "Selecione um motorista cadastrado.",
};

export function mapUpstreamError(error) {
  const sqlState =
    typeof error?.sqlState === "string"
      ? error.sqlState
      : typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)
        ? error.code
        : null;
  const httpStatus = Number(error?.status || 0);
  const message = error?.message || "Não foi possível concluir a operação no banco de dados.";

  if (error?.code === "PGRST202" || sqlState === "42883") {
    return {
      status: 503,
      code: "DATABASE_OUTDATED",
      message: "Operação indisponível. Peça ao suporte para conferir a atualização do banco.",
    };
  }

  if (httpStatus === 401 || error?.code === "PGRST301" || error?.code === "INVALID_TOKEN") {
    return {
      status: 401,
      code: "INVALID_TOKEN",
      message: "Sessão inválida ou expirada. Entre novamente.",
      sqlState,
    };
  }

  if (sqlState === "42501" || httpStatus === 403) {
    return {
      status: 403,
      code: "FORBIDDEN",
      message,
      sqlState: sqlState || "42501",
    };
  }

  if (Object.hasOwn(deliveryErrors, sqlState)) {
    return { status: 422, code: "DELIVERY_REJECTED", message: deliveryErrors[sqlState], sqlState };
  }

  if (sqlState === "40001") {
    return {
      status: 409,
      code: "REVISION_CONFLICT",
      message,
      sqlState: "40001",
    };
  }

  if (sqlState === "23505" || httpStatus === 409) {
    return {
      status: 409,
      code: "DUPLICATE_CONFLICT",
      message,
      sqlState: sqlState || "23505",
    };
  }

  if (
    sqlState &&
    ["23503", "23514", "23502", "22023", "22P02", "22007", "22008", "22003", "P0001"].includes(sqlState)
  ) {
    return {
      status: 422,
      code: "DOMAIN_INTEGRITY_ERROR",
      message,
      sqlState,
    };
  }

  if (httpStatus === 400) {
    return {
      status: 400,
      code: "BAD_REQUEST",
      message,
      sqlState,
    };
  }

  if (httpStatus === 422) {
    return {
      status: 422,
      code: "VALIDATION_ERROR",
      message,
      sqlState,
    };
  }

  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "Erro interno ao processar a operação.",
    sqlState,
  };
}
