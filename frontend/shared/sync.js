import { qs, showToast } from "./dom.js";
import { state, emptyStateTemplate } from "./store.js";
import { applyUsersConfig, users } from "./users.js";
import {
  postBoardMoves,
  postDelivery,
  postSettlement,
  loadWorkspace,
  saveWorkspaceMutations,
  updateAccessProfiles,
} from "./api-client.js";
import { normalizeSearch } from "./format.js";
import { buildWritePayload, captureChanges } from "./change-set.js";
import { createDraftStore } from "./drafts.js";

let moduleReader;
let requestNumber = 0;
let activeModule = null;
let reading = false;
export let dashboardSummary = null;
export let customerPage = null;
export let financePage = null;
export let orderPage = null;
export let logisticsPage = null;
export let commercialData = null;

export async function loadView(view, options = {}, background = false) {
  if (!moduleReader || !cloudReady) return !moduleReader;
  const generation = sessionGeneration;
  const token = ++requestNumber;
  const current = () => generation === sessionGeneration && token === requestNumber && cloudReady;
  reading = true;
  try {
    if ((pending || saving) && !(await saveStateToCloudNow())) return false;
    if (!current() || profileSaving) return false;
    const startVersion = mutationVersion;
    const result = await moduleReader.read(view, options, current, background);
    if (!current() || !result || startVersion !== mutationVersion || pending || saving || profileSaving)
      return false;
    if (view === "configuracoes" && result.profile?.administrator) {
      const access = await loadWorkspace({ background });
      if (
        !current() ||
        access.revision !== result.revision ||
        mutationVersion !== startVersion ||
        pending ||
        saving ||
        profileSaving
      )
        return false;
      result.state.usersConfig = access.state.usersConfig;
    }
    dashboardSummary = result.dashboard;
    financePage = result.finance;
    orderPage = result.orderPage;
    logisticsPage = result.logisticsPage;
    commercialData = result.commercial ?? null;
    customerPage = result.compact
      ? { offset: options.offset || 0, more: result.more.includes("customers") }
      : null;
    activeModule = { view, options };
    applyRemote(result);
    if (!pending) clearError();
    return true;
  } catch (error) {
    if (current()) showCloudError(error.message);
    return false;
  } finally {
    if (current()) reading = false;
  }
}

export function isCompleteView(view) {
  return Boolean(activeModule?.view === view && activeModule?.options?.complete);
}

export async function refreshView(view, options = {}, background = false) {
  if (!moduleReader) {
    renderAll();
    return true;
  }
  if (activeModule?.view !== view) return false;
  if (!(await loadView(view, options, background))) return false;
  renderAll();
  return true;
}

let renderAll;
export function configureSync({ render, reader }) {
  moduleReader = reader;
  renderAll = render;
}

const drafts = createDraftStore(sessionStorage, sessionStorage, crypto.randomUUID(), localStorage);

export let cloudReady = false;
let revision = null;
let baseline = {};
let userId = null;
let timer = null;
let pollTimer = null;
let pending = false;
let saving = null;
let mutationVersion = 0;
let retry;
let sessionGeneration = 0;
let profile = null;
let refreshing = false;
let profileSaving = false;
let commandRetry;
let pendingMergedCustomers = [];

export function sellerCityKey(rule) {
  return `${normalizeSearch(rule?.city || "")}|${normalizeSearch(rule?.uf || "MG")}`;
}

export function persistStateLocally() {
  if (!userId || !cloudReady) return false;
  try {
    const { changes } = captureChanges(state, baseline);
    drafts.write(userId, { revision, changes, module: activeModule });
    return true;
  } catch {
    return false;
  }
}

export function saveState() {
  if (!cloudReady) return;
  mutationVersion += 1;
  pending = true;
  persistStateLocally();
  clearTimeout(timer);
  timer = setTimeout(saveStateToCloudNow, 1500);
}

