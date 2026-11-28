import { qs, showToast } from "../shared/dom.js";
import {
  cloudReady,
  firebaseAuth,
  firebaseReady,
  initFirebaseSync,
  lastCloudError,
  saveState,
  saveStateToCloudNow,
  showCloudError,
  stopFirebaseSync,
} from "../shared/firebase.js";
import { normalizeSearch } from "../shared/format.js";
import { applyUserPermissions } from "../shared/navigation.js";
import { state } from "../shared/state.js";
import {
  permissionsForUser,
  safeLocalJson,
  syncUsersConfigToState,
  users,
} from "../shared/users.js";

let firebaseLoginInProgress = false;

let currentSessionUser = null;

export async function saveUsersConfig() {
  const activeUserConfig = currentSessionUser
    ? users.find((item) => item.user === currentSessionUser.user)
    : null;
  if (activeUserConfig) {
    currentSessionUser = {
      ...currentSessionUser,
      name: activeUserConfig.name,
      role: activeUserConfig.role,
      permissions: permissionsForUser(activeUserConfig),
    };
    localStorage.setItem(
      "cimentoGestorSession",
      JSON.stringify({
        user: currentSessionUser.user,
        name: currentSessionUser.name,
        role: currentSessionUser.role,
        permissions: currentSessionUser.permissions,
      }),
    );
  }
  syncUsersConfigToState();
  try {
    localStorage.setItem(
      "cimentoGestorUsers",
      JSON.stringify(state.usersConfig),
    );
  } catch (error) {
    console.warn(
      "Não foi possível atualizar o cache local dos acessos.",
      error,
    );
  }
  saveState();
  return saveStateToCloudNow();
}

export function getLoggedUser() {
  if (currentSessionUser) return currentSessionUser;
  const savedSession = safeLocalJson("cimentoGestorSession", null);
  if (savedSession?.user) {
    const savedConfig = users.find((item) => item.user === savedSession.user);
    currentSessionUser = {
      ...savedSession,
      permissions: permissionsForUser(
        savedConfig || savedSession,
        savedConfig?.permissions || savedSession.permissions,
      ),
    };
    return currentSessionUser;
  }
  const savedUser = localStorage.getItem("cimentoGestorUser");
  return users.find((item) => item.user === savedUser);
}

function saveLoginSession(user) {
  currentSessionUser = user;
  localStorage.setItem("cimentoGestorUser", user.user);
  localStorage.setItem(
    "cimentoGestorSession",
    JSON.stringify({
      user: user.user,
      name: user.name,
      role: user.role,
      permissions: permissionsForUser(user),
    }),
  );
}

export function showLogin() {
  document.body.classList.add("login-active");
  qs("#login-error").textContent = "";
  qs("#login-user").focus();
}

function showSystem(user) {
  document.body.classList.remove("login-active");
  qs("#current-user").textContent = user.name;
  applyUserPermissions(user);
}

export function refreshCurrentUserLabel() {
  const user = getLoggedUser();
  if (user && !document.body.classList.contains("login-active")) {
    showSystem(user);
  }
}

export function syncCurrentSessionPermissions() {
  if (!currentSessionUser?.user) return;
  const activeUserConfig = currentSessionUser.email
    ? userProfileFromEmail(currentSessionUser.email)
    : users.find((item) => item.user === currentSessionUser.user);
  if (!activeUserConfig) return;
  currentSessionUser = {
    ...currentSessionUser,
    user: activeUserConfig.user,
    name: activeUserConfig.name,
    role: activeUserConfig.role,
    permissions: permissionsForUser(activeUserConfig),
  };
  try {
    localStorage.setItem(
      "cimentoGestorSession",
      JSON.stringify(currentSessionUser),
    );
  } catch (error) {
    console.warn("Não foi possível atualizar a sessão local.", error);
  }
  if (!document.body.classList.contains("login-active"))
    showSystem(currentSessionUser);
}

