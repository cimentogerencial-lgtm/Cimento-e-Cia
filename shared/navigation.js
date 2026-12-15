import { qs, qsa, showToast } from "./dom.js";
import { refreshToday } from "./format.js";
import { permissionsForUser } from "./users.js";
import { getLoggedUser } from "./session.js";

let renderActiveView;
let renderCommonFastParts;
export function configureNavigation({ renderView, renderCommon }) {
  renderActiveView = renderView;
  renderCommonFastParts = renderCommon;
}

let activeViewId = "dashboard";

function forceOpenView(viewId, sourceButton = null) {
  const view = qs(`#${viewId}`);
  if (!view) return;
  const user = getLoggedUser();
  if (user && !canAccessView(user, viewId)) {
    showToast("Acesso nao liberado para este usuario.");
    return;
  }
  const button =
    sourceButton || qs(`.nav-item[data-view="${CSS.escape(viewId)}"]`);
  qsa(".nav-item").forEach((item) => item.classList.remove("active"));
  qsa(".view").forEach((item) => item.classList.remove("active"));
  button?.classList.add("active");
  view.classList.add("active");
  qs("#page-title").textContent = button?.textContent?.trim() || viewId;
  activeViewId = viewId;
  renderActiveView(viewId);
}

export function userPermissions(user) {
  return permissionsForUser(user);
}

function canAccessView(user, viewId) {
  return userPermissions(user)[viewId] !== false;
}

export function applyUserPermissions(user) {
  const permissions = userPermissions(user);
  qsa(".nav-item").forEach((button) => {
    button.hidden = permissions[button.dataset.view] === false;
  });
  const activeButton = qs(".nav-item.active");
  if (activeButton && activeButton.hidden) {
    const nextButton = qsa(".nav-item").find((button) => !button.hidden);
    if (nextButton) nextButton.click();
    else {
      qsa(".nav-item").forEach((item) => item.classList.remove("active"));
      qsa(".view").forEach((item) => item.classList.remove("active"));
      activeViewId = "";
    }
  }
}

export function renderAll() {
  refreshToday();
  renderCommonFastParts();
  renderActiveView(activeViewId);
}

export function bindTopbarEvents() {
  qs("#new-sale-btn").addEventListener("click", () =>
    qs('[data-view="pedidos"]').click(),
  );
}

export function bindNavigationEvents() {
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest(".nav-item[data-view]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      forceOpenView(button.dataset.view, button);
    },
    true,
  );
}
