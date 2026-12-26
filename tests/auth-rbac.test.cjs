const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");
const { JSDOM } = require("jsdom");
const security = require("../supabase/functions/_shared/security.mjs");
const { loadApplication } = require("./helpers/modules.cjs");

const root = path.resolve(__dirname, "..");
const syntheticSecret = ["sb", "secret", "synthetic", "key", "33"].join("_");
const syntheticStrongPass = ["senha", "forte", "33"].join("-");
const syntheticShortPass = ["1234", "567"].join("");

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    has: (key) => map.has(key),
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? "" : JSON.stringify(body)),
  };
}

function createWindowTarget() {
  const listeners = new Map();
  return {
    CIMENTO_SUPABASE: {
      enabled: true,
      url: "https://example.test",
      publishableKey: "sb_publishable_synthetic",
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
  };
}

test("401 na API tenta renovação única do token e conclui sem encerrar sessão", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  let apiAttempts = 0;
  let refreshCalls = 0;
  let ended = 0;

  const app = await loadApplication({
    window,
    localStorage,
    fetch: async (url, options) => {
      if (url.includes("grant_type=password")) {
        return jsonResponse({
          user: { id: "u-1" },
          access_token: "token-inicial",
          refresh_token: "refresh-1",
          expires_in: 3600,
        });
      }
      if (url.includes("grant_type=refresh_token")) {
        refreshCalls += 1;
        assert.equal(JSON.parse(options.body).refresh_token, "refresh-1");
        return jsonResponse({
          access_token: "token-renovado",
          refresh_token: "refresh-2",
          expires_in: 3600,
        });
      }
      if (url.includes("/api/v1/modulo")) {
        apiAttempts += 1;
        if (apiAttempts === 1) {
          assert.equal(options.headers.Authorization, "Bearer token-inicial");
          return jsonResponse({ message: "JWT expired" }, 401);
        }
        assert.equal(options.headers.Authorization, "Bearer token-renovado");
        return jsonResponse({ ok: true, data: { revision: 7, state: {} } });
      }
      throw new Error("URL inesperada: " + url);
    },
  });

  const client = await app.load("shared/supabase-client.js");
  client.onSessionEnded(() => {
    ended += 1;
  });
  await client.signIn("admin@example.test", syntheticStrongPass);
  const result = await client.apiRequest("/v1/modulo");
  assert.equal(result.revision, 7);
  assert.equal(apiAttempts, 2);
  assert.equal(refreshCalls, 1);
  assert.equal(ended, 0);
  assert.equal(await client.accessToken(), "token-renovado");
});

test("401 na API com falha de renovação encerra a sessão e limpa o armazenamento", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  let ended = 0;

  const app = await loadApplication({
    window,
    localStorage,
    fetch: async (url) => {
      if (url.includes("grant_type=password")) {
        return jsonResponse({
          user: { id: "u-1" },
          access_token: "token-revogado",
          refresh_token: "refresh-revogado",
          expires_in: 3600,
        });
      }
      if (url.includes("grant_type=refresh_token")) {
        return jsonResponse({ error_description: "Invalid Refresh Token" }, 400);
      }
      if (url.includes("/api/v1/modulo")) {
        return jsonResponse({ message: "JWT revoked" }, 401);
      }
      throw new Error("URL inesperada: " + url);
    },
  });

  const client = await app.load("shared/supabase-client.js");
  client.onSessionEnded(() => {
    ended += 1;
  });
  await client.signIn("admin@example.test", syntheticStrongPass);
  await assert.rejects(client.apiRequest("/v1/modulo"), /Invalid Refresh Token/);
  assert.equal(ended, 1);
  assert.equal(localStorage.getItem("cimentoSupabaseSession"), null);
});

test("restoreSession limpa sessão corrompida ou com refresh revogado (400)", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  let calls = 0;

  const app = await loadApplication({
    window,
    localStorage,
    fetch: async (url) => {
      calls += 1;
      if (url.includes("grant_type=refresh_token")) {
        return jsonResponse({ msg: "Refresh token revogado" }, 400);
      }
      throw new Error("URL inesperada: " + url);
    },
  });

  const client = await app.load("shared/supabase-client.js");

  localStorage.setItem(
    "cimentoSupabaseSession",
    JSON.stringify({ access_token: "", expires_at: "invalido" }),
  );
  assert.equal(await client.restoreSession(), null);
  assert.equal(localStorage.getItem("cimentoSupabaseSession"), null);
  assert.equal(calls, 0);

  localStorage.setItem(
    "cimentoSupabaseSession",
    JSON.stringify({
      access_token: "expirado",
      refresh_token: "revogado",
      expires_at: 1,
    }),
  );
  assert.equal(await client.restoreSession(), null);
  assert.equal(localStorage.getItem("cimentoSupabaseSession"), null);
  assert.equal(calls, 1);
});

