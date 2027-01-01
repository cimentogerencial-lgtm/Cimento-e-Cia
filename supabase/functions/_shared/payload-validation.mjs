// Sanitização de entrada e validação de contratos JSON da API (Etapa 4.1).
// Preserva integralmente os formatos e regras de negócio vigentes da branch main.

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const COLLECTION_STATE_KEYS = new Set([
  "customers",
  "stock",
  "orders",
  "stockEntries",
  "movements",
  "notes",
  "receivables",
  "financialAccounts",
  "freightRates",
  "drivers",
  "salespeople",
  "sellerCities",
  "paymentMethods",
  "paymentTerms",
  "paymentRules",
]);

export const STRING_ARRAY_STATE_KEYS = new Set([
  "deletedProductKeys",
  "deletedManualStockEntryIds",
  "deletedStockMovementKeys",
  "deletedCustomerKeys",
  "deletedSellerCityKeys",
  "deletedPaymentRuleKeys",
  "reusableOrderIds",
]);

export const VERSION_FLAG_STATE_KEYS = new Set([
  "defaultSellerCitiesVersion",
  "douglasSellerCitiesVersion",
  "defaultPaymentRulesVersion",
  "initialFreightRatesVersion",
  "freightRatesImportVersion",
  "manualStockNumberVersion",
]);

export const ALLOWED_WORKSPACE_KEYS = new Set([
  ...COLLECTION_STATE_KEYS,
  ...STRING_ARRAY_STATE_KEYS,
  ...VERSION_FLAG_STATE_KEYS,
  "deletedOrders",
  "stockLockDate",
  "manualStockSequence",
  "dashboardLockOverrides",
  "dashboardLocked",
  "freightTypes",
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isPlainObject(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.prototype.toString.call(value) !== "[object Object]"
  ) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

export function isValidIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE_REGEX.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
  );
}

export function isValidUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function toFiniteNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function isOptionalNonNegativeNumber(value) {
  if (value === undefined || value === null || value === "") return true;
  const num = toFiniteNumber(value);
  return num !== null && num >= 0;
}

function isOptionalFiniteNumber(value) {
  if (value === undefined || value === null || value === "") return true;
  return toFiniteNumber(value) !== null;
}

const INVALID_JSON = {
  ok: false,
  status: 400,
  code: "INVALID_JSON",
  message: "Estrutura JSON inválida ou muito profunda.",
  details: [],
};

function sanitizePayload(value, depth = 0) {
  if (depth > 32) throw new RangeError("JSON muito profundo.");
  if (typeof value === "string") {
    // Remove bytes nulos e caracteres de controle não imprimíveis preservando quebras e tabulação.
    return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  }
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizePayload(entry, depth + 1));
  }
  if (isPlainObject(value)) {
    const clean = {};
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key) || /[\u0000-\u001F\u007F]/.test(key))
        throw new RangeError("Nome de campo inválido.");
      clean[key] = sanitizePayload(entry, depth + 1);
    }
    return clean;
  }
  return value;
}

