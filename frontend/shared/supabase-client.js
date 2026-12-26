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

async function request(
  path,
  { method = "GET", body, token, headers = {} } = {},
) {
  const config = settings();
  const response = await fetch(config.url + path, {
    method,
    headers: {
      apikey: config.publishableKey,
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let result = null;
  if (text.trim()) {
    try {
      result = JSON.parse(text);
    } catch {
      result = { message: text.trim() };
    }
  }
  if (!response.ok) {
    const apiError =
      result && typeof result === "object" && result.error && typeof result.error === "object"
        ? result.error
        : null;
    const error = new Error(
      apiError?.message ||
        result?.message ||
        result?.msg ||
        result?.error_description ||
        "Falha de conexão com o Supabase.",
    );
    error.code = apiError?.code || result?.code;
    error.sqlState =
      apiError?.sqlState ||
      (typeof result?.code === "string" && /^[0-9A-Z]{5}$/.test(result.code)
        ? result.code
        : null);
    error.details = Array.isArray(apiError?.details) ? apiError.details : [];
    error.requestId =
      result?.meta?.requestId || response.headers?.get?.("x-request-id") || null;
    error.status = response.status;
    throw error;
  }
  return result;
}

function isValidStoredSession(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.access_token === "string" &&
      value.access_token.trim() &&
      Number.isFinite(Number(value.expires_at)),
  );
}

function setSession(value) {
  sessionGeneration += 1;
  refreshing = null;
  session = value;
  if (value) localStorage.setItem(storageKey, JSON.stringify(value));
  else localStorage.removeItem(storageKey);
}

function expireSession(generation) {
  if (generation !== sessionGeneration) return;
  setSession(null);
  ended();
}

export function onSessionEnded(callback) {
  ended = callback;
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return;
    if (!event.newValue) {
      if (!session) return;
      sessionGeneration += 1;
      refreshing = null;
      session = null;
      ended();
      return;
    }
    try {
      const next = JSON.parse(event.newValue);
      if (isValidStoredSession(next)) {
        session = next;
      }
    } catch {
      /* Ignora valor inválido gravado em outra aba. */
    }
  });
}

async function refreshAccessToken({ force = false } = {}) {
  if (!session) throw new Error("Entre novamente para continuar.");
  if (!force && session.expires_at > Date.now() / 1000 + 60) {
    return session.access_token;
  }
  const generation = sessionGeneration;
  const previousRefreshToken = session.refresh_token;
  if (!previousRefreshToken) {
    expireSession(generation);
    throw new Error("Sua sessão expirou. Entre novamente.");
  }
  if (!refreshing) {
    const operation = request("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: previousRefreshToken },
    })
      .then((value) => {
        if (generation !== sessionGeneration)
          throw new Error(
            "A sessão foi alterada durante a renovação. Entre novamente.",
          );
        const nextSession = {
          ...value,
          refresh_token: value.refresh_token || previousRefreshToken,
          expires_at: Date.now() / 1000 + Number(value.expires_in || 0),
        };
        setSession(nextSession);
        return nextSession.access_token;
      })
      .catch((error) => {
        if (
          generation === sessionGeneration &&
          [400, 401, 403].includes(error.status)
        ) {
          expireSession(generation);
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

export async function accessToken() {
  return refreshAccessToken({ force: false });
}

export async function restoreSession() {
  settings();
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (!stored) return null;
    if (!isValidStoredSession(stored)) {
      setSession(null);
      return null;
    }
    session = stored;
    const user = await request("/auth/v1/user", { token: await accessToken() });
    return user;
  } catch (error) {
    if (
      error.status === 400 ||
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
  result.expires_at = Date.now() / 1000 + Number(result.expires_in || 0);
  setSession(result);
  return result.user;
}

export async function signOut() {
  const current = session;
  try {
    if (current?.access_token) {
      const token =
        current.expires_at > Date.now() / 1000 + 5
          ? current.access_token
          : await accessToken();
      await request("/auth/v1/logout", {
        method: "POST",
        token,
      });
    }
  } catch (error) {
    if (![400, 401, 403].includes(error?.status)) {
      console.warn("Falha ao revogar sessão remota no logout:", error?.message);
    }
  } finally {
    setSession(null);
  }
}

async function authenticatedRequest(
  path,
  { method = "POST", body, headers = {} } = {},
) {
  const token = await accessToken();
  const requestGeneration = sessionGeneration;
  try {
    return await request(path, { method, body, token, headers });
  } catch (error) {
    if (error?.status !== 401 || requestGeneration !== sessionGeneration) {
      throw error;
    }
    const refreshedToken = await refreshAccessToken({ force: true });
    const retryGeneration = sessionGeneration;
    try {
      return await request(path, { method, body, token: refreshedToken, headers });
    } catch (retryError) {
      if (retryError?.status === 401 && retryGeneration === sessionGeneration) {
        expireSession(retryGeneration);
      }
      throw retryError;
    }
  }
}

export async function apiEnvelopeRequest(
  endpointPath,
  { method = "GET", body, headers = {} } = {},
) {
  const config = settings();
  const basePath = String(config.apiBasePath || "/functions/v1/cimento-api").replace(
    /\/+$/,
    "",
  );
  const normalizedPath = String(endpointPath || "").startsWith("/")
    ? String(endpointPath)
    : `/${endpointPath}`;
  return authenticatedRequest(basePath + normalizedPath, {
    method,
    body,
    headers,
  });
}

export async function apiRequest(endpointPath, options = {}) {
  const result = await apiEnvelopeRequest(endpointPath, options);
  if (result && typeof result === "object" && result.ok === true && "data" in result) {
    return result.data;
  }
  return result;
}

export async function rpc(name, parameters = {}) {
  return authenticatedRequest("/rest/v1/rpc/" + name, {
    method: "POST",
    body: parameters,
  });
}

export async function createAccount(values) {
  return authenticatedRequest("/functions/v1/manage-users", {
    method: "POST",
    body: values,
  });
}
