import { qs, showToast } from "../shared/dom.js";
import {
  initializeSync,
  saveStateToCloudNow,
  saveProfiles,
  stopSync,
  showCloudError,
} from "../shared/sync.js";
import {
  signIn,
  signOut,
  restoreSession,
  onSessionEnded,
} from "../shared/supabase-client.js";
import { applyUserPermissions, forceOpenView } from "../shared/navigation.js";
import { users } from "../shared/users.js";
import { getLoggedUser, setLoggedUser } from "../shared/session.js";

let busy = false;
let loggingOut = false;

export function showLogin() {
  document.body.classList.add("login-active");
  qs("#login-error").textContent = "";
  qs("#login-user").focus();
}

function showSystem(profile, initial = false) {
  setLoggedUser(profile);
  document.body.classList.remove("login-active");
  qs("#current-user").textContent = profile.name;
  const active = qs(".nav-item.active");
  applyUserPermissions(profile);
  if (initial && active && !active.hidden)
    void forceOpenView(active.dataset.view, active);
}

export function refreshCurrentUserLabel() {
  const profile = users.find((user) => user.user === getLoggedUser()?.user);
  if (profile && getLoggedUser()) showSystem(profile);
}

export async function saveUsersConfig(profiles = users) {
  try {
    const result = await saveProfiles(profiles);
    refreshCurrentUserLabel();
    return result;
  } catch (error) {
    showCloudError(error.message);
    return false;
  }
}

async function handleLogin(event) {
  event.preventDefault();
  if (busy) return;
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  busy = true;
  button.disabled = true;
  qs("#login-error").textContent = "";
  try {
    const values = new FormData(form);
    const email = String(values.get("user") || "")
      .trim()
      .toLowerCase();
    const password = String(values.get("password") || "");
    if (!email || !password) {
      qs("#login-error").textContent = "Informe e-mail e senha para entrar.";
      return;
    }
    const user = await signIn(email, password);
    showSystem(await initializeSync(user), true);
    form.reset();
    showToast("Acesso realizado.");
  } catch (error) {
    stopSync();
    setLoggedUser(null);
    showLogin();
    qs("#login-error").textContent =
      error.code === "invalid_credentials"
        ? "E-mail ou senha incorretos."
        : error.message;
  } finally {
    busy = false;
    button.disabled = false;
  }
}

async function logout() {
  if (loggingOut) return;
  const button = qs("#logout-btn");
  loggingOut = true;
  if (button) button.disabled = true;
  try {
    if (!(await saveStateToCloudNow())) return;
    await signOut();
    stopSync();
    setLoggedUser(null);
    showLogin();
  } catch (error) {
    showCloudError(error.message);
  } finally {
    loggingOut = false;
    if (button) button.disabled = false;
  }
}

export async function initLogin() {
  qs("#login-form").addEventListener("submit", handleLogin);
  qs("#logout-btn").addEventListener("click", logout);
  window.addEventListener("cimento-profile-updated", (event) => {
    if (getLoggedUser()) showSystem(event.detail);
  });
  onSessionEnded(() => {
    stopSync();
    setLoggedUser(null);
    showLogin();
    qs("#login-error").textContent = "Sua sessão expirou. Entre novamente.";
  });
  window.addEventListener("cimento-access-revoked", (event) => {
    stopSync();
    setLoggedUser(null);
    showLogin();
    qs("#login-error").textContent =
      event.detail?.message ||
      "Seu acesso foi revogado ou desativado. Contate o administrador.";
  });
  showLogin();
  try {
    const user = await restoreSession();
    if (user) showSystem(await initializeSync(user), true);
  } catch (error) {
    stopSync();
    qs("#login-error").textContent = error.message;
  }
}