function userProfileFromEmail(email) {
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  const login = normalizedEmail.split("@")[0];
  const profileEmail = (item) =>
    String(item.email || "")
      .trim()
      .toLowerCase();
  const saved =
    users.find(
      (item) => profileEmail(item) === normalizedEmail && normalizedEmail,
    ) ||
    users.find((item) => !profileEmail(item) && item.user === login) ||
    users.find(
      (item) =>
        !profileEmail(item) &&
        normalizeSearch(item.name) === normalizeSearch(login),
    );
  return saved
    ? { ...saved, email: normalizedEmail }
    : {
        user: normalizedEmail,
        name: login || email,
        role: "Usuario",
        email: normalizedEmail,
      };
}

async function handleLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const login = String(data.get("user")).trim().toLowerCase();
  const password = String(data.get("password") || "");

  if (!password) {
    qs("#login-error").textContent = "Digite a senha para entrar.";
    return;
  }

  if (window.CIMENTO_FIREBASE?.enabled && !login.includes("@")) {
    qs("#login-error").textContent = "Digite o e-mail cadastrado no Firebase.";
    return;
  }

  if (window.CIMENTO_FIREBASE?.enabled && (!firebaseReady || !firebaseAuth)) {
    showCloudError(
      "Firebase nao carregou. Publique a versao atual e confira a internet.",
    );
    return;
  }

  if (firebaseReady && firebaseAuth && login.includes("@")) {
    try {
      firebaseLoginInProgress = true;
      const credential = await firebaseAuth.signInWithEmailAndPassword(
        login,
        password,
      );
      await initFirebaseSync();
      saveLoginSession(userProfileFromEmail(credential.user.email));
      if (!cloudReady) {
        showCloudError(
          `Login aceito, mas o Firestore nao conectou: ${lastCloudError || "confira regras do banco e internet"}.`,
        );
        firebaseLoginInProgress = false;
      }
      form.reset();
      showSystem(currentSessionUser);
      showToast(
        cloudReady
          ? "Login seguro realizado pelo Firebase."
          : "Login realizado. Firebase ainda nao sincronizou.",
      );
      firebaseLoginInProgress = false;
      return;
    } catch (error) {
      firebaseLoginInProgress = false;
      const messages = {
        "auth/invalid-credential": "E-mail ou senha incorretos no Firebase.",
        "auth/invalid-login-credentials":
          "E-mail ou senha incorretos no Firebase.",
        "auth/user-not-found": "Este e-mail nao esta cadastrado no Firebase.",
        "auth/wrong-password": "Senha incorreta para este e-mail.",
        "auth/invalid-email": "Digite um e-mail valido.",
        "auth/too-many-requests": "Muitas tentativas. Aguarde alguns minutos.",
        "auth/unauthorized-domain":
          "Este dominio ainda nao esta autorizado no Firebase.",
        "auth/network-request-failed":
          "Falha de internet ao consultar o Firebase.",
        "auth/operation-not-allowed":
          "Ative o metodo E-mail/senha no Firebase Authentication.",
      };
      qs("#login-error").textContent =
        messages[error.code] ||
        `Erro no Firebase: ${error.code || error.message}`;
      return;
    }
  }

  qs("#login-error").textContent =
    "Login local desativado por seguranca. Use o Firebase Auth.";
}

async function logout() {
  stopFirebaseSync();

  if (firebaseAuth?.currentUser) {
    await firebaseAuth.signOut();
  }
  currentSessionUser = null;
  localStorage.removeItem("cimentoGestorUser");
  localStorage.removeItem("cimentoGestorSession");
  showLogin();
}

export function initLogin() {
  qs("#login-form").addEventListener("submit", handleLogin);
  qs("#logout-btn").addEventListener("click", logout);

  if (firebaseAuth) {
    firebaseAuth.onAuthStateChanged(async (firebaseUser) => {
      if (firebaseUser) {
        if (firebaseLoginInProgress) return;
        await firebaseAuth.signOut();
        currentSessionUser = null;
        localStorage.removeItem("cimentoGestorUser");
        localStorage.removeItem("cimentoGestorSession");
        showLogin();
      } else {
        showLogin();
      }
    });
    return;
  }
  if (window.CIMENTO_FIREBASE?.enabled) {
    showLogin();
    showCloudError(
      "Firebase nao carregou. Abra pelo link publicado e confira a internet.",
    );
    return;
  }
  const user = getLoggedUser();
  if (user) showSystem(user);
  else showLogin();
}
