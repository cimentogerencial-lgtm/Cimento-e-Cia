// A credencial é um cookie HttpOnly. A tag pública identifica trocas de conta entre abas.
const marker = "cimentoSessionTag";
let tag = null;
let generation = 0;
let ended = () => {};

function clearSession(notify = false) {
  const previous = tag;
  tag = null;
  generation++;
  try {
    if (previous && localStorage.getItem(marker) === previous) localStorage.removeItem(marker);
  } catch {
    /* O servidor continua sendo a fonte da sessão. */
  }
  if (notify && previous) ended();
}

function remember(session) {
  if (!session?.id || !session.tag) throw new Error("Sessão inválida.");
  tag = session.tag;
  generation++;
  try {
    localStorage.setItem(marker, tag);
  } catch {
    /* Armazenamento bloqueado. */
  }
  return { id: session.id };
}

export function onSessionEnded(callback) {
  ended = callback;
}
window.addEventListener?.("storage", (event) => {
  if (event.key === marker && tag && event.newValue !== tag) clearSession(true);
});

async function request(path, { method = "GET", body, signal, headers = {} } = {}) {
  const current = generation;
  const response = await fetch("/api" + path, {
    method,
    signal,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: {
      ...headers,
      "X-Cimento": "1",
      ...(tag ? { "X-Session-Tag": tag } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  if (current !== generation) throw new Error("A sessão foi alterada.");
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error("Resposta inválida do servidor.");
  }
  if (!response.ok) {
    const problem = typeof result?.error === "object" ? result.error : result;
    if (response.status === 401 && tag && !path.startsWith("/v1/auth/")) clearSession(true);
    const error = new Error(problem?.message || "Não foi possível concluir a operação.");
    error.code = problem?.code;
    error.status = response.status;
    error.sqlState = problem?.sqlState;
    error.details = problem?.details || [];
    error.requestId = result?.meta?.requestId;
    throw error;
  }
  return result?.ok === true && Object.hasOwn(result, "data") ? result.data : result;
}

export async function signIn(email, password) {
  return remember(await request("/v1/auth/login", { method: "POST", body: { email, password } }));
}

export async function restoreSession() {
  try {
    localStorage.removeItem("cimentoSupabaseSession");
  } catch {
    /* Limpeza do cliente antigo. */
  }
  const session = await request("/v1/auth/session");
  if (!session) {
    clearSession();
    return null;
  }
  return remember(session);
}

export async function signOut() {
  // Se a rede falhar, não informar que o cookie foi invalidado.
  try {
    await request("/v1/auth/logout", { method: "POST" });
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  clearSession();
}

export function apiRequest(path, options) {
  if (!tag) return Promise.reject(new Error("Entre novamente para continuar."));
  return request(path, options);
}

export function createAccount(body) {
  return apiRequest("/v1/usuarios", { method: "POST", body });
}
