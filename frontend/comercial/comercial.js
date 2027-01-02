import {
  buildCustomerTimeline,
  normalizeCommercialCatalog,
  suggestCityForClient,
  suggestSellerForClientOrCity,
  summarizeTerritories,
  validateVisitInput,
} from "./regras.js";
import { postCommercialTerritory, postCommercialVisit } from "../shared/api-client.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import { escapeAttr, escapeHtml, formatDateBR, money, today } from "../shared/format.js";
import { getLoggedUser } from "../shared/session.js";
import { commercialData, refreshView } from "../shared/sync.js";
import { isAdministratorUser } from "../shared/users.js";

let visitProtocolId = "";
let visitProtocolSignature = "";
let savingVisit = false;
let savingTerritory = false;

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
      </tr>
    `,
        )
        .join("")
    : `<tr><td colspan="8" class="empty-row">Nenhuma visita ou pesquisa registrada.</td></tr>`;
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
  renderTerritories();
}

function resetVisitForm() {
  visitProtocolId = "";
  visitProtocolSignature = "";
  const form = qs("#commercial-visit-form");
  form?.reset();
  const dateInput = qs("#commercial-visit-date");
  if (dateInput) dateInput.value = today;
  const statusTag = qs("#commercial-visit-status");
  if (statusTag) statusTag.textContent = "Pronto para lançar";
}

async function handleVisitSubmit(event) {
  event.preventDefault();
  if (savingVisit) return;

  const draft = {
    cliente: qs("#commercial-visit-customer")?.value || "",
    cidade: qs("#commercial-visit-city")?.value || "",
    vendedor: qs("#commercial-visit-seller")?.value || "",
    data: qs("#commercial-visit-date")?.value || "",
    tipo: qs("#commercial-visit-type")?.value || "presencial",
    obs: qs("#commercial-visit-obs")?.value || "",
    itens: [],
  };
  const error = validateVisitInput(draft);
  if (error) {
    showToast(error);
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
    showToast("Visita comercial registrada.");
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
  });

  qs("#commercial-visit-form")?.addEventListener("submit", handleVisitSubmit);
  qs("#commercial-visit-reset")?.addEventListener("click", resetVisitForm);

  qs("#commercial-history-customer")?.addEventListener("change", renderCommercialHistory);
  qs("#commercial-history-clear")?.addEventListener("click", () => {
    const select = qs("#commercial-history-customer");
    if (select) select.value = "";
    renderCommercialHistory();
  });

  qs("#commercial-territory-form")?.addEventListener("submit", handleTerritorySubmit);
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
