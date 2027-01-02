import {
  buildCommercialFactoryExport,
  buildCommercialInternalExport,
  buildCustomerTimeline,
  computeCommercialKpis,
  findDuplicateQuotes,
  findExistingCompetitor,
  mergeCompetitorCatalog,
  normalizeCommercialCatalog,
  normalizeCompetitorName,
  purchaseModes,
  splitCommercialAverages,
  suggestCityForClient,
  suggestSellerForClientOrCity,
  summarizeTerritories,
  validateVisitWithQuotes,
} from "./regras.js";
import { downloadCsvFile, downloadExcelWorkbook } from "../relatorios/exportacao.js";
import {
  exportCommercialReport,
  invalidateCommercialQuote,
  postCommercialCompetitor,
  postCommercialTerritory,
  postCommercialVisit,
  queryCommercial,
} from "../shared/api-client.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import { escapeAttr, escapeHtml, formatDateBR, formatQty, money, today } from "../shared/format.js";
import { getLoggedUser } from "../shared/session.js";
import { commercialData, refreshView } from "../shared/sync.js";
import { isAdministratorUser } from "../shared/users.js";

let visitProtocolId = "";
let visitProtocolSignature = "";
let savingVisit = false;
let savingTerritory = false;
let savingCompetitor = false;
let filterRequestToken = 0;
let quoteDrafts = [];
let quickCompetitorTargetIndex = null;

function currentCatalog() {
  return normalizeCommercialCatalog(commercialData?.catalog);
}

function generateProtocolUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-" + Date.now().toString(16).padStart(12, "0").slice(-12);
}

function optionList(items, placeholder, labelSelector = (item) => item.nome) {
  return [
    `<option value="">${escapeHtml(placeholder)}</option>`,
    ...items.map(
      (item) => `<option value="${escapeAttr(item.id)}">${escapeHtml(labelSelector(item))}</option>`,
    ),
  ].join("");
}

function showCommercialTab(tabName) {
  qsa("[data-commercial-tab-button]").forEach((button) => {
    button.classList.toggle("active", button.dataset.commercialTabButton === tabName);
  });
  qsa("[data-commercial-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.commercialTabPanel !== tabName;
  });
}

function selectedCityLabel() {
  const cityId = qs("#commercial-visit-city")?.value || "";
  const city = currentCatalog().cidades.find((item) => item.id === cityId);
  return city ? city.nome : "Selecione a cidade acima";
}

function createEmptyQuoteDraft() {
  return {
    produto: "",
    marca: "",
    concorrente: "",
    preco: "",
    modalidade: "CIF",
    frete: "",
    obs: "",
  };
}

