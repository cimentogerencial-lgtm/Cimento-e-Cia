import {
  isPlainObject,
  isValidIsoDate,
  isValidUuid,
} from "../../supabase/functions/_shared/payload-validation.mjs";
import { InvalidInput } from "./operations.js";

const contactTypes = new Set(["presencial", "telefone", "whatsapp", "outro"]);
const purchaseModes = new Set(["CIF", "FOB", "RETIRA", "OUTRO"]);
const filterKeys = new Set([
  "inicio",
  "fim",
  "cliente",
  "cidade",
  "regiao",
  "vendedor",
  "produto",
  "marca",
]);

function badRequest(code, message, details = []) {
  throw new InvalidInput({ status: 400, code, message, details });
}

function unprocessable(message, details = []) {
  throw new InvalidInput({ status: 422, code: "VALIDATION_ERROR", message, details });
}

function cleanText(value, maxLength = 200) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function dedupTextKey(value) {
  return cleanText(value, 150)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function hasDuplicateQuoteInVisit(items) {
  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = [
      dedupTextKey(item.marca),
      Number(item.preco).toFixed(4),
      dedupTextKey(item.concorrente),
    ].join("|");
    if (seen.has(key)) return i;
    seen.add(key);
  }
  return -1;
}

export function validateCommercialFilters(rawFilters = {}) {
  if (rawFilters === null || rawFilters === undefined) return {};
  if (!isPlainObject(rawFilters)) {
    badRequest("INVALID_FILTERS", "Filtros comerciais inválidos.");
  }
  const unknown = Object.keys(rawFilters).filter((key) => !filterKeys.has(key));
  if (unknown.length) {
    badRequest("INVALID_FILTERS", "Filtro comercial desconhecido.");
  }
  const clean = {};
  for (const dateField of ["inicio", "fim"]) {
    const value = rawFilters[dateField];
    if (value != null && value !== "") {
      if (!isValidIsoDate(value)) {
        unprocessable(`Data '${dateField}' inválida.`, [
          { field: dateField, code: "INVALID_DATE", message: "Use o formato YYYY-MM-DD." },
        ]);
      }
      clean[dateField] = value;
    }
  }
  if (clean.inicio && clean.fim && clean.inicio > clean.fim) {
    unprocessable("A data inicial não pode ser maior que a data final.", [
      { field: "inicio", code: "INVALID_RANGE", message: "Período inválido." },
    ]);
  }
  for (const uuidField of ["cliente", "cidade", "regiao", "vendedor", "produto", "marca"]) {
    const value = rawFilters[uuidField];
    if (value != null && value !== "") {
      if (!isValidUuid(value)) {
        unprocessable(`Identificador '${uuidField}' inválido.`, [
          { field: uuidField, code: "INVALID_UUID", message: "Identificador inválido." },
        ]);
      }
      clean[uuidField] = value.trim();
    }
  }
  return clean;
}