function cleanObject(rawPayload) {
  try {
    return sanitizePayload(rawPayload);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

const dateFields = new Map([
  ["orders", ["date", "deliveryForecast"]],
  ["stockEntries", ["date"]],
  ["receivables", ["due", "paymentDate"]],
]);

function validateDomainRecord(domain, record, path, details, { fullList, documents }) {
  const pushError = (subField, code, message) => {
    details.push({
      field: subField ? `${path}.${subField}` : path,
      code,
      message,
    });
  };

  if (["drivers", "salespeople", "paymentMethods", "paymentTerms"].includes(domain)) {
    if (typeof record !== "string" || !record.trim()) {
      pushError("", "INVALID_TYPE", "O item do catálogo deve ser texto não vazio.");
    }
    return;
  }

  if (!isPlainObject(record)) {
    pushError("", "INVALID_TYPE", "O registro deve ser um objeto JSON.");
    return;
  }

  for (const field of dateFields.get(domain) ?? []) {
    const value = record[field];
    if (value != null && value !== "" && !isValidIsoDate(value))
      pushError(field, "INVALID_DATE", "Informe uma data válida no formato YYYY-MM-DD.");
  }

  switch (domain) {
    case "orders": {
      if (record.id !== undefined && (typeof record.id !== "string" || !record.id.trim())) {
        pushError("id", "INVALID_ID", "Código do pedido deve ser texto não vazio.");
      }
      for (const numericField of ["qty", "price", "value"]) {
        if (!isOptionalNonNegativeNumber(record[numericField])) {
          pushError(
            numericField,
            "INVALID_RANGE",
            `Campo '${numericField}' do pedido deve ser numérico e não negativo.`,
          );
        }
      }
      if (
        record.status !== undefined &&
        record.status !== "" &&
        !["Aberto", "Parcial", "Recebido", "Cancelado"].includes(record.status)
      ) {
        pushError("status", "INVALID_ENUM", "Status financeiro do pedido inválido.");
      }
      if (
        record.deliveryStatus !== undefined &&
        record.deliveryStatus !== "" &&
        !["Pedido", "Nao entregue", "Entregue", "Em carregamento", "Saiu para entrega"].includes(
          record.deliveryStatus,
        )
      ) {
        pushError("deliveryStatus", "INVALID_ENUM", "Status de entrega do pedido inválido.");
      }
      if (
        record.freightType !== undefined &&
        record.freightType !== "" &&
        !["entrega", "retorno"].includes(record.freightType)
      ) {
        pushError("freightType", "INVALID_ENUM", "Tipo de frete do pedido inválido.");
      }
      for (const itemsKey of ["items", "directLoadItems"]) {
        if (record[itemsKey] === undefined) continue;
        if (!Array.isArray(record[itemsKey])) {
          pushError(itemsKey, "INVALID_TYPE", `Campo '${itemsKey}' deve ser uma lista.`);
          continue;
        }
        record[itemsKey].forEach((sub, idx) => {
          if (!isPlainObject(sub)) {
            pushError(`${itemsKey}[${idx}]`, "INVALID_TYPE", "Item do pedido inválido.");
            return;
          }
          for (const f of ["qty", "price", "value"]) {
            if (!isOptionalNonNegativeNumber(sub[f])) {
              pushError(
                `${itemsKey}[${idx}].${f}`,
                "INVALID_RANGE",
                `Campo '${f}' do item deve ser numérico e não negativo.`,
              );
            }
          }
        });
      }
      break;
    }

    case "customers": {
      const validType = ["string", "number"].includes(typeof record.document);
      const document = validType ? String(record.document) : "";
      const digits = document.replace(/\D/g, "");
      if (digits && documents.has(digits)) {
        pushError("document", "DUPLICATE_DOCUMENT", "Cliente repetido no mesmo lote.");
      }
      if (digits) documents.add(digits);
      // Em uma substituição só o banco pode distinguir o histórico inalterado.
      if (
        (record.document !== undefined && !validType) ||
        (!fullList &&
          (!/^[0-9./\s-]+$/.test(document) ||
            /^\s*-/.test(document) ||
            ![11, 14].includes(digits.length)))
      ) {
        pushError("document", "INVALID_DOCUMENT", "Informe um CPF com 11 ou CNPJ com 14 dígitos.");
      }
      if (typeof record.name !== "string" || !record.name.trim()) {
        pushError("name", "INVALID_NAME", "Informe o nome do cliente.");
      }
      if (
        (record.payment != null && typeof record.payment !== "string") ||
        (record.paymentTerm != null && typeof record.paymentTerm !== "string")
      ) {
        pushError("payment", "INVALID_TYPE", "Forma e prazo de pagamento devem ser texto.");
      } else if (!fullList && record.paymentTerm?.trim() && !record.payment?.trim()) {
        pushError(
          "payment",
          "REQUIRED_PAYMENT",
          "Informe a forma de pagamento para o prazo do cliente.",
        );
      }
      if (record.lastPrices !== undefined && record.lastPrices !== null) {
        if (!isPlainObject(record.lastPrices)) {
          pushError("lastPrices", "INVALID_TYPE", "Histórico lastPrices deve ser um objeto.");
        } else {
          for (const [prodKey, priceVal] of Object.entries(record.lastPrices)) {
            const price = toFiniteNumber(priceVal);
            if (!prodKey.trim() || price === null || price < 0) {
              pushError(
                `lastPrices.${prodKey}`,
                "INVALID_RANGE",
                "Último preço do cliente deve ser numérico e não negativo.",
              );
            }
          }
        }
      }
      break;
    }

    case "stock": {
      if (record.product !== undefined && typeof record.product !== "string") {
        pushError("product", "INVALID_TYPE", "Nome do produto deve ser texto.");
      }
      if (!isOptionalNonNegativeNumber(record.min)) {
        pushError("min", "INVALID_RANGE", "Estoque mínimo deve ser numérico e não negativo.");
      }
      if (!isOptionalFiniteNumber(record.qty)) {
        pushError("qty", "INVALID_TYPE", "Quantidade do produto deve ser numérica.");
      }
      if (record.locations !== undefined) {
        if (!isPlainObject(record.locations)) {
          pushError("locations", "INVALID_TYPE", "Saldos por unidade devem ser um objeto.");
        } else {
          for (const [loc, locQty] of Object.entries(record.locations)) {
            if (!isOptionalFiniteNumber(locQty)) {
              pushError(`locations.${loc}`, "INVALID_TYPE", "Saldo da unidade deve ser numérico.");
            }
          }
        }
      }
      break;
    }

    case "stockEntries": {
      if (!isOptionalFiniteNumber(record.quantity)) {
        pushError("quantity", "INVALID_TYPE", "Quantidade da entrada deve ser numérica.");
      }
      if (
        record.movementType !== undefined &&
        record.movementType !== null &&
        record.movementType !== "" &&
        !["entrada", "saida", "ajuste"].includes(record.movementType)
      ) {
        pushError("movementType", "INVALID_ENUM", "Tipo de movimento de estoque inválido.");
      }
      if (record.allocations !== undefined) {
        if (!Array.isArray(record.allocations)) {
          pushError("allocations", "INVALID_TYPE", "Alocações da entrada devem ser uma lista.");
        } else {
          record.allocations.forEach((alloc, idx) => {
            if (!isPlainObject(alloc)) {
              pushError(`allocations[${idx}]`, "INVALID_TYPE", "Alocação inválida.");
              return;
            }
            if (alloc.type !== undefined && !["order", "stock"].includes(alloc.type)) {
              pushError(
                `allocations[${idx}].type`,
                "INVALID_ENUM",
                "Tipo de alocação deve ser 'order' ou 'stock'.",
              );
            }
            const allocQty = toFiniteNumber(alloc.qty);
            if (allocQty === null || allocQty <= 0) {
              pushError(
                `allocations[${idx}].qty`,
                "INVALID_RANGE",
                "Quantidade alocada deve ser maior que zero.",
              );
            }
          });
        }
      }
      break;
    }

    case "movements": {
      if (!isOptionalFiniteNumber(record.qty)) {
        pushError("qty", "INVALID_TYPE", "Quantidade da movimentação deve ser numérica.");
      }
      break;
    }

    case "notes": {
      if (!isOptionalNonNegativeNumber(record.items)) {
        pushError("items", "INVALID_RANGE", "Quantidade de itens da nota deve ser não negativa.");
      }
      break;
    }

    case "receivables": {
      if (!isOptionalNonNegativeNumber(record.value)) {
        pushError("value", "INVALID_RANGE", "Valor da parcela deve ser numérico e não negativo.");
      }
      if (!isOptionalNonNegativeNumber(record.paidValue)) {
        pushError(
          "paidValue",
          "INVALID_RANGE",
          "Valor pago da parcela deve ser numérico e não negativo.",
        );
      }
      if (
        record.status !== undefined &&
        record.status !== "" &&
        !["Aberto", "Parcial", "Recebido", "Cancelado"].includes(record.status)
      ) {
        pushError("status", "INVALID_ENUM", "Status do recebível inválido.");
      }
      break;
    }

    case "financialAccounts": {
      if (!isOptionalFiniteNumber(record.balance)) {
        pushError("balance", "INVALID_TYPE", "Saldo da conta financeira deve ser numérico.");
      }
      break;
    }

    case "freightRates": {
      if (
        record.type !== undefined &&
        record.type !== "" &&
        !["entrega", "retorno", "galpao"].includes(record.type)
      ) {
        pushError("type", "INVALID_ENUM", "Modalidade de frete inválida.");
      }
      if (!isOptionalNonNegativeNumber(record.value)) {
        pushError("value", "INVALID_RANGE", "Valor do frete deve ser numérico e não negativo.");
      }
      break;
    }

    case "sellerCities": {
      if (typeof record.city !== "string" || !record.city.trim()) {
        pushError("city", "REQUIRED", "Cidade da carteira é obrigatória.");
      }
      if (typeof record.salesperson !== "string" || !record.salesperson.trim()) {
        pushError("salesperson", "REQUIRED", "Vendedor da carteira é obrigatório.");
      }
      break;
    }

    case "paymentRules": {
      if (
        record.type !== undefined &&
        record.type !== "" &&
        !["city", "seller", "customer"].includes(record.type)
      ) {
        pushError("type", "INVALID_ENUM", "Tipo de regra de pagamento inválido.");
      }
      break;
    }
  }
}

export function validateWorkspaceLoadQuery(searchParams) {
  const rawRevision = searchParams.get("knownRevision");
  if (rawRevision === null || rawRevision === "") {
    return { ok: true, value: { knownRevision: null } };
  }
  if (!/^\d+$/.test(rawRevision.trim())) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_QUERY_PARAM",
      message: "Parâmetro 'knownRevision' deve ser um inteiro não negativo.",
      details: [
        {
          field: "knownRevision",
          code: "INVALID_INTEGER",
          message: "Informe uma revisão numérica inteira >= 0.",
        },
      ],
    };
  }
  const parsed = Number(rawRevision.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_QUERY_PARAM",
      message: "Parâmetro 'knownRevision' fora do intervalo permitido.",
      details: [
        {
          field: "knownRevision",
          code: "OUT_OF_RANGE",
          message: "Revisão fora do limite inteiro seguro.",
        },
      ],
    };
  }
  return { ok: true, value: { knownRevision: parsed } };
}