function renderQuoteDrafts() {
  const list = qs("#commercial-quotes-list");
  const counter = qs("#commercial-quotes-count");
  const brandList = qs("#commercial-brand-options");
  const catalog = currentCatalog();

  if (brandList) {
    brandList.innerHTML = catalog.marcas
      .map((marca) => `<option value="${escapeAttr(marca.nome)}"></option>`)
      .join("");
  }
  if (counter) {
    counter.textContent = `${quoteDrafts.length} ${quoteDrafts.length === 1 ? "cotação" : "cotações"}`;
  }
  if (!list) return;

  if (!quoteDrafts.length) {
    list.innerHTML =
      '<p class="muted">Nenhuma pesquisa adicionada. Você pode salvar apenas a visita ou adicionar pesquisas acima.</p>';
    return;
  }

  const praca = selectedCityLabel();
  list.innerHTML = quoteDrafts
    .map((item, index) => {
      const competitorOptions = [
        '<option value="">Selecione o concorrente</option>',
        ...catalog.concorrentes.map(
          (name) =>
            `<option value="${escapeAttr(name)}" ${name === item.concorrente ? "selected" : ""}>${escapeHtml(name)}</option>`,
        ),
      ].join("");
      const productOptions = [
        '<option value="">Selecione o produto</option>',
        ...catalog.produtos.map(
          (prod) =>
            `<option value="${escapeAttr(prod.id)}" ${prod.id === item.produto ? "selected" : ""}>${escapeHtml(prod.nome)}</option>`,
        ),
      ].join("");
      const modeOptions = purchaseModes
        .map(
          (mode) =>
            `<option value="${escapeAttr(mode)}" ${mode === item.modalidade ? "selected" : ""}>${escapeHtml(mode)}</option>`,
        )
        .join("");
      return `
        <div class="commercial-quote-card" data-quote-index="${index}">
          <div class="commercial-quote-head">
            <strong>Pesquisa #${index + 1}</strong>
            <button class="danger-btn" type="button" data-remove-quote="${index}">Remover</button>
          </div>
          <label>Produto
            <select data-quote-field="produto" required>${productOptions}</select>
          </label>
          <label>Marca
            <input list="commercial-brand-options" data-quote-field="marca" value="${escapeAttr(item.marca)}" placeholder="Marca do cimento" required />
          </label>
          <label>Fornecedor / Concorrente
            <span class="commercial-competitor-field">
              <select data-quote-field="concorrente" required>${competitorOptions}</select>
              <button class="secondary-btn" type="button" data-quick-competitor-for="${index}" title="Cadastrar novo concorrente">+</button>
            </span>
          </label>
          <label>Preço coletado (R$)
            <input type="number" step="0.0001" min="0.0001" data-quote-field="preco" value="${escapeAttr(item.preco)}" placeholder="0.00" required />
          </label>
          <label>Modalidade
            <select data-quote-field="modalidade" required>${modeOptions}</select>
          </label>
          <label>Tipo de frete / transporte
            <input data-quote-field="frete" value="${escapeAttr(item.frete)}" placeholder="Ex.: Granel, Ensacado, Frota propria" required />
          </label>
          <label>Praça
            <input value="${escapeAttr(praca)}" readonly data-quote-praca />
          </label>
          <label>Observações da cotação
            <input data-quote-field="obs" value="${escapeAttr(item.obs)}" placeholder="Opcional" />
          </label>
        </div>
      `;
    })
    .join("");
}

function renderVisitFormOptions() {
  const catalog = currentCatalog();
  const customerSelect = qs("#commercial-visit-customer");
  const citySelect = qs("#commercial-visit-city");
  const sellerSelect = qs("#commercial-visit-seller");
  const dateInput = qs("#commercial-visit-date");
  if (!customerSelect || !citySelect || !sellerSelect) return;

  const currentCustomer = customerSelect.value;
  const currentCity = citySelect.value;
  const currentSeller = sellerSelect.value;

  customerSelect.innerHTML = optionList(
    catalog.clientes,
    "Selecione o cliente",
    (item) => `${item.nome}${item.documento ? ` (${item.documento})` : ""}`,
  );
  citySelect.innerHTML = optionList(catalog.cidades, "Selecione a cidade");
  sellerSelect.innerHTML = optionList(catalog.vendedores, "Selecione o vendedor");

  if (catalog.clientes.some((item) => item.id === currentCustomer)) {
    customerSelect.value = currentCustomer;
  }
  if (catalog.cidades.some((item) => item.id === currentCity)) {
    citySelect.value = currentCity;
  }
  if (catalog.vendedores.some((item) => item.id === currentSeller)) {
    sellerSelect.value = currentSeller;
  }
  if (dateInput && !dateInput.value) dateInput.value = today;
  renderQuoteDrafts();
}

