import {
  isPlainObject,
  isValidIsoDate,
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
    (day && !isValidIsoDate(day)) ||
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
    if (
      !idempotencyKey ||
      !isPlainObject(body) ||
      !Array.isArray(body.records) ||
      Object.keys(body).some((key) => key !== "records" && key !== "expectedRevision")
    )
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

const receiptFields = new Set(["expectedRevision", "id", "amount", "paymentDate", "accountId"]);
const reversalFields = new Set(["expectedRevision", "id"]);

export function isIdentifier(value) {
  return (
    typeof value === "string" && value.length <= 150 && value.trim() !== "" && value === value.trim()
  );
}

export function settleReceivable(action) {
  const receive = action === "receber";
  const fields = receive ? receiptFields : reversalFields;
  return ({ body, idempotencyKey, rpc }) => {
    if (
      !isPlainObject(body) ||
      !Number.isSafeInteger(body.expectedRevision) ||
      body.expectedRevision < 0 ||
      !isIdentifier(body.id) ||
      typeof idempotencyKey !== "string" ||
      !/^[!-~]{1,128}$/.test(idempotencyKey) ||
      Object.keys(body).some((key) => !fields.has(key))
    ) {
      throw new InvalidInput({
        status: 400,
        code: "INVALID_OPERATION",
        message: "Confira o título, a revisão e a chave da operação.",
      });
    }

    if (
      receive &&
      (!isIdentifier(body.accountId) ||
        !isValidIsoDate(body.paymentDate) ||
        !Number.isFinite(body.amount) ||
        body.amount <= 0 ||
        body.amount >= 1e10 ||
        Number(body.amount.toFixed(2)) !== body.amount)
    ) {
      throw new InvalidInput({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Informe conta, data e valor positivo com até duas casas decimais.",
      });
    }

    return rpc("cimento_movimentar_recebivel", {
      p_expected_revision: body.expectedRevision,
      p_idempotency_key: idempotencyKey,
      p_acao: action,
      p_id: body.id,
      ...(receive ? { p_valor: body.amount, p_data: body.paymentDate, p_conta: body.accountId } : {}),
    });
  };
}

export function lookupCnpj(fetcher = fetch) {
  return async ({ routeParams, signal }) => {
    const cnpj = typeof routeParams?.cnpj === "string" ? routeParams.cnpj.trim() : "";
    if (!/^\d{14}$/.test(cnpj)) {
      throw new InvalidInput({
        status: 422,
        code: "INVALID_CNPJ",
        message: "Informe um CNPJ válido com 14 dígitos.",
      });
    }
    const timeout = AbortSignal.timeout(10000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await fetcher(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, {
        method: "GET",
        redirect: "error",
        signal: combined,
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      if (error?.name === "AbortError" && signal?.aborted) throw error;
      throw new InvalidInput({
        status: 502,
        code: "CNPJ_UPSTREAM_ERROR",
        message: "Não foi possível consultar o CNPJ no serviço externo.",
      });
    }
    if (response.status === 404 || response.status === 400) {
      throw new InvalidInput({
        status: 404,
        code: "CNPJ_NOT_FOUND",
        message: "CNPJ não encontrado.",
      });
    }
    if (!response.ok) {
      throw new InvalidInput({
        status: 502,
        code: "CNPJ_UPSTREAM_ERROR",
        message: "Serviço externo de CNPJ temporariamente indisponível.",
      });
    }
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (error?.name === "AbortError" && signal?.aborted) throw error;
      throw new InvalidInput({
        status: 502,
        code: "CNPJ_UPSTREAM_ERROR",
        message: "Resposta inválida do serviço externo de CNPJ.",
      });
    }
    const address = [
      data.descricao_tipo_de_logradouro,
      data.logradouro,
      data.numero,
      data.complemento,
      data.bairro,
      data.municipio,
      data.uf,
      data.cep ? `CEP ${data.cep}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    return {
      document: cnpj,
      name: data.razao_social || data.nome_fantasia || "",
      address,
      phone: data.ddd_telefone_1 || data.ddd_telefone_2 || "",
      city: data.municipio || "",
      uf: data.uf || "",
    };
  };
}