export function validateWorkspaceMutationPayload(rawPayload, headerIdempotencyKey = "") {
  if (!isPlainObject(rawPayload)) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      message: "O corpo da requisição deve ser um objeto JSON válido.",
      details: [],
    };
  }

  const sanitized = cleanObject(rawPayload);
  if (!sanitized) return INVALID_JSON;
  const details = [];

  const expectedRevision = sanitized.expectedRevision;
  if (
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    details.push({
      field: "expectedRevision",
      code: "REQUIRED_INTEGER",
      message: "Informe 'expectedRevision' como inteiro não negativo.",
    });
  }

  const candidateKey =
    headerIdempotencyKey || (sanitized.idempotencyKey !== undefined ? sanitized.idempotencyKey : "");
  let idempotencyKey = null;
  if (candidateKey !== "" && candidateKey !== null && candidateKey !== undefined) {
    if (
      typeof candidateKey !== "string" ||
      !candidateKey.trim() ||
      candidateKey.trim().length > 128 ||
      !/^[\x21-\x7E]+$/.test(candidateKey.trim())
    ) {
      details.push({
        field: "idempotencyKey",
        code: "INVALID_IDEMPOTENCY_KEY",
        message: "Chave de idempotência deve ter entre 1 e 128 caracteres ASCII visíveis.",
      });
    } else {
      idempotencyKey = candidateKey.trim();
    }
  }

  const changes = sanitized.changes;
  if (!isPlainObject(changes) || Object.keys(changes).length === 0) {
    details.push({
      field: "changes",
      code: "REQUIRED_OBJECT",
      message: "Informe 'changes' como objeto JSON com pelo menos uma alteração.",
    });
  } else {
    for (const [key, value] of Object.entries(changes)) {
      if (key === "usersConfig") {
        details.push({
          field: "changes.usersConfig",
          code: "FORBIDDEN_FIELD",
          message: "Acessos devem ser alterados pelo endpoint dedicado de perfis.",
        });
        continue;
      }

      if (!ALLOWED_WORKSPACE_KEYS.has(key)) {
        details.push({
          field: `changes.${key}`,
          code: "UNKNOWN_STATE_KEY",
          message: `Chave de estado desconhecida ou não permitida: '${key}'.`,
        });
        continue;
      }

      if (COLLECTION_STATE_KEYS.has(key)) {
        const batch = { fullList: Array.isArray(value), documents: new Set() };
        if (Array.isArray(value)) {
          value.forEach((record, index) => {
            validateDomainRecord(key, record, `changes.${key}[${index}]`, details, batch);
          });
        } else if (isPlainObject(value)) {
          if ("upserts" in value) {
            if (
              !["orders", "customers", "stockEntries", "receivables"].includes(key) ||
              Object.keys(value).length !== 1 ||
              !Array.isArray(value.upserts) ||
              value.upserts.length < 1 ||
              value.upserts.length > 500
            ) {
              details.push({
                field: "changes." + key,
                code: "INVALID_UPSERT",
                message: "Lote de registros inválido.",
              });
            } else {
              value.upserts.forEach((record, index) => {
                validateDomainRecord(
                  key,
                  record,
                  "changes." + key + ".upserts[" + index + "]",
                  details,
                  batch,
                );
              });
            }
            continue;
          }
          const len = value.length;
          const items = value.items;
          if (!Number.isSafeInteger(len) || len < 0 || !Array.isArray(items)) {
            details.push({
              field: `changes.${key}`,
              code: "INVALID_COLLECTION_PATCH",
              message: "Patch posicional deve conter 'length' inteiro >= 0 e lista 'items'.",
            });
            continue;
          }
          const seenOrdinals = new Set();
          items.forEach((entry, idx) => {
            const itemPath = `changes.${key}.items[${idx}]`;
            if (
              !isPlainObject(entry) ||
              !Number.isSafeInteger(entry.ordinal) ||
              entry.ordinal < 0 ||
              entry.ordinal >= len ||
              !("payload" in entry)
            ) {
              details.push({
                field: itemPath,
                code: "INVALID_PATCH_ORDINAL",
                message: "Posição do patch inválida ou fora do tamanho da coleção.",
              });
              return;
            }
            if (seenOrdinals.has(entry.ordinal)) {
              details.push({
                field: `${itemPath}.ordinal`,
                code: "DUPLICATE_PATCH_ORDINAL",
                message: "Posição duplicada no patch da coleção.",
              });
              return;
            }
            seenOrdinals.add(entry.ordinal);
            validateDomainRecord(key, entry.payload, `${itemPath}.payload`, details, batch);
          });
        } else {
          details.push({
            field: `changes.${key}`,
            code: "INVALID_COLLECTION",
            message: `Coleção '${key}' deve ser uma lista ou patch posicional válido.`,
          });
        }
        continue;
      }

      if (STRING_ARRAY_STATE_KEYS.has(key)) {
        if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
          details.push({
            field: `changes.${key}`,
            code: "INVALID_STRING_ARRAY",
            message: `Campo '${key}' deve ser uma lista de textos.`,
          });
        }
        continue;
      }

      if (key === "deletedOrders") {
        if (!Array.isArray(value) || value.some((item) => !isPlainObject(item))) {
          details.push({
            field: "changes.deletedOrders",
            code: "INVALID_ARRAY",
            message: "Histórico de pedidos excluídos deve ser uma lista de objetos.",
          });
        }
        continue;
      }

      if (key === "stockLockDate") {
        if (typeof value !== "string" || (value !== "" && !isValidIsoDate(value))) {
          details.push({
            field: "changes.stockLockDate",
            code: "INVALID_DATE",
            message: "Data de trava de estoque deve ser vazia ou estar no formato YYYY-MM-DD.",
          });
        }
        continue;
      }

      if (key === "manualStockSequence") {
        if (!Number.isSafeInteger(value) || value < 0) {
          details.push({
            field: "changes.manualStockSequence",
            code: "INVALID_INTEGER",
            message: "Sequência de estoque manual deve ser um inteiro >= 0.",
          });
        }
        continue;
      }

      if (key === "dashboardLockOverrides" || key === "freightTypes") {
        if (!isPlainObject(value)) {
          details.push({
            field: `changes.${key}`,
            code: "INVALID_OBJECT",
            message: `Campo '${key}' deve ser um objeto JSON.`,
          });
        }
        continue;
      }

      if (key === "dashboardLocked") {
        if (typeof value !== "boolean") {
          details.push({
            field: "changes.dashboardLocked",
            code: "INVALID_BOOLEAN",
            message: "Campo 'dashboardLocked' deve ser booleano.",
          });
        }
        continue;
      }

      if (VERSION_FLAG_STATE_KEYS.has(key)) {
        if (typeof value !== "string") {
          details.push({
            field: `changes.${key}`,
            code: "INVALID_STRING",
            message: `Marcador de versão '${key}' deve ser texto.`,
          });
        }
      }
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      status: 422,
      code: "VALIDATION_ERROR",
      message: details[0].message,
      details,
    };
  }

  return {
    ok: true,
    value: {
      expectedRevision,
      changes,
      idempotencyKey,
    },
  };
}