function renderCommercialHistory() {
  const catalog = currentCatalog();
  const historyCustomer = qs("#commercial-history-customer");
  const table = qs("#commercial-history-table");
  const counter = qs("#commercial-history-count");
  if (!historyCustomer || !table) return;

  const selectedCustomerId = historyCustomer.value;
  historyCustomer.innerHTML = optionList(catalog.clientes, "Todos os clientes", (item) => item.nome);
  if (catalog.clientes.some((item) => item.id === selectedCustomerId)) {
    historyCustomer.value = selectedCustomerId;
  }
  const customerObj = catalog.clientes.find((item) => item.id === historyCustomer.value);
  const timeline = buildCustomerTimeline(commercialData?.historico || [], {
    customerName: customerObj?.nome || "",
  });

  if (counter) counter.textContent = `${timeline.length} registros`;
  table.innerHTML = timeline.length
    ? timeline
        .map(
          (row) => `
      <tr>
        <td>${formatDateBR(row.data)}</td>
        <td><span class="tag">${escapeHtml(row.evento)}</span></td>
        <td><strong>${escapeHtml(row.cliente)}</strong></td>
        <td>${escapeHtml(row.vendedor)}</td>
        <td>${escapeHtml(row.cidade)} · ${escapeHtml(row.regiao)}</td>
        <td>${escapeHtml(row.resumo)}</td>
        <td class="right">${row.preco !== null ? money.format(row.preco) : "-"}</td>
        <td>${escapeHtml(row.observacoes || "-")}</td>
        <td class="right">${
          row.pesquisaId
            ? `<button class="danger-btn" type="button" data-invalidate-quote="${escapeAttr(row.pesquisaId)}">Invalidar</button>`
            : "-"
        }</td>
      </tr>
    `,
        )
        .join("")
    : `<tr><td colspan="9" class="empty-row">Nenhuma visita ou pesquisa registrada.</td></tr>`;
}

function renderTerritories() {
  const catalog = currentCatalog();
  const form = qs("#commercial-territory-form");
  const citySelect = qs("#commercial-territory-city");
  const sellerSelect = qs("#commercial-territory-seller");
  const regionList = qs("#commercial-region-options");
  const table = qs("#commercial-territories-table");
  const counter = qs("#commercial-territories-count");
  if (!citySelect || !table) return;

  const isAdmin = isAdministratorUser(getLoggedUser());
  if (form) form.hidden = !isAdmin;

  const currentCity = citySelect.value;
  const currentSeller = sellerSelect?.value || "";
  citySelect.innerHTML = optionList(catalog.cidades, "Selecione a cidade");
  if (catalog.cidades.some((item) => item.id === currentCity)) {
    citySelect.value = currentCity;
  }
  if (sellerSelect) {
    sellerSelect.innerHTML = optionList(catalog.vendedores, "Opcional: vincular vendedor");
    if (catalog.vendedores.some((item) => item.id === currentSeller)) {
      sellerSelect.value = currentSeller;
    }
  }
  if (regionList) {
    regionList.innerHTML = catalog.regioes
      .map((regiao) => `<option value="${escapeAttr(regiao.nome)}"></option>`)
      .join("");
  }

  const rows = summarizeTerritories(catalog);
  if (counter) counter.textContent = `${rows.length} cidades`;
  table.innerHTML = rows.length
    ? rows
        .map((row) => {
          const sellersText = row.vendedores.length
            ? row.vendedores.map((v) => `${v.vendedorNome} (${v.origem})`).join(", ")
            : "-";
          const removeButtons =
            isAdmin && row.regiaoId
              ? row.vendedores
                  .filter((v) => v.origem === "Região")
                  .map(
                    (v) =>
                      `<button class="danger-btn" type="button" data-remove-territory-city="${escapeAttr(row.cidadeId)}" data-remove-territory-region="${escapeAttr(row.regiaoNome)}" data-remove-territory-seller="${escapeAttr(v.vendedorId)}">Remover ${escapeHtml(v.vendedorNome)}</button>`,
                  )
                  .join(" ")
              : "-";
          return `
        <tr>
          <td><strong>${escapeHtml(row.cidadeNome)}</strong></td>
          <td>${escapeHtml(row.regiaoNome)}</td>
          <td>${escapeHtml(sellersText)}</td>
          <td class="right">${removeButtons || "-"}</td>
        </tr>
      `;
        })
        .join("")
    : `<tr><td colspan="4" class="empty-row">Nenhuma cidade cadastrada.</td></tr>`;
}

