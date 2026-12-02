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
import { applyUserPermissions } from "../shared/navigation.js";
import { users } from "../shared/users.js";

let currentSessionUser = null;
let busy = false;

export function getLoggedUser() {
  return currentSessionUser;
}

export function showLogin() {
  document.body.classList.add("login-active");
  qs("#login-error").textContent = "";
  qs("#login-user").focus();
}

function showSystem(profile) {
  currentSessionUser = profile;
  document.body.classList.remove("login-active");
  qs("#current-user").textContent = profile.name;
  applyUserPermissions(profile);
}

export function refreshCurrentUserLabel() {
  const profile = users.find((user) => user.user === currentSessionUser?.user);
  if (profile && currentSessionUser) showSystem(profile);
}

export function syncCurrentSessionPermissions() {
  refreshCurrentUserLabel();
}

export async function saveUsersConfig() {
  try {
    const result = await saveProfiles(users);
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
    const user = await signIn(
      String(values.get("user") || "")
        .trim()
        .toLowerCase(),
      String(values.get("password") || ""),
    );
    showSystem(await initializeSync(user));
    form.reset();
    showToast("Acesso realizado.");
  } catch (error) {
    stopSync();
    currentSessionUser = null;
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
  if (!(await saveStateToCloudNow())) return;
  try {
    await signOut();
    stopSync();
    currentSessionUser = null;
    showLogin();
  } catch (error) {
    showCloudError(error.message);
  }
}

export async function initLogin() {
  qs("#login-form").addEventListener("submit", handleLogin);
  qs("#logout-btn").addEventListener("click", logout);
  window.addEventListener("cimento-profile-updated", (event) => {
    if (currentSessionUser) showSystem(event.detail);
  });
  onSessionEnded(() => {
    stopSync();
    currentSessionUser = null;
    showLogin();
    qs("#login-error").textContent = "Sua sessão expirou. Entre novamente.";
  });
  showLogin();
  try {
    const user = await restoreSession();
    if (user) showSystem(await initializeSync(user));
  } catch (error) {
    stopSync();
    qs("#login-error").textContent = error.message;
  }
}
