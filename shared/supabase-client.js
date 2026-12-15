const storageKey = "cimentoSupabaseSession";
let session = null;
let refreshing = null;
let ended = () => {};
let sessionGeneration = 0;

function settings() {
  const config = window.CIMENTO_SUPABASE;
  if (!config?.enabled || !config.url || !config.publishableKey) {
    throw new Error("Configure a conexão no supabase-config.js.");
  }
  const key = String(config.publishableKey);
  let privileged = key.startsWith("sb_secret_");
  if (key.split(".").length === 3) {
    try {
      const payload = key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      privileged = privileged || JSON.parse(atob(payload)).role !== "anon";
    } catch {
      privileged = true;
    }
  }
  if (privileged) {
    throw new Error(
      "Configuração pública inválida: use a chave pública do Supabase, nunca uma credencial administrativa.",
    );
  }
  return config;
}

async function request(path, { method = "GET", body, token } = {}) {
  const config = settings();
  const response = await fetch(config.url + path, {
    method,
    headers: {
      apikey: config.publishableKey,
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const result = text.trim() ? JSON.parse(text) : null;
  if (!response.ok) {
    const error = new Error(
      result?.message ||
        result?.msg ||
        result?.error_description ||
        "Falha de conexão com o Supabase.",
    );
    error.code = result?.code;
    error.status = response.status;
    throw error;
  }
  return result;
}

function setSession(value) {
  sessionGeneration += 1;
  refreshing = null;
  session = value;
  if (value) localStorage.setItem(storageKey, JSON.stringify(value));
  else localStorage.removeItem(storageKey);
}

export function onSessionEnded(callback) {
  ended = callback;
}

export async function accessToken() {
  if (!session) throw new Error("Entre novamente para continuar.");
  if (session.expires_at > Date.now() / 1000 + 60) return session.access_token;
  if (!refreshing) {
    const generation = sessionGeneration;
    const operation = request("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: session.refresh_token },
    })
      .then((value) => {
        if (generation !== sessionGeneration)
          throw new Error(
            "A sessão foi alterada durante a renovação. Entre novamente.",
          );
        value.expires_at = Date.now() / 1000 + value.expires_in;
        setSession(value);
        return value.access_token;
      })
      .catch((error) => {
        if (
          generation === sessionGeneration &&
          [400, 401, 403].includes(error.status)
        ) {
          setSession(null);
          ended();
        }
        throw error;
      })
      .finally(() => {
        if (refreshing === operation) refreshing = null;
      });
    refreshing = operation;
  }
  return refreshing;
}

export async function restoreSession() {
  settings();
  try {
    session = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (!session) return null;
    const user = await request("/auth/v1/user", { token: await accessToken() });
    return user;
  } catch (error) {
    if (
      error.status === 401 ||
      error.status === 403 ||
      error instanceof SyntaxError
    ) {
      setSession(null);
      return null;
    }
    throw error;
  }
}

export async function signIn(email, password) {
  const result = await request("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: { email, password },
  });
  result.expires_at = Date.now() / 1000 + result.expires_in;
  setSession(result);
  return result.user;
}

export async function signOut() {
  if (session)
    await request("/auth/v1/logout", {
      method: "POST",
      token: await accessToken(),
    });
  setSession(null);
}

export async function rpc(name, parameters = {}) {
  return request("/rest/v1/rpc/" + name, {
    method: "POST",
    token: await accessToken(),
    body: parameters,
  });
}

export async function createAccount(values) {
  return request("/functions/v1/manage-users", {
    method: "POST",
    token: await accessToken(),
    body: values,
  });
}