export function validateProfilesUpdatePayload(rawPayload) {
  if (!isPlainObject(rawPayload)) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      message: "O corpo da requisição deve ser um objeto JSON válido.",
      details: [],
    };
  }

  const sanitized = cleanObject(rawPayload);
  if (!sanitized) return INVALID_JSON;
  const details = [];

  if (
    typeof sanitized.expectedRevision !== "number" ||
    !Number.isSafeInteger(sanitized.expectedRevision) ||
    sanitized.expectedRevision < 0
  ) {
    details.push({
      field: "expectedRevision",
      code: "REQUIRED_INTEGER",
      message: "Informe 'expectedRevision' como inteiro não negativo.",
    });
  }

  if (!Array.isArray(sanitized.profiles) || sanitized.profiles.length === 0) {
    details.push({
      field: "profiles",
      code: "REQUIRED_ARRAY",
      message: "Informe pelo menos um perfil de acesso para atualizar.",
    });
  } else {
    sanitized.profiles.forEach((item, idx) => {
      const path = `profiles[${idx}]`;
      if (!isPlainObject(item)) {
        details.push({
          field: path,
          code: "INVALID_OBJECT",
          message: "Item de acesso deve ser um objeto JSON.",
        });
        return;
      }
      if (typeof item.user !== "string" || !item.user.trim()) {
        details.push({
          field: `${path}.user`,
          code: "REQUIRED",
          message: "Identificador 'user' do perfil é obrigatório.",
        });
      }
      if (item.name !== undefined && typeof item.name !== "string") {
        details.push({
          field: `${path}.name`,
          code: "INVALID_STRING",
          message: "Nome do usuário deve ser texto.",
        });
      }
      if (item.role !== undefined && typeof item.role !== "string") {
        details.push({
          field: `${path}.role`,
          code: "INVALID_STRING",
          message: "Perfil do usuário deve ser texto.",
        });
      }
      if (item.active !== undefined && typeof item.active !== "boolean") {
        details.push({
          field: `${path}.active`,
          code: "INVALID_BOOLEAN",
          message: "Estado 'active' deve ser estritamente booleano.",
        });
      }
      if (item.permissions !== undefined) {
        if (!isPlainObject(item.permissions)) {
          details.push({
            field: `${path}.permissions`,
            code: "INVALID_OBJECT",
            message: "Mapa de permissões deve ser um objeto JSON.",
          });
        } else {
          for (const [permKey, permVal] of Object.entries(item.permissions)) {
            if (typeof permVal !== "boolean") {
              details.push({
                field: `${path}.permissions.${permKey}`,
                code: "INVALID_BOOLEAN",
                message: `Permissão '${permKey}' deve ser booleana.`,
              });
            }
          }
        }
      }
    });
  }

  if (details.length > 0) {
    return {
      ok: false,
      status: 422,
      code: "VALIDATION_ERROR",
      message: details[0].message,
      details,
    };
  }

  return {
    ok: true,
    value: {
      expectedRevision: sanitized.expectedRevision,
      profiles: sanitized.profiles,
    },
  };
}

