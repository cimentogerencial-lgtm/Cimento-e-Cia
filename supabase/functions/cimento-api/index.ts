import {
  MAX_PAYLOAD_BYTES,
  buildApiHeaders,
  createRequestId,
  extractBearerToken,
  jsonErrorResponse,
  jsonSuccessResponse,
  mapUpstreamError,
  readApiGatewayConfig,
} from "../_shared/api-contract.mjs";
import {
  validateProfilesUpdatePayload,
  validateRelationalQueryParams,
  validateWorkspaceLoadQuery,
  validateWorkspaceMutationPayload,
} from "../_shared/payload-validation.mjs";

const ROUTE_METHODS: Record<string, string[]> = {
  "/v1/modulo": ["GET"],
  "/v1/health": ["GET"],
  "/v1/workspace": ["GET", "PATCH"],
  "/v1/workspace/mutations": ["POST"],
  "/v1/profiles": ["PUT"],
  "/v1/relatorios/pedidos": ["GET"],
  "/v1/relatorios/media-ponderada-vendas": ["GET"],
  "/v1/estoque/saldos": ["GET"],
  "/v1/financeiro/recebiveis-resumo": ["GET"],
};

function normalizeRoutePath(pathname: string): string {
  const stripped = pathname
    .replace(/^\/functions\/v1\/cimento-api(?=\/|$)/, "")
    .replace(/^\/cimento-api(?=\/|$)/, "")
    .replace(/\/+$/, "");
  return stripped || "/";
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

Deno.serve(async (request: Request) => {
  const allowedOrigin = Deno.env.get("ALLOWED_ORIGIN") || "*";
  const requestId = createRequestId(request.headers.get("x-request-id"));

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildApiHeaders({ allowedOrigin, requestId }),
    });
  }

  let gatewayConfig: {
    url: string;
    apiKey: string;
    secretsToRedact: string[];
  };
  try {
    gatewayConfig = readApiGatewayConfig((name: string) => Deno.env.get(name));
  } catch {
    return jsonErrorResponse({
      status: 500,
      code: "SERVER_MISCONFIGURED",
      message:
        "Configuração do servidor indisponível. Contate o administrador.",
      requestId,
      allowedOrigin,
    });
  }

  const parsedUrl = new URL(request.url);
  const route = normalizeRoutePath(parsedUrl.pathname);
  const supportedMethods = ROUTE_METHODS[route];

  if (!supportedMethods) {
    return jsonErrorResponse({
      status: 404,
      code: "NOT_FOUND",
      message: `Endpoint não encontrado: ${route}`,
      requestId,
      allowedOrigin,
    });
  }

  if (!supportedMethods.includes(request.method)) {
    const allow = [...supportedMethods, "OPTIONS"].join(", ");
    return jsonErrorResponse({
      status: 405,
      code: "METHOD_NOT_ALLOWED",
      message: `Método HTTP ${request.method} não suportado em ${route}.`,
      requestId,
      allowedOrigin,
      extraHeaders: { Allow: allow },
    });
  }

  const bearer = extractBearerToken(request.headers.get("Authorization"));
  if (!bearer) {
    return jsonErrorResponse({
      status: 401,
      code: "AUTH_REQUIRED",
      message: "Token de autenticação ausente ou malformado.",
      requestId,
      allowedOrigin,
    });
  }

  const secrets = [
    ...gatewayConfig.secretsToRedact,
    bearer.header,
    bearer.token,
  ];

  async function callSupabase(
    path: string,
    { method = "POST", body }: { method?: string; body?: unknown } = {},
  ) {
    const response = await fetch(gatewayConfig.url + path, {
      method,
      headers: {
        apikey: gatewayConfig.apiKey,
        Authorization: bearer!.header,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const rawText = await response.text();
    let parsed: Record<string, unknown> | null = null;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const upstreamError = new Error(
        String(
          parsed?.message ||
            parsed?.msg ||
            parsed?.error_description ||
            "Falha ao executar operação autenticada.",
        ),
      ) as Error & { status?: number; code?: string; sqlState?: string };
      upstreamError.status = response.status;
      if (typeof parsed?.code === "string") {
        upstreamError.code = parsed.code;
        if (/^[0-9A-Z]{5}$/.test(parsed.code)) {
          upstreamError.sqlState = parsed.code;
        }
      }
      throw upstreamError;
    }
    return parsed;
  }

  // 1. Autenticação obrigatória do JWT junto ao Supabase Auth antes de qualquer operação
  let authUser: Record<string, unknown> | null = null;
  try {
    authUser = await callSupabase("/auth/v1/user", { method: "GET" });
    if (!authUser || typeof authUser.id !== "string" || !authUser.id.trim()) {
      return jsonErrorResponse({
        status: 401,
        code: "INVALID_TOKEN",
        message: "Sessão inválida ou expirada. Entre novamente.",
        requestId,
        allowedOrigin,
        secrets,
      });
    }
  } catch {
    return jsonErrorResponse({
      status: 401,
      code: "INVALID_TOKEN",
      message: "Sessão inválida ou expirada. Entre novamente.",
      requestId,
      allowedOrigin,
      secrets,
    });
  }

  async function readJsonBody() {
    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_PAYLOAD_BYTES) {
      return {
        ok: false as const,
        response: jsonErrorResponse({
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          message: "Payload excede o limite máximo permitido pela API.",
          requestId,
          allowedOrigin,
          secrets,
        }),
      };
    }

    const contentType = String(
      request.headers.get("content-type") || "",
    ).toLowerCase();
    if (!contentType.includes("application/json")) {
      return {
        ok: false as const,
        response: jsonErrorResponse({
          status: 400,
          code: "INVALID_CONTENT_TYPE",
          message: "Cabeçalho Content-Type deve ser application/json.",
          requestId,
          allowedOrigin,
          secrets,
        }),
      };
    }

    const rawBody = await request.text();
    if (utf8ByteLength(rawBody) > MAX_PAYLOAD_BYTES) {
      return {
        ok: false as const,
        response: jsonErrorResponse({
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          message: "Payload excede o limite máximo permitido pela API.",
          requestId,
          allowedOrigin,
          secrets,
        }),
      };
    }

    if (!rawBody.trim()) {
      return {
        ok: false as const,
        response: jsonErrorResponse({
          status: 400,
          code: "INVALID_JSON",
          message: "Corpo da requisição JSON ausente.",
          requestId,
          allowedOrigin,
          secrets,
        }),
      };
    }

    try {
      return { ok: true as const, payload: JSON.parse(rawBody) };
    } catch {
      return {
        ok: false as const,
        response: jsonErrorResponse({
          status: 400,
          code: "INVALID_JSON",
          message: "Corpo da requisição JSON malformado.",
          requestId,
          allowedOrigin,
          secrets,
        }),
      };
    }
  }

  // 2. Validação de contrato/payload na entrada e despacho transacional sob RLS
  try {
    if (route === "/v1/modulo") {
      const params = parsedUrl.searchParams;
      const keys = params.getAll("key");
      const start = Number(params.get("offset") ?? 0);
      const size = Number(params.get("limit") ?? 50);
      const day = params.get("day");
      const search = params.get("search");
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start > 2147483647 ||
        !Number.isInteger(size) ||
        size < 1 ||
        size > 500 ||
        keys.length > 30 ||
        keys.some((key) => !/^[a-zA-Z]{1,64}$/.test(key)) ||
        (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) ||
        (search && search.length > 1024)
      ) {
        return jsonErrorResponse({
          status: 400,
          code: "INVALID_PAGE",
          message: "Parâmetros de consulta inválidos.",
          requestId,
          allowedOrigin,
        });
      }
      const data = await callSupabase("/rest/v1/rpc/cimento_ler_modulo", {
        body: {
          p_chaves: keys,
          p_inicio: start,
          p_tamanho: size,
          p_dia: day || null,
          p_busca: search || null,
        },
      });
      return jsonSuccessResponse(data, { requestId, allowedOrigin });
    }

    if (route === "/v1/health" && request.method === "GET") {
      const health = await callSupabase("/rest/v1/rpc/cimento_api_health", {
        method: "POST",
        body: {},
      });
      return jsonSuccessResponse(health, { requestId, allowedOrigin });
    }

    if (route === "/v1/workspace" && request.method === "GET") {
      const validation = validateWorkspaceLoadQuery(parsedUrl.searchParams);
      if (!validation.ok) {
        return jsonErrorResponse({
          status: validation.status,
          code: validation.code,
          message: validation.message,
          details: validation.details,
          requestId,
          allowedOrigin,
          secrets,
        });
      }
      const data = await callSupabase("/rest/v1/rpc/cimento_api_load", {
        method: "POST",
        body:
          validation.value.knownRevision !== null
            ? { p_known_revision: validation.value.knownRevision }
            : {},
      });
      return jsonSuccessResponse(data, { requestId, allowedOrigin });
    }

    if (
      (route === "/v1/workspace/mutations" && request.method === "POST") ||
      (route === "/v1/workspace" && request.method === "PATCH")
    ) {
      const parsedBody = await readJsonBody();
      if (!parsedBody.ok) return parsedBody.response;

      const headerIdempotency = request.headers.get("idempotency-key") || "";
      const validation = validateWorkspaceMutationPayload(
        parsedBody.payload,
        headerIdempotency,
      );
      if (!validation.ok) {
        return jsonErrorResponse({
          status: validation.status,
          code: validation.code,
          message: validation.message,
          details: validation.details,
          requestId,
          allowedOrigin,
          secrets,
        });
      }

      const data = await callSupabase("/rest/v1/rpc/cimento_api_save", {
        method: "POST",
        body: {
          p_expected_revision: validation.value.expectedRevision,
          p_changes: validation.value.changes,
          ...(validation.value.idempotencyKey
            ? { p_idempotency_key: validation.value.idempotencyKey }
            : {}),
        },
      });
      return jsonSuccessResponse(data, { requestId, allowedOrigin });
    }

    if (route === "/v1/profiles" && request.method === "PUT") {
      const parsedBody = await readJsonBody();
      if (!parsedBody.ok) return parsedBody.response;

      const validation = validateProfilesUpdatePayload(parsedBody.payload);
      if (!validation.ok) {
        return jsonErrorResponse({
          status: validation.status,
          code: validation.code,
          message: validation.message,
          details: validation.details,
          requestId,
          allowedOrigin,
          secrets,
        });
      }

      const nextRevision = await callSupabase(
        "/rest/v1/rpc/cimento_save_profiles",
        {
          method: "POST",
          body: {
            p_profiles: validation.value.profiles,
            p_expected_revision: validation.value.expectedRevision,
          },
        },
      );
      return jsonSuccessResponse(
        { revision: Number(nextRevision), schema: "cimento_core" },
        { requestId, allowedOrigin },
      );
    }

    const queryRoutes: Record<string, string> = {
      "/v1/relatorios/pedidos": "pedidos_relatorio",
      "/v1/relatorios/media-ponderada-vendas": "media_ponderada_vendas",
      "/v1/estoque/saldos": "saldos_estoque",
      "/v1/financeiro/recebiveis-resumo": "recebiveis_resumo",
    };

    const queryResource = queryRoutes[route];
    if (queryResource && request.method === "GET") {
      const validation = validateRelationalQueryParams(
        queryResource,
        parsedUrl.searchParams,
      );
      if (!validation.ok) {
        return jsonErrorResponse({
          status: validation.status,
          code: validation.code,
          message: validation.message,
          details: validation.details,
          requestId,
          allowedOrigin,
          secrets,
        });
      }

      const data = await callSupabase("/rest/v1/rpc/cimento_api_query", {
        method: "POST",
        body: {
          p_resource: queryResource,
          p_filters: validation.value,
        },
      });
      return jsonSuccessResponse(data, { requestId, allowedOrigin });
    }

    return jsonErrorResponse({
      status: 404,
      code: "NOT_FOUND",
      message: `Endpoint não encontrado: ${route}`,
      requestId,
      allowedOrigin,
      secrets,
    });
  } catch (error) {
    const mapped = mapUpstreamError(error);
    return jsonErrorResponse({
      status: mapped.status,
      code: mapped.code,
      message: mapped.message,
      sqlState: mapped.sqlState,
      requestId,
      allowedOrigin,
      secrets,
    });
  }
});