test("signOut limpa a sessão local mesmo quando o logout remoto falha", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  const app = await loadApplication({
    window,
    localStorage,
    fetch: async (url) => {
      if (url.includes("grant_type=password")) {
        return jsonResponse({
          user: { id: "u-1" },
          access_token: "token-ok",
          refresh_token: "refresh-ok",
          expires_in: 3600,
        });
      }
      if (url.includes("/auth/v1/logout")) {
        throw new Error("Sem conexão");
      }
      throw new Error("URL inesperada: " + url);
    },
  });

  const client = await app.load("shared/supabase-client.js");
  await client.signIn("admin@example.test", syntheticStrongPass);
  assert.ok(localStorage.getItem("cimentoSupabaseSession"));
  await client.signOut();
  assert.equal(localStorage.getItem("cimentoSupabaseSession"), null);
  await assert.rejects(client.accessToken(), /Entre novamente/);
});

test("logout em outra aba encerra a sessão na aba atual via evento storage", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  let ended = 0;

  const app = await loadApplication({
    window,
    localStorage,
    fetch: async () =>
      jsonResponse({
        user: { id: "u-1" },
        access_token: "token-aba",
        refresh_token: "refresh-aba",
        expires_in: 3600,
      }),
  });

  const client = await app.load("shared/supabase-client.js");
  client.onSessionEnded(() => {
    ended += 1;
  });
  await client.signIn("admin@example.test", syntheticStrongPass);

  const storageEvent = new Event("storage");
  storageEvent.key = "cimentoSupabaseSession";
  storageEvent.newValue = null;
  window.dispatchEvent(storageEvent);

  assert.equal(ended, 1);
  await assert.rejects(client.accessToken(), /Entre novamente/);
});

test("revogação de acesso (42501) durante polling encerra sincronização e notifica o login", async () => {
  const window = createWindowTarget();
  const localStorage = createStorage();
  const timers = [];
  let revokedDetail = null;
  window.addEventListener("cimento-access-revoked", (event) => {
    revokedDetail = event.detail;
  });

  let callCount = 0;
  let fetchHandler = async (url) => {
    if (url.includes("/auth/v1/user")) return jsonResponse({ id: "u-1" });
    callCount += 1;
    if (callCount === 1) {
      return jsonResponse({
        revision: 1,
        state: { usersConfig: [] },
        profile: {
          user: "u-1",
          name: "Operador",
          role: "Usuario",
          administrator: false,
          permissions: { pedidos: true },
        },
      });
    }
    return jsonResponse(
      {
        code: "42501",
        message: "Acesso não autorizado ao Cimento & Cia.",
      },
      403,
    );
  };
  const app = await loadApplication({
    window,
    document: {
      hidden: false,
      querySelector: () => null,
      createElement: () => ({
        setAttribute() {},
        style: {},
        remove() {},
      }),
      body: { append() {} },
    },
    localStorage,
    sessionStorage: createStorage(),
    setInterval: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    fetch: (url, options) => fetchHandler(url, options),
  });

  const client = await app.load("shared/supabase-client.js");
  const sync = await app.load("shared/sync.js");
  sync.configureSync({ render: () => {}, initializeState: () => {} });

  localStorage.setItem(
    "cimentoSupabaseSession",
    JSON.stringify({
      access_token: "token-ok",
      refresh_token: "refresh-ok",
      expires_at: Date.now() / 1000 + 3600,
    }),
  );
  const authUser = await client.restoreSession();
  assert.equal(authUser.id, "u-1");

  await sync.initializeSync(authUser);
  assert.equal(sync.cloudReady, true);
  assert.equal(timers.length, 1);

  await timers[0]();
  assert.equal(sync.cloudReady, false);
  assert.equal(
    revokedDetail?.message,
    "Acesso não autorizado ao Cimento & Cia.",
  );
});

async function loadEdgeFunction(values, fetcher) {
  let handler;
  const source = await fs.readFile(
    path.join(root, "supabase/functions/manage-users/index.ts"),
    "utf8",
  );
  const context = vm.createContext({
    Deno: {
      env: { get: (name) => values[name] },
      serve: (fn) => {
        handler = fn;
      },
    },
    fetch: fetcher,
    Response,
    Request,
    URL,
    Error,
    console,
  });
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source), {
    context,
  });
  await module.link(
    () =>
      new vm.SyntheticModule(
        Object.keys(security),
        function () {
          for (const key of Object.keys(security))
            this.setExport(key, security[key]);
        },
        { context },
      ),
  );
  await module.evaluate();
  return handler;
}