export async function commercialPage({ body, rpc }) {
  const input = body ?? {};
  if (!isPlainObject(input)) {
    badRequest("INVALID_PAGE", "Parâmetros de consulta inválidos.");
  }
  const allowedBody = new Set(["offset", "day", "filters", "search", "mode", "knownRevision"]);
  if (Object.keys(input).some((key) => !allowedBody.has(key))) {
    badRequest("INVALID_PAGE", "Parâmetros de consulta inválidos.");
  }
  const filters = validateCommercialFilters(input.filters);
  const [catalogRaw, queryRaw] = await Promise.all([
    rpc("cimento_comercial", { p_acao: "catalogo", p_dados: {} }),
    rpc("cimento_comercial", { p_acao: "consulta", p_dados: filters }),
  ]);
  const workspace = catalogRaw?.perfil ? null : await rpc("cimento_api_load", {});
  const profile = catalogRaw?.perfil || workspace?.profile;
  if (profile?.administrator !== true && profile?.permissions?.comercial !== true) {
    throw new InvalidInput({
      status: 403,
      code: "FORBIDDEN",
      message: "Sem acesso ao módulo Comercial.",
    });
  }
  const catalog = {
    clientes: Array.isArray(catalogRaw?.clientes) ? catalogRaw.clientes : [],
    cidades: Array.isArray(catalogRaw?.cidades) ? catalogRaw.cidades : [],
    vendedores: Array.isArray(catalogRaw?.vendedores) ? catalogRaw.vendedores : [],
    produtos: Array.isArray(catalogRaw?.produtos) ? catalogRaw.produtos : [],
    marcas: Array.isArray(catalogRaw?.marcas) ? catalogRaw.marcas : [],
    concorrentes: Array.isArray(catalogRaw?.concorrentes) ? catalogRaw.concorrentes : [],
    regioes: Array.isArray(catalogRaw?.regioes) ? catalogRaw.regioes : [],
    carteiras: Array.isArray(catalogRaw?.carteiras) ? catalogRaw.carteiras : [],
    pracas: Array.isArray(catalogRaw?.pracas) ? catalogRaw.pracas : [],
  };
  const revision = catalogRaw?.perfil
    ? Number.isSafeInteger(catalogRaw?.revisao)
      ? catalogRaw.revisao
      : 0
    : Number.isSafeInteger(workspace?.revision)
      ? workspace.revision
      : 0;
  const usersConfig = Array.isArray(workspace?.state?.usersConfig)
    ? workspace.state.usersConfig
    : profile
      ? [profile]
      : [];
  return {
    revision,
    partial: false,
    profile,
    state: {
      usersConfig,
    },
    commercial: {
      catalog,
      historico: Array.isArray(queryRaw?.historico) ? queryRaw.historico : [],
      medias: Array.isArray(queryRaw?.medias) ? queryRaw.medias : [],
      filters,
    },
  };
}

