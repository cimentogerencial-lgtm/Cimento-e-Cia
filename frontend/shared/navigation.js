import { loadView, cloudReady } from "./sync.js";
import { qs, qsa, showToast } from "./dom.js";
import { refreshToday } from "./format.js";
import { permissionsForUser } from "./users.js";
import { getLoggedUser } from "./session.js";

let getOptions = () => ({});
let renderActiveView;
let renderCommonFastParts;
export function configureNavigation({ renderView, renderCommon, options }) {
  if (options) getOptions = options;
  renderActiveView = renderView;
  renderCommonFastParts = renderCommon;
}

let activeViewId = "dashboard";

let navigationRequest = 0;
function navigate(viewId, replace) {
  const path = "/" + viewId;
  if (window.location.pathname === path) return;
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
}

function requestedButton() {
  return qsa(".nav-item[data-view]").find(
    (button) => !button.hidden && "/" + button.dataset.view === window.location.pathname,
  );
}

export async function forceOpenView(viewId, sourceButton = null, options = null, replace = false) {
  const view = qs(`#${viewId}`);
  if (!view) return;
  const user = getLoggedUser();
  if (user && !canAccessView(user, viewId)) {
    showToast("Acesso nao liberado para este usuario.");
    return;
  }
  if (cloudReady) {
    const current = ++navigationRequest;
    const main = qs("main");
    main?.setAttribute("aria-busy", "true");
    if (main) main.inert = true;
    let loaded;
    try {
      loaded = await loadView(
        viewId,
        viewId === "dashboard"
          ? { day: qs("#daily-load-date")?.value }
          : (options ?? getOptions(viewId)),
      );
    } finally {
      if (current === navigationRequest && main) {
        main.inert = false;
        main.removeAttribute("aria-busy");
      }
    }
    if (current !== navigationRequest) return;
    if (!loaded || !canAccessView(getLoggedUser(), viewId)) {
      if (replace && activeViewId && getLoggedUser()) navigate(activeViewId, true);
      return;
    }
    renderCommonFastParts();
  }
  const button = sourceButton || qs(`.nav-item[data-view="${CSS.escape(viewId)}"]`);
  qsa(".nav-item").forEach((item) => item.classList.remove("active"));
  qsa(".view").forEach((item) => item.classList.remove("active"));
  button?.classList.add("active");
  view.classList.add("active");
  qs("#page-title").textContent = button?.textContent?.trim() || viewId;
  activeViewId = viewId;
  renderActiveView(viewId);
  if (cloudReady && getLoggedUser()) navigate(viewId, replace);
}

export function userPermissions(user) {
  return permissionsForUser(user);
}

function canAccessView(user, viewId) {
  return userPermissions(user)[viewId] !== false;
}

export function applyUserPermissions(user, initial = false) {
  const permissions = userPermissions(user);
  qsa(".nav-item").forEach((button) => {
    button.hidden = permissions[button.dataset.view] === false;
  });
  const activeButton = qs(".nav-item.active");
  if (initial || activeButton?.hidden) {
    const nextButton = requestedButton() ?? qsa(".nav-item").find((button) => !button.hidden);
    // Remover a tela anterior antes da requisição evita mostrar dados
    // de outra sessão ou reabrir a mesma tela ao atualizar o perfil.
    qsa(".nav-item, .view").forEach((item) => item.classList.remove("active"));
    activeViewId = "";
    if (nextButton) void forceOpenView(nextButton.dataset.view, nextButton, null, true);
  }
}

export function renderAll() {
  refreshToday();
  renderCommonFastParts();
  renderActiveView(activeViewId);
}

export function bindTopbarEvents() {
  qs("#new-sale-btn").addEventListener("click", () => qs('[data-view="pedidos"]').click());
}

export function bindNavigationEvents() {
  window.addEventListener("popstate", () => {
    if (!cloudReady || !getLoggedUser()) return;
    const button = requestedButton();
    if (!button) {
      if (activeViewId) navigate(activeViewId, true);
      return;
    }
    void forceOpenView(button.dataset.view, button, null, true);
  });

  document.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest(".nav-item[data-view]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      const target = button.dataset.view;
      const direct = target === "pedidos" && activeViewId === "estoque";
      if (!event.isTrusted && activeViewId === target && cloudReady) {
        renderAll();
        return;
      }
      forceOpenView(target, button, direct ? { complete: true } : null);
    },
    true,
  );
}