test("manage-users rejeita token ausente com 401 e valida senha forte (>=8), e-mail e JSON", async () => {
  let networkCalls = 0;
  const handler = await loadEdgeFunction(
    {
      SUPABASE_URL: "https://database.example.test",
      SUPABASE_SERVICE_ROLE_KEY: syntheticSecret,
    },
    async (url) => {
      networkCalls += 1;
      const route = new URL(url).pathname;
      if (route === "/auth/v1/user") return Response.json({ id: "admin-1" });
      if (route === "/rest/v1/rpc/cimento_is_administrator")
        return Response.json(true);
      throw new Error("Não deveria criar usuário em payload inválido: " + route);
    },
  );

  // Sem Authorization -> 401 imediato sem bater no Auth
  const unauth = await handler(
    new Request("https://fn.example.test", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  );
  assert.equal(unauth.status, 401);
  assert.equal(networkCalls, 0);

  // JSON malformado -> 400
  const malformed = await handler(
    new Request("https://fn.example.test", {
      method: "POST",
      headers: { Authorization: "Bearer valid-token" },
      body: "{invalido",
    }),
  );
  assert.equal(malformed.status, 400);

  // Senha curta (< 8) -> 400
  const shortPwd = await handler(
    new Request("https://fn.example.test", {
      method: "POST",
      headers: { Authorization: "Bearer valid-token" },
      body: JSON.stringify({
        name: "Teste",
        email: "teste@example.test",
        password: syntheticShortPass,
        role: "Usuario",
      }),
    }),
  );
  assert.equal(shortPwd.status, 400);

  // E-mail malformado -> 400
  const badEmail = await handler(
    new Request("https://fn.example.test", {
      method: "POST",
      headers: { Authorization: "Bearer valid-token" },
      body: JSON.stringify({
        name: "Teste",
        email: "invalido@sem-dominio",
        password: syntheticStrongPass,
        role: "Usuario",
      }),
    }),
  );
  assert.equal(badEmail.status, 400);
});

test("UI oculta abas de acessos/permissões para não-administrador com permissão de configurações", async (t) => {
  const indexHtml = await fs.readFile(path.join(root, "frontend/index.html"), "utf8");
  const configHtml = await fs.readFile(
    path.join(root, "frontend/configuracoes/configuracoes.html"),
    "utf8",
  );
  const dom = new JSDOM(
    indexHtml.replace(
      /<main[\s\S]*?<\/main>/,
      `<main class="content"><div id="toast"></div>${configHtml}</main>`,
    ),
    { url: "https://app.example.test/" },
  );
  t.after(() => dom.window.close());

  let networkCalls = 0;
  const app = await loadApplication({
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    FormData: dom.window.FormData,
    CSS: { escape: (value) => String(value) },
    fetch: async () => {
      networkCalls += 1;
      throw new Error("Não deveria chamar a rede");
    },
  });

  const sessionMod = await app.load("shared/session.js");
  const navigation = await app.load("shared/navigation.js");
  const config = await app.load("configuracoes/configuracoes.js");
  navigation.configureNavigation({ renderView: () => {}, renderCommon: () => {} });

  // Perfil não-administrador com configuracoes: true
  sessionMod.setLoggedUser({
    user: "op-1",
    name: "Operador Config",
    role: "Operacional",
    administrator: false,
    permissions: { configuracoes: true },
  });
  config.renderUsersSettings();

  const acessosBtn = dom.window.document.querySelector(
    '[data-config-tab-button="acessos"]',
  );
  const permissoesBtn = dom.window.document.querySelector(
    '[data-config-tab-button="permissoes"]',
  );
  const vendedoresBtn = dom.window.document.querySelector(
    '[data-config-tab-button="vendedores"]',
  );
  const acessosPanel = dom.window.document.querySelector(
    '[data-config-tab-panel="acessos"]',
  );
  const vendedoresPanel = dom.window.document.querySelector(
    '[data-config-tab-panel="vendedores"]',
  );

  assert.equal(acessosBtn.hidden, true);
  assert.equal(permissoesBtn.hidden, true);
  assert.equal(vendedoresBtn.classList.contains("active"), true);
  assert.equal(acessosPanel.hidden, true);
  assert.equal(vendedoresPanel.hidden, false);

  // Tentativa explícita de abrir aba restrita continua redirecionando para vendedores
  config.showConfigTab("acessos");
  assert.equal(acessosPanel.hidden, true);
  assert.equal(vendedoresPanel.hidden, false);

  // Usuário administrador visualiza normalmente as abas administrativas
  sessionMod.setLoggedUser({
    user: "adm-1",
    name: "Gestora",
    role: "Gestão",
    administrator: true,
    permissions: {},
  });
  config.renderUsersSettings();
  config.showConfigTab("acessos");
  assert.equal(acessosBtn.hidden, false);
  assert.equal(permissoesBtn.hidden, false);
  assert.equal(acessosPanel.hidden, false);

  // Usuário sem nenhuma permissão de tela limpa view ativa
  const nav = dom.window.document.querySelector(".nav-item[data-view='dashboard']");
  const view = dom.window.document.querySelector("#configuracoes");
  if (nav) nav.classList.add("active");
  view.classList.add("active");
  navigation.applyUserPermissions({
    user: "zero",
    role: "Usuario",
    administrator: false,
    permissions: {},
  });
  assert.equal(view.classList.contains("active"), false);
  assert.equal(networkCalls, 0);
});