export async function saveAndConfirm() {
  saveState();
  return saveStateToCloudNow();
}

export function showCloudError(message) {
  const text = message || "Não foi possível sincronizar com o Supabase.";
  showToast(text);
  let banner = qs("#cloud-error-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "cloud-error-banner";
    banner.setAttribute("role", "alert");
    banner.style.cssText =
      "position:fixed;bottom:16px;left:16px;right:16px;z-index:9999;background:#b42318;color:white;padding:14px;border-radius:8px";
    document.body.append(banner);
  }
  banner.textContent = text;
  if (!pending || !banner.append) return;
  const retryButton = document.createElement("button");
  retryButton.type = "button";
  retryButton.textContent = "Tentar salvar";
  retryButton.onclick = async () => {
    retryButton.disabled = true;
    try {
      if (await saveStateToCloudNow()) {
        clearError();
        renderAll();
        showToast("Salvamento confirmado.");
      }
    } finally {
      retryButton.disabled = false;
    }
  };
  const reloadButton = document.createElement("button");
  reloadButton.type = "button";
  reloadButton.textContent = "Arquivar e recarregar";
  reloadButton.onclick = archiveAndReload;
  banner.append(" ", retryButton, " ", reloadButton);
}

function archiveAndReload() {
  if (!pending || saving || profileSaving || !cloudReady) return;
  if (
    !window.confirm(
      "Recarregar os dados do servidor? As alterações não enviadas sairão da tela. Uma cópia ficará no armazenamento desta aba até que ela seja fechada.",
    )
  )
    return;
  try {
    const { changes } = captureChanges(state, baseline);
    drafts.archive(userId, { revision, changes, module: activeModule });
  } catch {
    showCloudError("Não foi possível arquivar o rascunho. Mantenha a aba aberta.");
    return;
  }
  clearTimeout(timer);
  pending = false;
  window.location.reload();
}

function clearError() {
  qs("#cloud-error-banner")?.remove();
}

function applyProfiles(result) {
  users.splice(0, users.length);
  applyUsersConfig(result.state.usersConfig || []);
  state.usersConfig = structuredClone(result.state.usersConfig || []);
  profile = result.profile;
  window.dispatchEvent(new CustomEvent("cimento-profile-updated", { detail: profile }));
}

function applyRemote(result) {
  if (!result.partial) {
    Object.keys(state).forEach((key) => delete state[key]);
    Object.assign(state, structuredClone(emptyStateTemplate));
  }
  Object.assign(state, result.state);
  applyProfiles(result);
  revision = result.revision;
  baseline = Object.fromEntries(
    Object.entries(state).map(([key, value]) => [key, JSON.stringify(value)]),
  );
}

// Atualizar acessos nunca substitui pedidos/estoque editados durante a consulta.
export async function refreshProfiles() {
  const generation = sessionGeneration;
  const result = await loadWorkspace();
  if (generation !== sessionGeneration || !cloudReady) return false;
  applyProfiles(result);
  return true;
}

export async function initializeSync(authUser) {
  stopSync();
  userId = authUser.id;
  const generation = sessionGeneration;
  const result = await loadWorkspace();
  if (generation !== sessionGeneration) throw new Error("A sessão foi encerrada durante a consulta.");
  applyRemote(result);
  cloudReady = true;
  let draft = null;
  try {
    draft = drafts.read(userId);
  } catch {
    /* Cache inválido não substitui a base. */
  }
  if (draft && draft.revision === revision && draft.changes) {
    if (moduleReader) {
      const view = draft.module?.view;
      if (!view || !(await loadView(view, draft.module.options)) || revision !== draft.revision) {
        drafts.archive(userId, draft);
        showCloudError("Rascunho de outra versão arquivado para revisão.");
        pollTimer = setInterval(refreshSync, 60000);
        return profile;
      }
    }
    Object.assign(state, draft.changes);
    pending = true;
    mutationVersion += 1;
    persistStateLocally();
    showCloudError("Há alterações locais ainda não enviadas. Salve antes de fechar a aba.");
  } else if (draft) {
    try {
      drafts.archive(userId, draft);
    } catch {
      stopSync();
      throw new Error(
        "Há um rascunho antigo e o armazenamento está cheio. Libere espaço para preservá-lo antes de continuar.",
      );
    }
    showCloudError(
      "Há alterações locais de uma versão anterior. Uma cópia foi preservada neste navegador para revisão.",
    );
  }
  pollTimer = setInterval(refreshSync, moduleReader ? 60000 : 15000);
  if (!moduleReader) renderAll();
  return profile;
}