export function renderCommercial() {
  renderVisitFormOptions();
  renderCommercialHistory();
  renderCommercialAnalysis();
  renderTerritories();
}

function activeAnalysisFilters() {
  const filters = {};
  const inicio = qs("#commercial-filter-start")?.value || "";
  const fim = qs("#commercial-filter-end")?.value || "";
  const vendedor = qs("#commercial-filter-seller")?.value || "";
  const regiao = qs("#commercial-filter-region")?.value || "";
  const cidade = qs("#commercial-filter-city")?.value || "";
  const marca = qs("#commercial-filter-brand")?.value || "";
  const produto = qs("#commercial-filter-product")?.value || "";
  if (inicio) filters.inicio = inicio;
  if (fim) filters.fim = fim;
  if (vendedor) filters.vendedor = vendedor;
  if (regiao) filters.regiao = regiao;
  if (cidade) filters.cidade = cidade;
  if (marca) filters.marca = marca;
  if (produto) filters.produto = produto;
  return filters;
}

function renderAnalysisFilterOptions() {
  const catalog = currentCatalog();
  const mappings = [
    ["#commercial-filter-seller", catalog.vendedores, "Todos os vendedores"],
    ["#commercial-filter-region", catalog.regioes, "Todas as regiões"],
    ["#commercial-filter-city", catalog.cidades, "Todas as cidades"],
    ["#commercial-filter-brand", catalog.marcas, "Todas as marcas"],
    ["#commercial-filter-product", catalog.produtos, "Todos os produtos"],
  ];
  for (const [selector, items, placeholder] of mappings) {
    const select = qs(selector);
    if (!select) continue;
    const current = select.value;
    select.innerHTML = optionList(items, placeholder);
    if (items.some((item) => item.id === current)) select.value = current;
  }
}

function renderCommercialAnalysis() {
  renderAnalysisFilterOptions();
  const historico = commercialData?.historico || [];
  const medias = commercialData?.medias || [];
  const { regional, cidades } = splitCommercialAverages(medias);
  const kpis = computeCommercialKpis({ historico, medias });

  const setText = (selector, value) => {
    const el = qs(selector);
    if (el) el.textContent = String(value);
  };
  setText("#commercial-kpi-visits", kpis.totalVisitas);
  setText("#commercial-kpi-quotes", kpis.totalColetas);
  setText("#commercial-kpi-cities", kpis.cidadesAmostradas);
  setText("#commercial-kpi-regions", kpis.regioesAtivas);
  setText("#commercial-analysis-samples-count", `${kpis.totalColetas} coletas válidas`);
  setText("#commercial-regional-count", `${regional.length} médias`);
  setText("#commercial-city-count", `${cidades.length} cidades`);

  const regionalBody = qs("#commercial-regional-table");
  if (regionalBody) {
    regionalBody.innerHTML = regional.length
      ? regional
          .map(
            (row) => `
          <tr>
            <td><strong>${escapeHtml(row.regiao)}</strong></td>
            <td>${escapeHtml(row.uf || "-")}</td>
            <td>${escapeHtml(row.produto)}</td>
            <td>${escapeHtml(row.marca)}</td>
            <td>${escapeHtml(row.modalidade)}</td>
            <td class="right">${row.quantidade}</td>
            <td class="right">${formatQty(row.volume)}</td>
            <td class="right"><strong>${money.format(row.media)}</strong></td>
          </tr>
        `,
          )
          .join("")
      : `<tr><td colspan="8" class="empty-row">Nenhuma média regional calculada para os filtros atuais.</td></tr>`;
  }

  const cityBody = qs("#commercial-city-table");
  if (cityBody) {
    cityBody.innerHTML = cidades.length
      ? cidades
          .map(
            (row) => `
          <tr>
            <td>${escapeHtml(row.regiao)}</td>
            <td><strong>${escapeHtml(row.cidade || "-")}</strong></td>
            <td>${escapeHtml(row.uf || "-")}</td>
            <td>${escapeHtml(row.produto)}</td>
            <td>${escapeHtml(row.marca)}</td>
            <td>${escapeHtml(row.modalidade)}</td>
            <td class="right">${row.quantidade}</td>
            <td class="right">${formatQty(row.volume)}</td>
            <td class="right"><strong>${money.format(row.media)}</strong></td>
          </tr>
        `,
          )
          .join("")
      : `<tr><td colspan="9" class="empty-row">Nenhuma coleta válida encontrada para os filtros atuais.</td></tr>`;
  }
}

