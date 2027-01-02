import { normalizeSearch } from "../shared/format.js";

export const contactTypeLabels = {
  presencial: "Presencial",
  telefone: "Telefone",
  whatsapp: "WhatsApp",
  outro: "Outro",
};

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

export function buildCustomerTimeline(historico = [], { customerName = "" } = {}) {
  const rows = Array.isArray(historico) ? historico : [];
  const filter = normalizeSearch(customerName);
  return rows
    .filter((row) => !filter || normalizeSearch(row.cliente) === filter)
    .map((row) => {
      const hasQuote = Boolean(row.pesquisa);
      return {
        id: row.pesquisa || row.id,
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