export function validateRelationalQueryParams(resource, searchParams) {
  const details = [];
  const filters = {};

  const readOptionalDate = (param) => {
    const val = searchParams.get(param);
    if (val === null || val === "") return;
    if (!isValidIsoDate(val.trim())) {
      details.push({
        field: param,
        code: "INVALID_DATE",
        message: `Parâmetro '${param}' deve estar no formato YYYY-MM-DD.`,
      });
      return;
    }
    filters[param] = val.trim();
  };

  const readOptionalUuid = (param) => {
    const val = searchParams.get(param);
    if (val === null || val === "") return;
    if (!isValidUuid(val.trim())) {
      details.push({
        field: param,
        code: "INVALID_UUID",
        message: `Parâmetro '${param}' deve ser um UUID válido.`,
      });
      return;
    }
    filters[param] = val.trim();
  };

  const readPagination = () => {
    const rawLimit = searchParams.get("limite");
    if (rawLimit !== null && rawLimit !== "") {
      const limit = Number(rawLimit.trim());
      if (!/^\d+$/.test(rawLimit.trim()) || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
        details.push({
          field: "limite",
          code: "INVALID_RANGE",
          message: "Parâmetro 'limite' deve ser um inteiro entre 1 e 5000.",
        });
      } else {
        filters.limite = limit;
      }
    }
    const rawOffset = searchParams.get("offset");
    if (rawOffset !== null && rawOffset !== "") {
      const offset = Number(rawOffset.trim());
      if (!/^\d+$/.test(rawOffset.trim()) || !Number.isSafeInteger(offset) || offset < 0) {
        details.push({
          field: "offset",
          code: "INVALID_RANGE",
          message: "Parâmetro 'offset' deve ser um inteiro >= 0.",
        });
      } else {
        filters.offset = offset;
      }
    }
  };

  switch (resource) {
    case "pedidos_relatorio": {
      const produto = searchParams.get("produto");
      if (produto !== null && produto.trim() !== "") {
        filters.produto = sanitizePayload(produto.trim());
      }
      readOptionalDate("dataInicio");
      readOptionalDate("dataFim");
      readOptionalUuid("vendedorId");
      const statusEntrega = searchParams.get("statusEntrega");
      if (statusEntrega !== null && statusEntrega !== "") {
        if (!["Pedido", "Nao entregue", "Entregue"].includes(statusEntrega.trim())) {
          details.push({
            field: "statusEntrega",
            code: "INVALID_ENUM",
            message: "Parâmetro 'statusEntrega' inválido.",
          });
        } else {
          filters.statusEntrega = statusEntrega.trim();
        }
      }
      readPagination();
      break;
    }

    case "media_ponderada_vendas": {
      const cidade = searchParams.get("cidade");
      if (cidade !== null && cidade.trim() !== "") {
        filters.cidade = sanitizePayload(cidade.trim());
      }
      const multiProdutos = searchParams.getAll("produto");
      const csvProdutos = searchParams.get("produtos");
      const combined = [...multiProdutos, ...(csvProdutos ? csvProdutos.split(",") : [])]
        .map((item) => sanitizePayload(item.trim()))
        .filter(Boolean);
      if (combined.length > 0) {
        filters.produtos = combined;
      }
      readOptionalDate("dataInicio");
      readOptionalDate("dataFim");
      break;
    }

    case "saldos_estoque": {
      const unidade = searchParams.get("unidade");
      if (unidade !== null && unidade !== "") {
        if (!["Divinopolis", "Arcos"].includes(unidade.trim())) {
          details.push({
            field: "unidade",
            code: "INVALID_ENUM",
            message: "Parâmetro 'unidade' deve ser 'Divinopolis' ou 'Arcos'.",
          });
        } else {
          filters.unidade = unidade.trim();
        }
      }
      readOptionalUuid("produtoId");
      break;
    }

    case "recebiveis_resumo": {
      const status = searchParams.get("status");
      if (status !== null && status !== "") {
        if (!["Aberto", "Parcial", "Recebido", "Cancelado"].includes(status.trim())) {
          details.push({
            field: "status",
            code: "INVALID_ENUM",
            message: "Parâmetro 'status' do recebível inválido.",
          });
        } else {
          filters.status = status.trim();
        }
      }
      readOptionalUuid("vendedorId");
      readOptionalDate("vencimentoInicio");
      readOptionalDate("vencimentoFim");
      readPagination();
      break;
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_QUERY_PARAM",
      message: details[0].message,
      details,
    };
  }

  return { ok: true, value: filters };
}