async function refreshSync() {
  if (!cloudReady || pending || saving || profileSaving || reading || refreshing || document.hidden)
    return;
  const generation = sessionGeneration;
  const requestedRevision = revision;
  refreshing = true;
  try {
    const result = await loadWorkspace({ background: true });
    if (
      generation !== sessionGeneration ||
      revision !== requestedRevision ||
      pending ||
      saving ||
      profileSaving ||
      result.unchanged
    )
      return;
    if (moduleReader) {
      if (reading) return;
      applyProfiles(result);
      if (result.revision !== revision && activeModule && !reading)
        await refreshView(activeModule.view, activeModule.options, true);
      return;
    }
    applyRemote(result);
    renderAll();
  } catch (error) {
    if (generation !== sessionGeneration) return;
    if (
      error?.code === "42501" ||
      error?.sqlState === "42501" ||
      (error?.status === 403 && error?.code === "FORBIDDEN")
    ) {
      stopSync();
      window.dispatchEvent(
        new CustomEvent("cimento-access-revoked", {
          detail: { message: error.message },
        }),
      );
      return;
    }
    showCloudError(error.message);
  } finally {
    if (generation === sessionGeneration) refreshing = false;
  }
}

export async function saveStateToCloudNow() {
  if (!cloudReady || profileSaving) return false;
  const generation = sessionGeneration;
  if (saving) {
    const successful = await saving;
    if (!successful || generation !== sessionGeneration) return false;
    return pending ? saveStateToCloudNow() : true;
  }
  clearTimeout(timer);
  if (!pending && moduleReader) return true;
  const { changes, serialized } = captureChanges(state, baseline);
  if (!Object.keys(changes).length) {
    pending = false;
    retry = null;
    clearError();
    try {
      drafts.clear(userId);
    } catch {
      /* Cache indisponível. */
    }
    return true;
  }
  const version = mutationVersion;
  const draftUserId = userId;
  // Captura imutável para mudanças feitas enquanto a requisição está em andamento.
  let payload;
  try {
    payload = structuredClone(
      buildWritePayload(changes, baseline, {
        keyed: Boolean(moduleReader),
        partial:
          activeModule?.view === "logistica"
            ? ["orders"]
            : orderPage && !activeModule?.options?.complete
              ? ["orders", "receivables", "customers"]
              : activeModule?.view === "produtos" && !activeModule?.options?.complete
                ? ["orders", "stockEntries", "movements"]
                : activeModule?.view === "notas" && !activeModule?.options?.complete
                  ? ["orders", "movements"]
                  : activeModule?.view === "configuracoes" && !activeModule?.options?.complete
                    ? [
                        "orders",
                        "receivables",
                        "customers",
                        "stock",
                        "stockEntries",
                        "movements",
                        "notes",
                      ]
                    : Boolean(dashboardSummary || customerPage || financePage),
      }),
    );
  } catch (error) {
    showCloudError(error.message);
    return false;
  }
  // Reenvio após perda da resposta precisa da chave da mesma operação.
  const unchanged = retry?.version === version && retry.revision === revision;
  const idempotencyKey = unchanged
    ? retry.key
    : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mut-${Date.now()}-${version}`;
  retry = { version, revision, key: idempotencyKey };
  pendingMergedCustomers = [];
  saving = (async () => {
    try {
      const response = await saveWorkspaceMutations({
        expectedRevision: revision,
        changes: payload,
        idempotencyKey,
      });
      if (generation !== sessionGeneration) return false;
      const next = confirmedRevision(response);
      retry = null;
      revision = next;
      moduleReader?.clear();
      Object.assign(baseline, serialized);
      if (pendingMergedCustomers.length) {
        const merged = pendingMergedCustomers;
        pendingMergedCustomers = [];
        mergeCustomersIntoBaseline(merged);
      }
      pending = version !== mutationVersion;
      if (pending) persistStateLocally();
      else {
        try {
          drafts.clear(draftUserId);
        } catch {
          /* Gravação confirmada. */
        }
      }
      clearError();
      return true;
    } catch (error) {
      if (generation !== sessionGeneration) return false;
      pendingMergedCustomers = [];
      pending = true;
      const cached = persistStateLocally();
      const isConflict =
        error?.status === 409 ||
        error?.code === "REVISION_CONFLICT" ||
        error?.code === "40001" ||
        error?.sqlState === "40001";
      showCloudError(
        isConflict
          ? cached
            ? "Outra sessão alterou os dados. Seu rascunho foi preservado nesta aba. Recarregue para revisar antes de salvar."
            : "Outra sessão alterou os dados e o cache está cheio. Mantenha esta página aberta para revisar suas alterações."
          : "Supabase não confirmou o salvamento. Mantenha esta página aberta. " + error.message,
      );
      return false;
    }
  })();
  const operation = saving;
  const result = await operation;
  if (generation !== sessionGeneration) return false;
  if (saving === operation) saving = null;
  // Quem aguarda uma confirmação (por exemplo, logout) aguarda todas as edições.
  if (result && pending) return saveStateToCloudNow();
  return result;
}

function mergeCustomersIntoBaseline(rows = []) {
  const baseList = baseline.customers ? JSON.parse(baseline.customers) : [];
  const baseDocs = new Set(
    baseList.map((c) => String(c.document || "").replace(/\D/g, "")).filter(Boolean),
  );
  let baseChanged = false;
  for (const row of rows) {
    const doc = String(row?.document || "").replace(/\D/g, "");
    if (!doc || baseDocs.has(doc)) continue;
    baseList.push(structuredClone(row));
    baseDocs.add(doc);
    baseChanged = true;
  }
  if (baseChanged) baseline.customers = JSON.stringify(baseList);
}

// Clientes buscados sob demanda em /pedidos não devem constar como edição pendente.
export function mergeKnownCustomers(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return;
  const known = new Set(
    (state.customers || []).map((c) => String(c.document || "").replace(/\D/g, "")).filter(Boolean),
  );
  const added = [];
  for (const row of rows) {
    const doc = String(row?.document || "").replace(/\D/g, "");
    if (!doc) continue;
    if (!known.has(doc)) {
      state.customers.push(structuredClone(row));
      known.add(doc);
    }
    added.push(row);
  }
  if (!added.length) return;
  mergeCustomersIntoBaseline(added);
  if (saving) pendingMergedCustomers.push(...added.map((row) => structuredClone(row)));
}

// A resposta de uma baixa não pode confirmar outras edições feitas durante a requisição.
function mergeConfirmedRow(domain, id, changes) {
  if (!id || !changes) return;
  const confirmed = JSON.parse(baseline[domain] || "[]");
  const original = confirmed.find((row) => row.id === id);
  const current = state[domain]?.find((row) => row.id === id);
  if (!current || !original) return;
  for (const [key, value] of Object.entries(changes)) {
    if (JSON.stringify(current[key]) === JSON.stringify(original[key])) current[key] = value;
    original[key] = value;
  }
  baseline[domain] = JSON.stringify(confirmed);
}

export function atualizarEntrega(id, field, value) {
  return commitOperation("entrega", { id, field, value }, postDelivery);
}

export function movimentarPainel(moves) {
  return commitOperation("mover", { moves }, postBoardMoves);
}

export function movimentarRecebivel(action, data) {
  return commitOperation(
    action,
    data,
    (body, key) => postSettlement(action, body, key),
    (result) => {
      if (!result.receivable) throw new Error("Atualize o financeiro para conferir a operação.");
      mergeConfirmedRow("receivables", data.id, result.receivable);
      mergeConfirmedRow("financialAccounts", result.account?.id, result.account);
      if (result.orderStatus) mergeConfirmedRow("orders", result.origin, { status: result.orderStatus });
    },
  );
}

function confirmedRevision(response) {
  const next = typeof response === "number" ? response : response?.revision;
  if (!Number.isSafeInteger(next) || next <= revision)
    throw new Error("O servidor não confirmou a nova revisão. Atualize a tela para conferir.");
  return next;
}

async function commitOperation(action, data, send, apply) {
  const generation = sessionGeneration;
  if (pending && !(await saveStateToCloudNow()))
    throw new Error("Confirme as alterações pendentes antes de continuar.");
  if (!cloudReady || generation !== sessionGeneration || saving || profileSaving || pending)
    throw new Error("Aguarde a conclusão do salvamento.");
  const body = { ...data, expectedRevision: revision };
  const signature = JSON.stringify([action, body]);
  if (commandRetry?.signature !== signature) commandRetry = { signature, key: crypto.randomUUID() };
  mutationVersion++;
  const operation = (async () => {
    const result = await send(body, commandRetry.key);
    if (generation !== sessionGeneration) throw new Error("A sessão foi alterada.");
    const next = confirmedRevision(result);
    apply?.(result);
    moduleReader?.clear();
    revision = next;
    commandRetry = null;
    if (pending) persistStateLocally();
    clearError();
    return result;
  })();
  // Navegação e logout só prosseguem depois de validar a confirmação.
  const lock = operation.then(
    () => true,
    () => false,
  );
  saving = lock;
  try {
    return await operation;
  } finally {
    if (saving === lock) saving = null;
  }
}

export async function saveProfiles(profiles) {
  const generation = sessionGeneration;
  const snapshot = structuredClone(profiles);
  if (profileSaving) throw new Error("Aguarde o salvamento dos acessos em andamento.");
  if (!(await saveStateToCloudNow())) return false;
  if (generation !== sessionGeneration || profileSaving) return false;
  profileSaving = true;
  try {
    const response = await updateAccessProfiles({
      expectedRevision: revision,
      profiles: snapshot,
    });
    if (generation !== sessionGeneration) return false;
    const next = confirmedRevision(response);
    revision = next;
    if (pending) persistStateLocally();
    await refreshProfiles();
    return generation === sessionGeneration;
  } finally {
    if (generation === sessionGeneration) {
      profileSaving = false;
      if (pending) timer = setTimeout(saveStateToCloudNow, 100);
    }
  }
}

export function stopSync() {
  clearError();
  clearTimeout(timer);
  clearInterval(pollTimer);
  sessionGeneration += 1;
  moduleReader?.clear();
  activeModule =
    dashboardSummary =
    customerPage =
    financePage =
    orderPage =
    logisticsPage =
    commercialData =
      null;
  reading = false;
  requestNumber++;
  if (moduleReader) {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, structuredClone(emptyStateTemplate));
    users.splice(0, users.length);
    baseline = {};
    profile = null;
  }
  refreshing = false;
  profileSaving = false;
  retry = null;
  commandRetry = null;
  pendingMergedCustomers = [];
  saving = null;
  cloudReady = false;
  pending = false;
  revision = null;
  userId = null;
}

window.addEventListener("beforeunload", (event) => {
  if (!pending && !saving && !profileSaving) return;
  event.preventDefault();
  event.returnValue = "";
});