async function applyCommercialAnalysisFilters() {
  const filters = activeAnalysisFilters();
  if (filters.inicio && filters.fim && filters.inicio > filters.fim) {
    showToast("A data inicial deve ser anterior à data final.");
    return;
  }
  const token = ++filterRequestToken;
  const button = qs("#commercial-apply-filters");
  if (button) button.disabled = true;
  try {
    const result = await queryCommercial(filters);
    if (token !== filterRequestToken || !result?.commercial) return;
    if (commercialData) {
      commercialData.historico = result.commercial.historico || [];
      commercialData.medias = result.commercial.medias || [];
      commercialData.filters = result.commercial.filters || filters;
    }
    renderCommercialHistory();
    renderCommercialAnalysis();
  } catch (err) {
    if (token === filterRequestToken) {
      showToast(err.message || "Não foi possível filtrar as médias comerciais.");
    }
  } finally {
    if (token === filterRequestToken && button) button.disabled = false;
  }
}

async function handleCommercialExport(modo, format) {
  const filters = activeAnalysisFilters();
  const buttonSelector = `#commercial-export-${modo === "fabrica" ? "factory" : "internal"}-${format}`;
  const button = qs(buttonSelector);
  if (button) button.disabled = true;
  try {
    const payload = await exportCommercialReport({ modo, filters });
    const bundle =
      modo === "fabrica"
        ? buildCommercialFactoryExport(payload)
        : buildCommercialInternalExport(payload);
    const prefix = modo === "fabrica" ? "pesquisa-precos-fabrica" : "pesquisa-precos-interna";
    if (format === "csv") {
      downloadCsvFile(`${prefix}-${today}.csv`, bundle.csv);
    } else {
      downloadExcelWorkbook(`${prefix}-${today}.xls`, bundle.sheets);
    }
  } catch (err) {
    showToast(err.message || "Não foi possível exportar a planilha comercial.");
  } finally {
    if (button) button.disabled = false;
  }
}

function openQuickCompetitorPanel(targetIndex = null) {
  quickCompetitorTargetIndex = targetIndex;
  const panel = qs("#commercial-quick-competitor-panel");
  const input = qs("#commercial-new-competitor-name");
  if (panel) panel.hidden = false;
  if (input) {
    input.value = "";
    input.focus();
  }
}

function closeQuickCompetitorPanel() {
  quickCompetitorTargetIndex = null;
  const panel = qs("#commercial-quick-competitor-panel");
  const input = qs("#commercial-new-competitor-name");
  if (panel) panel.hidden = true;
  if (input) input.value = "";
}

