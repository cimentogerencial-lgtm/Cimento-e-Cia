import { normalizeSearch } from "../shared/format.js";

export const contactTypeLabels = {
  presencial: "Presencial",
  telefone: "Telefone",
  whatsapp: "WhatsApp",
  outro: "Outro",
};

export const purchaseModes = ["CIF", "FOB", "RETIRA", "OUTRO"];

export function normalizeCompetitorName(name) {
  return String(name || "")
    .replace(/\s+/g, " ")
    .trim();
}

export function findExistingCompetitor(concorrentes = [], name = "") {
  const key = normalizeSearch(normalizeCompetitorName(name));
  if (!key) return "";
  return (
    (Array.isArray(concorrentes) ? concorrentes : []).find((item) => normalizeSearch(item) === key) || ""
  );
}

export function mergeCompetitorCatalog(concorrentes = [], savedName = "") {
  const clean = normalizeCompetitorName(savedName);
  const map = new Map();
  for (const item of Array.isArray(concorrentes) ? concorrentes : []) {
    const label = normalizeCompetitorName(item);
    const key = normalizeSearch(label);
    if (key && !map.has(key)) map.set(key, label);
  }
  if (clean) {
    const key = normalizeSearch(clean);
    if (!map.has(key)) map.set(key, clean);
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export function formatContactType(type) {
  return contactTypeLabels[type] || "Presencial";
}

export function normalizeCommercialCatalog(catalog = {}) {
  return {
    clientes: Array.isArray(catalog?.clientes) ? catalog.clientes : [],
    cidades: Array.isArray(catalog?.cidades) ? catalog.cidades : [],
    vendedores: Array.isArray(catalog?.vendedores) ? catalog.vendedores : [],
    produtos: Array.isArray(catalog?.produtos) ? catalog.produtos : [],
    marcas: Array.isArray(catalog?.marcas) ? catalog.marcas : [],
    concorrentes: Array.isArray(catalog?.concorrentes) ? catalog.concorrentes : [],
    regioes: Array.isArray(catalog?.regioes) ? catalog.regioes : [],
    carteiras: Array.isArray(catalog?.carteiras) ? catalog.carteiras : [],
    pracas: Array.isArray(catalog?.pracas) ? catalog.pracas : [],
  };
}

export function suggestCityForClient(catalog, clientId) {
  const clean = normalizeCommercialCatalog(catalog);
  const client = clean.clientes.find((item) => item.id === clientId);
  return client?.cidade || "";
}

export function suggestSellerForClientOrCity(catalog, clientId, cityId) {
  const clean = normalizeCommercialCatalog(catalog);
  const client = clean.clientes.find((item) => item.id === clientId);
  if (client?.vendedor) return client.vendedor;
  const targetCity = cityId || client?.cidade || "";
  if (!targetCity) return "";
  const praca = clean.pracas.find((item) => item.cidade === targetCity);
  if (praca?.vendedor) return praca.vendedor;
  const city = clean.cidades.find((item) => item.id === targetCity);
  if (city?.regiao) {
    const carteira = clean.carteiras.find((item) => item.regiao === city.regiao);
    if (carteira?.vendedor) return carteira.vendedor;
  }
  return "";
}

export function validateVisitInput(draft = {}) {
  if (!draft.cliente) return "Selecione o cliente da visita.";
  if (!draft.cidade) return "Selecione a cidade da visita.";
  if (!draft.vendedor) return "Selecione o vendedor responsável.";
  if (!draft.data || !/^\d{4}-\d{2}-\d{2}$/.test(draft.data)) {
    return "Informe a data da visita.";
  }
  if (!Object.hasOwn(contactTypeLabels, draft.tipo)) {
    return "Selecione um tipo de contato válido.";
  }
  return "";
}

export function validateQuoteItem(item = {}, index = 0) {
  const label = `Pesquisa #${index + 1}`;
  if (!item.produto) return `${label}: selecione o produto.`;
  if (!normalizeCompetitorName(item.marca)) return `${label}: informe a marca.`;
  if (!normalizeCompetitorName(item.concorrente)) {
    return `${label}: selecione ou cadastre o fornecedor/concorrente.`;
  }
  const preco = Number(item.preco);
  if (!Number.isFinite(preco) || preco <= 0 || Math.abs(preco - Number(preco.toFixed(4))) > 1e-9) {
    return `${label}: informe um preço positivo válido.`;
  }
  if (!purchaseModes.includes(item.modalidade)) {
    return `${label}: selecione a modalidade (CIF, FOB, RETIRA ou OUTRO).`;
  }
  if (!normalizeCompetitorName(item.frete)) {
    return `${label}: informe o tipo de frete/transporte.`;
  }
  return "";
}

export function quoteDedupKey({ clienteName = "", data = "", marca = "", preco = 0, concorrente = "" }) {
  return [
    normalizeSearch(clienteName),
    String(data || "").trim(),
    normalizeSearch(normalizeCompetitorName(marca)),
    Number(preco || 0).toFixed(4),
    normalizeSearch(normalizeCompetitorName(concorrente)),
  ].join("|");
}

export function findDuplicateQuotes({ clienteName = "", data = "", itens = [], historico = [] }) {
  const existingKeys = new Set(
    (Array.isArray(historico) ? historico : [])
      .filter((row) => row.pesquisa)
      .map((row) =>
        quoteDedupKey({
          clienteName: row.cliente,
          data: row.data,
          marca: row.marca,
          preco: row.preco,
          concorrente: row.concorrente,
        }),
      ),
  );
  const batchKeys = new Set();
  for (let i = 0; i < (Array.isArray(itens) ? itens.length : 0); i++) {
    const item = itens[i];
    const key = quoteDedupKey({
      clienteName,
      data,
      marca: item.marca,
      preco: item.preco,
      concorrente: item.concorrente,
    });
    if (batchKeys.has(key)) {
      return `Pesquisa #${i + 1}: cotação repetida na mesma visita (Cliente + Data + Marca + Preço + Concorrente).`;
    }
    if (clienteName && existingKeys.has(key)) {
      return `Pesquisa #${i + 1}: já existe cotação idêntica registrada para este Cliente + Data + Marca + Preço + Concorrente.`;
    }
    batchKeys.add(key);
  }
  return "";
}

export function validateVisitWithQuotes(draft = {}) {
  const baseError = validateVisitInput(draft);
  if (baseError) return baseError;
  const itens = Array.isArray(draft.itens) ? draft.itens : [];
  for (let i = 0; i < itens.length; i++) {
    const itemError = validateQuoteItem(itens[i], i);
    if (itemError) return itemError;
  }
  return "";
}

export function buildCustomerTimeline(historico = [], { customerName = "" } = {}) {
  const rows = Array.isArray(historico) ? historico : [];
  const filter = normalizeSearch(customerName);
  return rows
    .filter((row) => !filter || normalizeSearch(row.cliente) === filter)
    .map((row) => {
      const hasQuote = Boolean(row.pesquisa);
      return {
        id: row.pesquisa || row.id,
        pesquisaId: row.pesquisa || "",
        visitaId: row.id,
        data: row.data || "",
        tipo: formatContactType(row.tipo),
        cliente: row.cliente || "-",
        documento: row.documento || "",
        vendedor: row.vendedor || "-",
        cidade: row.cidade ? `${row.cidade}${row.uf ? ` / ${row.uf}` : ""}` : "-",
        regiao: row.regiao || "Sem região",
        evento: hasQuote ? "Pesquisa de preço" : "Visita sem cotação",
        resumo: hasQuote
          ? `${row.produto || "-"} · ${row.marca || "-"} (${row.concorrente || "-"}) · ${row.modalidade || "-"}`
          : `Atendimento ${formatContactType(row.tipo).toLowerCase()}`,
        preco: hasQuote ? Number(row.preco || 0) : null,
        frete: row.frete || "",
        observacoes: row.observacao || row.nota || "",
      };
    });
}

export function summarizeTerritories(catalog = {}) {
  const clean = normalizeCommercialCatalog(catalog);
  const regionMap = new Map(clean.regioes.map((regiao) => [regiao.id, regiao.nome]));
  const sellerMap = new Map(clean.vendedores.map((seller) => [seller.id, seller.nome]));
  return clean.cidades.map((cidade) => {
    const regionName = cidade.regiao ? regionMap.get(cidade.regiao) || "Sem região" : "Sem região";
    const portfolioSellers = clean.carteiras
      .filter((entry) => cidade.regiao && entry.regiao === cidade.regiao)
      .map((entry) => ({
        vendedorId: entry.vendedor,
        vendedorNome: sellerMap.get(entry.vendedor) || "-",
        origem: "Região",
      }));
    const citySellers = clean.pracas
      .filter((entry) => entry.cidade === cidade.id)
      .map((entry) => ({
        vendedorId: entry.vendedor,
        vendedorNome: sellerMap.get(entry.vendedor) || "-",
        origem: "Cidade",
      }));
    return {
      cidadeId: cidade.id,
      cidadeNome: cidade.nome,
      regiaoId: cidade.regiao || "",
      regiaoNome: regionName,
      vendedores: [...portfolioSellers, ...citySellers],
    };
  });
}
