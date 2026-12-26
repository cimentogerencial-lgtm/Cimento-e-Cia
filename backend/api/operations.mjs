import {
  validateProfilesUpdatePayload,
  validateRelationalQueryParams,
  validateWorkspaceLoadQuery,
  validateWorkspaceMutationPayload,
} from "../../supabase/functions/_shared/payload-validation.mjs";

function validated(result) {
  if (!result.ok) throw new InvalidInput(result);
  return result.value;
}

export class InvalidInput extends Error {
  constructor({ status, code, message, details }) {
    super(message);
    this.problem = { status, code, message, details };
  }
}

export async function modulePage({ params, rpc }) {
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
  )
    throw new InvalidInput({
      status: 400,
      code: "INVALID_PAGE",
      message: "Parâmetros de consulta inválidos.",
    });
  return rpc("cimento_ler_modulo", {
    p_chaves: keys,
    p_inicio: start,
    p_tamanho: size,
    p_dia: day || null,
    p_busca: search || null,
  });
}

export function health({ rpc }) {
  return rpc("cimento_api_health");
}

export function load({ params, rpc }) {
  const { knownRevision } = validated(validateWorkspaceLoadQuery(params));
  return rpc("cimento_api_load", knownRevision !== null ? { p_known_revision: knownRevision } : {});
}

export function save({ body, idempotencyKey, rpc }) {
  const value = validated(validateWorkspaceMutationPayload(body, idempotencyKey));
  return rpc("cimento_api_save", {
    p_expected_revision: value.expectedRevision,
    p_changes: value.changes,
    ...(value.idempotencyKey ? { p_idempotency_key: value.idempotencyKey } : {}),
  });
}

export async function profiles({ body, rpc }) {
  const value = validated(validateProfilesUpdatePayload(body));
  const revision = await rpc("cimento_save_profiles", {
    p_profiles: value.profiles,
    p_expected_revision: value.expectedRevision,
  });
  return { revision: Number(revision), schema: "cimento_core" };
}

export function report(resource) {
  return ({ params, rpc }) =>
    rpc("cimento_api_query", {
      p_resource: resource,
      p_filters: validated(validateRelationalQueryParams(resource, params)),
    });
}

export function saveRecords(domain) {
  return ({ body, idempotencyKey, rpc }) => {
    if (!idempotencyKey || !Array.isArray(body?.records) || body.changes !== undefined)
      throw new InvalidInput({
        status: 400,
        code: "INVALID_OPERATION",
        message: "Informe registros e chave de idempotência.",
      });
    return save({
      body: {
        expectedRevision: body.expectedRevision,
        changes: { [domain]: { upserts: body.records } },
      },
      idempotencyKey,
      rpc,
    });
  };
}