async function handleQuickCompetitorSave() {
  if (savingCompetitor) return;
  const input = qs("#commercial-new-competitor-name");
  const rawName = normalizeCompetitorName(input?.value || "");
  if (!rawName) {
    showToast("Informe o nome do concorrente ou fornecedor.");
    return;
  }

  const catalog = currentCatalog();
  const existing = findExistingCompetitor(catalog.concorrentes, rawName);
  if (existing) {
    if (quickCompetitorTargetIndex !== null && quoteDrafts[quickCompetitorTargetIndex]) {
      quoteDrafts[quickCompetitorTargetIndex].concorrente = existing;
      renderQuoteDrafts();
    }
    closeQuickCompetitorPanel();
    showToast(`Concorrente "${existing}" já estava cadastrado e foi selecionado.`);
    return;
  }

  const button = qs("#commercial-save-competitor-btn");
  savingCompetitor = true;
  if (button) button.disabled = true;

  try {
    const saved = await postCommercialCompetitor({ nome: rawName });
    const savedName = saved?.nome || rawName;
    if (commercialData?.catalog) {
      commercialData.catalog.concorrentes = mergeCompetitorCatalog(
        commercialData.catalog.concorrentes,
        savedName,
      );
    }
    if (quickCompetitorTargetIndex !== null && quoteDrafts[quickCompetitorTargetIndex]) {
      quoteDrafts[quickCompetitorTargetIndex].concorrente = savedName;
    } else if (quoteDrafts.length === 1 && !quoteDrafts[0].concorrente) {
      quoteDrafts[0].concorrente = savedName;
    }
    renderQuoteDrafts();
    closeQuickCompetitorPanel();
    showToast(
      saved?.existente
        ? `Concorrente "${savedName}" reutilizado do catálogo.`
        : `Concorrente "${savedName}" cadastrado.`,
    );
  } catch (err) {
    showToast(err.message || "Não foi possível cadastrar o concorrente.");
  } finally {
    savingCompetitor = false;
    if (button) button.disabled = false;
  }
}

function resetVisitForm() {
  visitProtocolId = "";
  visitProtocolSignature = "";
  quoteDrafts = [];
  closeQuickCompetitorPanel();
  const form = qs("#commercial-visit-form");
  form?.reset();
  const dateInput = qs("#commercial-visit-date");
  if (dateInput) dateInput.value = today;
  const statusTag = qs("#commercial-visit-status");
  if (statusTag) statusTag.textContent = "Pronto para lançar";
  renderQuoteDrafts();
}

