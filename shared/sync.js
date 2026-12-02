import { qs, showToast } from "./dom.js";
import { state, emptyStateTemplate, initializeLocalState } from "./state.js";
import { applyUsersConfig, users } from "./users.js";
import { renderAll } from "./navigation.js";
import { rpc } from "./supabase-client.js";
import { normalizeSearch } from "./format.js";
import { buildWritePayload } from "./change-set.js";

export let cloudReady = false;
let revision = null;
let baseline = {};
let userId = null;
let timer = null;
let pollTimer = null;
let pending = false;
let saving = null;
let mutationVersion = 0;
let sessionGeneration = 0;
let profile = null;
let refreshing = false;

export function sellerCityKey(rule) {
  return `${normalizeSearch(rule?.city || "")}|${normalizeSearch(rule?.uf || "MG")}`;
}

function cacheKey() {
  return "cimentoSupabaseDraft:" + userId;
}

export function persistStateLocally() {
  if (!userId || !cloudReady) return false;
  try {
    const changes = {};
    for (const [key, value] of Object.entries(state)) {
      if (key !== "usersConfig" && JSON.stringify(value) !== baseline[key])
        changes[key] = value;
    }
    localStorage.setItem(cacheKey(), JSON.stringify({ revision, changes }));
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
}

function clearError() {
  qs("#cloud-error-banner")?.remove();
}

function applyRemote(result) {
  if (!result.partial) {
    Object.keys(state).forEach((key) => delete state[key]);
    Object.assign(state, structuredClone(emptyStateTemplate));
  }
  Object.assign(state, result.state);
  users.splice(0, users.length);
  applyUsersConfig(result.state.usersConfig || []);
  revision = result.revision;
  profile = result.profile;
  // Normalização de registros antigos ocorre após a leitura autenticada.
  initializeLocalState({ useCache: false, seedDefaults: false });
  baseline = Object.fromEntries(
    Object.entries(state).map(([key, value]) => [key, JSON.stringify(value)]),
  );
  window.dispatchEvent(
    new CustomEvent("cimento-profile-updated", { detail: profile }),
  );
}

export async function initializeSync(authUser) {
  stopSync();
  userId = authUser.id;
  const generation = sessionGeneration;
  const result = await rpc("cimento_load");
  if (generation !== sessionGeneration)
    throw new Error("A sessão foi encerrada durante a consulta.");
  applyRemote(result);
  cloudReady = true;
  let draft = null;
  try {
    draft = JSON.parse(localStorage.getItem(cacheKey()) || "null");
  } catch {
    /* Cache inválido não substitui a base. */
  }
  if (draft && draft.revision === revision && draft.changes) {
    Object.assign(state, draft.changes);
    pending = true;
    mutationVersion += 1;
    showCloudError(
      "Há alterações locais ainda não enviadas. Salve para sincronizá-las.",
    );
  } else if (draft) {
    try {
      localStorage.setItem(
        cacheKey() + ":review:" + Date.now(),
        JSON.stringify(draft),
      );
      localStorage.removeItem(cacheKey());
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
  pollTimer = setInterval(refreshSync, 15000);
  renderAll();
  return profile;
}

async function refreshSync() {
  if (!cloudReady || pending || saving || refreshing || document.hidden) return;
  const generation = sessionGeneration;
  const requestedRevision = revision;
  refreshing = true;
  try {
    const result = await rpc("cimento_load", {
      p_known_revision: requestedRevision,
    });
    if (
      generation !== sessionGeneration ||
      revision !== requestedRevision ||
      pending ||
      saving ||
      result.unchanged
    )
      return;
    applyRemote(result);
    renderAll();
  } catch (error) {
    if (generation === sessionGeneration) showCloudError(error.message);
  } finally {
    if (generation === sessionGeneration) refreshing = false;
  }
}

export async function saveStateToCloudNow() {
  if (!cloudReady) return false;
  if (saving) {
    const successful = await saving;
    if (!successful) return false;
    return pending ? saveStateToCloudNow() : true;
  }
  clearTimeout(timer);
  const changes = {};
  const serialized = {};
  for (const [key, value] of Object.entries(state)) {
    if (key === "usersConfig") continue;
    serialized[key] = JSON.stringify(value);
    if (serialized[key] !== baseline[key]) changes[key] = value;
  }
  if (!Object.keys(changes).length) {
    pending = false;
    localStorage.removeItem(cacheKey());
    return true;
  }
  const version = mutationVersion;
  const generation = sessionGeneration;
  const draftKey = cacheKey();
  // Captura imutável para mudanças feitas enquanto a requisição está em andamento.
  const payload = JSON.parse(
    JSON.stringify(buildWritePayload(changes, baseline)),
  );
  saving = (async () => {
    try {
      const next = await rpc("cimento_save", {
        p_expected_revision: revision,
        p_changes: payload,
      });
      if (generation !== sessionGeneration) return false;
      revision = next;
      Object.assign(baseline, serialized);
      pending = version !== mutationVersion;
      if (pending) persistStateLocally();
      else localStorage.removeItem(draftKey);
      clearError();
      return true;
    } catch (error) {
      pending = true;
      const cached = persistStateLocally();
      showCloudError(
        error.code === "40001"
          ? cached
            ? "Outra sessão alterou os dados. Seu rascunho foi preservado neste navegador. Recarregue para revisar antes de salvar."
            : "Outra sessão alterou os dados e o cache está cheio. Mantenha esta página aberta para revisar suas alterações."
          : "Supabase não confirmou o salvamento. Mantenha esta página aberta. " +
              error.message,
      );
      return false;
    }
  })();
  const result = await saving;
  saving = null;
  if (result && pending) {
    clearTimeout(timer);
    timer = setTimeout(saveStateToCloudNow, 100);
  }
  return result;
}

export async function saveProfiles(profiles) {
  if (saving || pending) {
    if (!(await saveStateToCloudNow())) return false;
  }
  await rpc("cimento_save_profiles", { p_profiles: profiles });
  const result = await rpc("cimento_load");
  applyRemote(result);
  renderAll();
  return true;
}

export function stopSync() {
  clearTimeout(timer);
  clearInterval(pollTimer);
  sessionGeneration += 1;
  refreshing = false;
  cloudReady = false;
  pending = false;
  revision = null;
  userId = null;
}

window.addEventListener("beforeunload", (event) => {
  if (!pending && !saving) return;
  event.preventDefault();
  event.returnValue = "";
});