export function registerVisit({ body, idempotencyKey, rpc }) {
  if (typeof idempotencyKey !== "string" || !/^[!-~]{1,128}$/.test(idempotencyKey)) {
    badRequest("MISSING_IDEMPOTENCY_KEY", "Informe a chave da operação.");
  }
  if (!isPlainObject(body)) {
    badRequest("INVALID_PAYLOAD", "Corpo da visita inválido.");
  }
  const allowed = new Set(["id", "cliente", "vendedor", "cidade", "data", "tipo", "obs", "itens"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    badRequest("INVALID_PAYLOAD", "Campos não suportados na visita.");
  }

  const details = [];
  if (!isValidUuid(body.id)) {
    details.push({ field: "id", code: "INVALID_UUID", message: "Protocolo da visita inválido." });
  }
  for (const field of ["cliente", "vendedor", "cidade"]) {
    if (!isValidUuid(body[field])) {
      details.push({ field, code: "REQUIRED_UUID", message: `Selecione ${field} válido.` });
    }
  }
  if (!isValidIsoDate(body.data)) {
    details.push({ field: "data", code: "INVALID_DATE", message: "Informe a data da visita." });
  }
  if (!contactTypes.has(body.tipo)) {
    details.push({ field: "tipo", code: "INVALID_ENUM", message: "Tipo de contato inválido." });
  }
  if (body.obs !== undefined && typeof body.obs !== "string") {
    details.push({ field: "obs", code: "INVALID_TYPE", message: "Observação inválida." });
  }
  const rawItems = body.itens === undefined ? [] : body.itens;
  if (!Array.isArray(rawItems) || rawItems.length > 200) {
    details.push({ field: "itens", code: "INVALID_TYPE", message: "Lista de cotações inválida." });
  }

  const cleanItems = [];
  if (Array.isArray(rawItems)) {
    const itemAllowed = new Set([
      "produto",
      "marca",
      "concorrente",
      "preco",
      "modalidade",
      "frete",
      "obs",
    ]);
    rawItems.forEach((item, index) => {
      const prefix = `itens[${index}]`;
      if (!isPlainObject(item) || Object.keys(item).some((key) => !itemAllowed.has(key))) {
        details.push({ field: prefix, code: "INVALID_TYPE", message: "Item de pesquisa inválido." });
        return;
      }
      if (!isValidUuid(item.produto)) {
        details.push({
          field: `${prefix}.produto`,
          code: "INVALID_UUID",
          message: "Selecione o produto.",
        });
      }
      const marca = cleanText(item.marca, 150);
      if (!marca) {
        details.push({
          field: `${prefix}.marca`,
          code: "REQUIRED",
          message: "Informe a marca.",
        });
      }
      const concorrente = cleanText(item.concorrente, 150);
      if (!concorrente) {
        details.push({
          field: `${prefix}.concorrente`,
          code: "REQUIRED",
          message: "Informe o fornecedor/concorrente.",
        });
      }
      const frete = cleanText(item.frete, 150);
      if (!frete) {
        details.push({
          field: `${prefix}.frete`,
          code: "REQUIRED",
          message: "Informe o tipo de frete.",
        });
      }
      if (!purchaseModes.has(item.modalidade)) {
        details.push({
          field: `${prefix}.modalidade`,
          code: "INVALID_ENUM",
          message: "Modalidade inválida (CIF, FOB, RETIRA ou OUTRO).",
        });
      }
      const preco = Number(item.preco);
      if (
        typeof item.preco !== "number" ||
        !Number.isFinite(preco) ||
        preco <= 0 ||
        preco >= 1e7 ||
        Math.abs(preco - Number(preco.toFixed(4))) > 1e-9
      ) {
        details.push({
          field: `${prefix}.preco`,
          code: "INVALID_RANGE",
          message: "Informe um preço positivo com até 4 casas decimais.",
        });
      }
      if (item.obs !== undefined && typeof item.obs !== "string") {
        details.push({
          field: `${prefix}.obs`,
          code: "INVALID_TYPE",
          message: "Observação do item inválida.",
        });
      }
      cleanItems.push({
        produto: typeof item.produto === "string" ? item.produto.trim() : "",
        marca,
        concorrente,
        preco,
        modalidade: item.modalidade,
        frete,
        obs: typeof item.obs === "string" ? item.obs.trim().slice(0, 1000) : "",
      });
    });
  }

  if (details.length) {
    unprocessable("Confira os dados da visita e das pesquisas.", details);
  }

  const duplicateIndex = hasDuplicateQuoteInVisit(cleanItems);
  if (duplicateIndex >= 0) {
    throw new InvalidInput({
      status: 409,
      code: "DUPLICATE_QUOTE",
      message:
        "Cotação repetida para o mesmo cliente, data, marca, preço e concorrente na mesma visita.",
      details: [
        { field: `itens[${duplicateIndex}]`, code: "DUPLICATE_QUOTE", message: "Registro duplicado." },
      ],
    });
  }

  return rpc("cimento_comercial", {
    p_acao: "visitas",
    p_dados: {
      id: body.id.trim(),
      cliente: body.cliente.trim(),
      vendedor: body.vendedor.trim(),
      cidade: body.cidade.trim(),
      data: body.data,
      tipo: body.tipo,
      obs: typeof body.obs === "string" ? body.obs.trim().slice(0, 2000) : "",
      itens: cleanItems,
    },
  });
}

export function saveTerritory({ body, rpc }) {
  if (!isPlainObject(body)) {
    badRequest("INVALID_PAYLOAD", "Dados do território inválidos.");
  }
  const allowed = new Set(["cidade", "nome", "vendedor", "remover"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    badRequest("INVALID_PAYLOAD", "Campos não suportados no território.");
  }
  const nome = cleanText(body.nome, 120);
  const details = [];
  if (!isValidUuid(body.cidade)) {
    details.push({ field: "cidade", code: "INVALID_UUID", message: "Selecione uma cidade válida." });
  }
  if (!nome) {
    details.push({ field: "nome", code: "REQUIRED", message: "Informe a região de preço." });
  }
  if (
    body.vendedor !== undefined &&
    body.vendedor !== null &&
    body.vendedor !== "" &&
    !isValidUuid(body.vendedor)
  ) {
    details.push({ field: "vendedor", code: "INVALID_UUID", message: "Vendedor inválido." });
  }
  if (body.remover !== undefined && typeof body.remover !== "boolean") {
    details.push({ field: "remover", code: "INVALID_TYPE", message: "Parâmetro 'remover' inválido." });
  }
  if (details.length) {
    unprocessable("Confira cidade, região e vendedor.", details);
  }
  const payload = {
    cidade: body.cidade.trim(),
    nome,
    ...(body.vendedor ? { vendedor: body.vendedor.trim() } : {}),
    ...(body.remover ? { remover: "true" } : {}),
  };
  return rpc("cimento_comercial", { p_acao: "territorios", p_dados: payload });
}

export async function exportCommercial({ body, rpc }) {
  if (!isPlainObject(body)) {
    badRequest("INVALID_PAYLOAD", "Parâmetros de exportação inválidos.");
  }
  const allowed = new Set(["modo", "filters"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    badRequest("INVALID_PAYLOAD", "Campos não suportados na exportação comercial.");
  }
  const modo = body.modo;
  if (!["interna", "fabrica"].includes(modo)) {
    unprocessable("Escolha o modo de exportação 'interna' ou 'fabrica'.", [
      { field: "modo", code: "INVALID_ENUM", message: "Modo inválido." },
    ]);
  }
  const filters = validateCommercialFilters(body.filters);
  const queryRaw = await rpc("cimento_comercial", { p_acao: "consulta", p_dados: filters });
  const historico = Array.isArray(queryRaw?.historico) ? queryRaw.historico : [];
  const medias = Array.isArray(queryRaw?.medias) ? queryRaw.medias : [];

  if (modo === "fabrica") {
    // Allowlist estrita para impedir vazamento de nome, CNPJ/CPF, vendedor ou observações livres.
    const amostrasAnonimizadas = historico
      .filter((row) => row?.pesquisa)
      .map((row) => ({
        data: row.data || "",
        regiao: row.regiao || "Sem região",
        uf: row.uf || "",
        cidade: row.cidade || "",
        produto: row.produto || "",
        marca: row.marca || "",
        concorrente: row.concorrente || "",
        modalidade: row.modalidade || "",
        frete: row.frete || "",
        preco: Number(row.preco || 0),
        peso: Number(row.peso || 1),
      }));
    return { modo, anonimizado: true, amostras: amostrasAnonimizadas, medias };
  }

  return { modo, anonimizado: false, historico, medias };
}

export function createCompetitor({ body, rpc }) {
  if (!isPlainObject(body)) {
    badRequest("INVALID_PAYLOAD", "Dados do concorrente inválidos.");
  }
  if (Object.keys(body).some((key) => key !== "nome")) {
    badRequest("INVALID_PAYLOAD", "Campos não suportados no cadastro de concorrente.");
  }
  const nome = cleanText(body.nome, 150);
  if (!nome) {
    unprocessable("Informe o nome do concorrente ou fornecedor.", [
      { field: "nome", code: "REQUIRED", message: "Nome obrigatório." },
    ]);
  }
  return rpc("cimento_comercial", { p_acao: "concorrentes", p_dados: { nome } });
}

export function invalidateCommercialQuote({ body, rpc }) {
  if (!isPlainObject(body) || Object.keys(body).some((key) => key !== "id")) {
    badRequest("INVALID_PAYLOAD", "Informe apenas o identificador da pesquisa.");
  }
  if (!isValidUuid(body.id)) {
    unprocessable("Identificador da pesquisa inválido.", [
      { field: "id", code: "INVALID_UUID", message: "UUID inválido." },
    ]);
  }
  return rpc("cimento_comercial", { p_acao: "invalidar", p_dados: { id: body.id.trim() } });
}