async function handleVisitSubmit(event) {
  event.preventDefault();
  if (savingVisit) return;

  const itens = quoteDrafts.map((item) => ({
    produto: item.produto,
    marca: normalizeCompetitorName(item.marca),
    concorrente: normalizeCompetitorName(item.concorrente),
    preco: Number(item.preco),
    modalidade: item.modalidade,
    frete: normalizeCompetitorName(item.frete),
    obs: String(item.obs || "").trim(),
  }));

  const draft = {
    cliente: qs("#commercial-visit-customer")?.value || "",
    cidade: qs("#commercial-visit-city")?.value || "",
    vendedor: qs("#commercial-visit-seller")?.value || "",
    data: qs("#commercial-visit-date")?.value || "",
    tipo: qs("#commercial-visit-type")?.value || "presencial",
    obs: qs("#commercial-visit-obs")?.value || "",
    itens,
  };
  const error = validateVisitWithQuotes(draft);
  if (error) {
    showToast(error);
    return;
  }

  const clientObj = currentCatalog().clientes.find((item) => item.id === draft.cliente);
  const dupError = findDuplicateQuotes({
    clienteName: clientObj?.nome || "",
    data: draft.data,
    itens,
    historico: commercialData?.historico || [],
  });
  if (dupError) {
    const statusTag = qs("#commercial-visit-status");
    if (statusTag) statusTag.textContent = "Cotação duplicada bloqueada";
    showToast(dupError);
    return;
  }

  const signature = JSON.stringify(draft);
  if (!visitProtocolId || visitProtocolSignature !== signature) {
    visitProtocolId = generateProtocolUuid();
    visitProtocolSignature = signature;
  }

  const submitBtn = qs("#commercial-visit-submit");
  const statusTag = qs("#commercial-visit-status");
  savingVisit = true;
  if (submitBtn) submitBtn.disabled = true;
  if (statusTag) statusTag.textContent = "Salvando visita...";

  try {
    await postCommercialVisit({ id: visitProtocolId, ...draft }, visitProtocolId);
    const savedCustomer = draft.cliente;
    resetVisitForm();
    await refreshView("comercial");
    const historySelect = qs("#commercial-history-customer");
    if (historySelect && savedCustomer) {
      historySelect.value = savedCustomer;
      renderCommercialHistory();
    }
    showToast(
      itens.length
        ? `Visita registrada com ${itens.length} ${itens.length === 1 ? "pesquisa" : "pesquisas"} de preço.`
        : "Visita comercial registrada.",
    );
  } catch (err) {
    if (statusTag) statusTag.textContent = "Erro ao salvar — revise e tente novamente";
    showToast(err.message || "Não foi possível salvar a visita.");
  } finally {
    savingVisit = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function handleTerritorySubmit(event) {
  event.preventDefault();
  if (savingTerritory) return;
  const cidade = qs("#commercial-territory-city")?.value || "";
  const nome = (qs("#commercial-territory-region")?.value || "").trim();
  const vendedor = qs("#commercial-territory-seller")?.value || "";
  if (!cidade || !nome) {
    showToast("Selecione a cidade e informe a região de preço.");
    return;
  }
  const btn = qs("#commercial-territory-submit");
  savingTerritory = true;
  if (btn) btn.disabled = true;
  try {
    await postCommercialTerritory({
      cidade,
      nome,
      ...(vendedor ? { vendedor } : {}),
    });
    await refreshView("comercial");
    showToast("Território atualizado.");
  } catch (err) {
    showToast(err.message || "Não foi possível atualizar o território.");
  } finally {
    savingTerritory = false;
    if (btn) btn.disabled = false;
  }
}

export function bindCommercialEvents() {
  qsa("[data-commercial-tab-button]").forEach((button) => {
    button.addEventListener("click", () => showCommercialTab(button.dataset.commercialTabButton));
  });

  qs("#commercial-visit-customer")?.addEventListener("change", (event) => {
    const clientId = event.target.value;
    const catalog = currentCatalog();
    const suggestedCity = suggestCityForClient(catalog, clientId);
    const citySelect = qs("#commercial-visit-city");
    if (citySelect && suggestedCity) citySelect.value = suggestedCity;
    const suggestedSeller = suggestSellerForClientOrCity(
      catalog,
      clientId,
      citySelect?.value || suggestedCity,
    );
    const sellerSelect = qs("#commercial-visit-seller");
    if (sellerSelect && suggestedSeller) sellerSelect.value = suggestedSeller;
    qsa("[data-quote-praca]").forEach((input) => {
      input.value = selectedCityLabel();
    });
    const historySelect = qs("#commercial-history-customer");
    if (historySelect) {
      historySelect.value = clientId;
      renderCommercialHistory();
    }
  });

  qs("#commercial-visit-city")?.addEventListener("change", () => {
    const clientId = qs("#commercial-visit-customer")?.value || "";
    const cityId = qs("#commercial-visit-city")?.value || "";
    const sellerSelect = qs("#commercial-visit-seller");
    if (sellerSelect && !sellerSelect.value) {
      const suggestedSeller = suggestSellerForClientOrCity(currentCatalog(), clientId, cityId);
      if (suggestedSeller) sellerSelect.value = suggestedSeller;
    }
    qsa("[data-quote-praca]").forEach((input) => {
      input.value = selectedCityLabel();
    });
  });

  qs("#commercial-add-quote-btn")?.addEventListener("click", () => {
    quoteDrafts.push(createEmptyQuoteDraft());
    renderQuoteDrafts();
  });

  qs("#commercial-toggle-competitor-btn")?.addEventListener("click", () => {
    openQuickCompetitorPanel(null);
  });
  qs("#commercial-save-competitor-btn")?.addEventListener("click", handleQuickCompetitorSave);
  qs("#commercial-cancel-competitor-btn")?.addEventListener("click", closeQuickCompetitorPanel);

  qs("#commercial-quotes-list")?.addEventListener("input", (event) => {
    const card = event.target.closest("[data-quote-index]");
    const field = event.target.dataset?.quoteField;
    if (!card || !field) return;
    const index = Number(card.dataset.quoteIndex);
    if (quoteDrafts[index]) quoteDrafts[index][field] = event.target.value;
  });

  qs("#commercial-quotes-list")?.addEventListener("change", (event) => {
    const card = event.target.closest("[data-quote-index]");
    const field = event.target.dataset?.quoteField;
    if (!card || !field) return;
    const index = Number(card.dataset.quoteIndex);
    if (quoteDrafts[index]) quoteDrafts[index][field] = event.target.value;
  });

  qs("#commercial-quotes-list")?.addEventListener("click", (event) => {
    const removeBtn = event.target.closest("[data-remove-quote]");
    if (removeBtn) {
      const index = Number(removeBtn.dataset.removeQuote);
      quoteDrafts.splice(index, 1);
      renderQuoteDrafts();
      return;
    }
    const quickBtn = event.target.closest("[data-quick-competitor-for]");
    if (quickBtn) {
      openQuickCompetitorPanel(Number(quickBtn.dataset.quickCompetitorFor));
    }
  });

  qs("#commercial-visit-form")?.addEventListener("submit", handleVisitSubmit);
  qs("#commercial-visit-reset")?.addEventListener("click", resetVisitForm);

  qs("#commercial-history-customer")?.addEventListener("change", renderCommercialHistory);
  qs("#commercial-history-clear")?.addEventListener("click", () => {
    const select = qs("#commercial-history-customer");
    if (select) select.value = "";
    renderCommercialHistory();
  });
  qs("#commercial-history-table")?.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-invalidate-quote]");
    if (!btn) return;
    if (
      typeof window.confirm === "function" &&
      !window.confirm("Invalidar esta cotação? Ela deixará de contar nas médias.")
    ) {
      return;
    }
    btn.disabled = true;
    try {
      await invalidateCommercialQuote(btn.dataset.invalidateQuote);
      await refreshView("comercial");
      showToast("Cotação invalidada e removida das métricas.");
    } catch (err) {
      showToast(err.message || "Não foi possível invalidar a cotação.");
    } finally {
      btn.disabled = false;
    }
  });

  qs("#commercial-territory-form")?.addEventListener("submit", handleTerritorySubmit);
  qs("#commercial-apply-filters")?.addEventListener("click", applyCommercialAnalysisFilters);
  qs("#commercial-clear-filters")?.addEventListener("click", () => {
    [
      "#commercial-filter-start",
      "#commercial-filter-end",
      "#commercial-filter-seller",
      "#commercial-filter-region",
      "#commercial-filter-city",
      "#commercial-filter-brand",
      "#commercial-filter-product",
    ].forEach((selector) => {
      const el = qs(selector);
      if (el) el.value = "";
    });
    void applyCommercialAnalysisFilters();
  });
  qs("#commercial-export-internal-xls")?.addEventListener("click", () =>
    handleCommercialExport("interna", "xls"),
  );
  qs("#commercial-export-internal-csv")?.addEventListener("click", () =>
    handleCommercialExport("interna", "csv"),
  );
  qs("#commercial-export-factory-xls")?.addEventListener("click", () =>
    handleCommercialExport("fabrica", "xls"),
  );
  qs("#commercial-export-factory-csv")?.addEventListener("click", () =>
    handleCommercialExport("fabrica", "csv"),
  );
  qs("#commercial-territories-table")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-territory-city]");
    if (!button || savingTerritory) return;
    savingTerritory = true;
    button.disabled = true;
    try {
      await postCommercialTerritory({
        cidade: button.dataset.removeTerritoryCity,
        nome: button.dataset.removeTerritoryRegion,
        vendedor: button.dataset.removeTerritorySeller,
        remover: true,
      });
      await refreshView("comercial");
      showToast("Vínculo de vendedor removido.");
    } catch (err) {
      showToast(err.message || "Não foi possível remover o vínculo.");
    } finally {
      savingTerritory = false;
      button.disabled = false;
    }
  });
}
