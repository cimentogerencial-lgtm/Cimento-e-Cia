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

const { createApp } = require("../backend/app.mjs");
const { startHttp } = require("./helpers/http.cjs");

async function loginHarness(t, { failRefresh = false, failLogout = false } = {}) {
  let renewals = 0;
  const app = createApp(
    {
      NODE_ENV: "production",
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    },
    async (url, options) => {
      if (url.includes("grant_type=password"))
        return Response.json({
          user: { id: "u-1" },
          access_token: "jwt-first",
          refresh_token: "refresh-private",
          expires_in: 3600,
        });
      if (url.includes("grant_type=refresh_token")) {
        renewals++;
        assert.equal(
          JSON.parse(options.body).refresh_token,
          renewals === 1 ? "refresh-private" : "refresh-next",
        );
        if (failRefresh) return Response.json({}, { status: 400 });
        return Response.json({
          user: { id: "u-1" },
          access_token: "jwt-next",
          refresh_token: "refresh-next",
          expires_in: 3600,
        });
      }
      if (url.endsWith("/auth/v1/user")) {
        if (options.headers.Authorization === "Bearer jwt-first")
          return Response.json({}, { status: 401 });
        assert.equal(options.headers.Authorization, "Bearer jwt-next");
        return Response.json({ id: "u-1" });
      }
      if (url.includes("/auth/v1/logout")) {
        if (failLogout) throw new Error("offline");
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/rpc/cimento_api_health")) return Response.json({ status: "ok" });
      throw new Error("Requisição inesperada");
    },
  );
  const { base: origin, fetch } = await startHttp(t, app);
  const base = origin + "/api/v1/";
  const auth = await fetch(base + "auth/login", {
    method: "POST",
    headers: { "X-Cimento": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ email: "a@local", password: syntheticStrongPass }),
  });
  assert.equal(auth.status, 200);
  const cookie = auth.headers.get("set-cookie");
  for (const part of ["__Host-cimento=", "Secure", "HttpOnly", "SameSite=Strict", "Path=/"])
    assert.ok(cookie.includes(part));
  const info = await auth.json();
  assert.deepEqual(Object.keys(info).sort(), ["id", "tag"]);
  const headers = { Cookie: cookie.split(";")[0], "X-Session-Tag": info.tag, "X-Cimento": "1" };
  const request = (path = "health", extra = {}, method = "GET", body) =>
    fetch(base + path, { method, headers: { ...headers, ...extra }, body });
  return { request, renewals: () => renewals };
}

test("renovação de duas requisições concorrentes compartilha um único refresh no servidor", async (t) => {
  const h = await loginHarness(t);
  const responses = await Promise.all([h.request(), h.request()]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200],
  );
  assert.equal(h.renewals(), 1);
});
test("refresh revogado encerra a sessão no servidor", async (t) => {
  const h = await loginHarness(t, { failRefresh: true });
  assert.equal((await h.request()).status, 401);
  assert.equal(await (await h.request("auth/session")).json(), null);
});
test("cookie sem tag, origem externa ou tentativa de reutilizar sessão de outra aba são bloqueados", async (t) => {
  const h = await loginHarness(t);
  assert.equal((await h.request("health", { "X-Session-Tag": "errada" })).status, 401);
  assert.equal((await h.request("auth/logout", { "Sec-Fetch-Site": "cross-site" }, "POST")).status, 403);
  assert.equal((await h.request("health", { "X-Cimento": "" })).status, 403);
  assert.equal((await h.request("workspace")).status, 403);
});
test("logout invalida a sessão no Express mesmo em falha de revogação remota", async (t) => {
  const h = await loginHarness(t, { failLogout: true });
  const result = await h.request("auth/logout", {}, "POST");
  assert.equal((await result.json()).revoked, false);
  assert.equal((await h.request()).status, 401);
});
test("troca de conta em outra aba encerra a sessão da interface e tokens antigos são descartados", async () => {
  const localStorage = createStorage();
  const window = createWindowTarget();
  const app = await loadApplication({
    localStorage,
    window,
    fetch: async () => jsonResponse({ id: "u-1", tag: "tag1" }),
  });
  const client = await app.load("shared/http.js");
  let ended = 0;
  client.onSessionEnded(() => ended++);
  localStorage.setItem("cimentoSupabaseSession", "token-obsoleto");
  await client.restoreSession();
  assert.equal(localStorage.getItem("cimentoSupabaseSession"), null);
  window.dispatchEvent({ type: "storage", key: "cimentoSessionTag", newValue: "tag2" });
  assert.equal(ended, 1);
  await assert.rejects(client.apiRequest("/v1/health"), /Entre novamente/);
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
    if (url.includes("/v1/auth/session")) return jsonResponse({ id: "u-1", tag: "api" });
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

  const client = await app.load("shared/http.js");
  const sync = await app.load("shared/sync.js");
  sync.configureSync({ render: () => {} });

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
  assert.equal(revokedDetail?.message, "Acesso não autorizado ao Cimento & Cia.");
});

async function loadEdgeFunction(values, fetcher) {
  let handler;
  const source = await fs.readFile(path.join(root, "supabase/functions/manage-users/index.ts"), "utf8");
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
          for (const key of Object.keys(security)) this.setExport(key, security[key]);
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
      if (route === "/rest/v1/rpc/cimento_is_administrator") return Response.json(true);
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

  const acessosBtn = dom.window.document.querySelector('[data-config-tab-button="acessos"]');
  const permissoesBtn = dom.window.document.querySelector('[data-config-tab-button="permissoes"]');
  const vendedoresBtn = dom.window.document.querySelector('[data-config-tab-button="vendedores"]');
  const acessosPanel = dom.window.document.querySelector('[data-config-tab-panel="acessos"]');
  const vendedoresPanel = dom.window.document.querySelector('[data-config-tab-panel="vendedores"]');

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

test("consultas automáticas não prorrogam o tempo de inatividade e a sessão tem limite absoluto", async (t) => {
  const start = Date.now();
  const now = t.mock.method(Date, "now", () => start);
  const h = await loginHarness(t);
  now.mock.mockImplementation(() => start + 59 * 60000);
  assert.equal((await h.request("health", { "X-Cimento-Poll": "1" })).status, 200);
  now.mock.mockImplementation(() => start + 60 * 60000);
  assert.equal((await h.request()).status, 401);
  const active = await loginHarness(t);
  for (let minute = 30; minute <= 480; minute += 30) {
    now.mock.mockImplementation(() => start + (60 + minute) * 60000);
    assert.equal((await active.request()).status, minute === 480 ? 401 : 200);
  }
});

test("gravações compostas da sessão exigem chave de reenvio nas duas rotas", async (t) => {
  const h = await loginHarness(t);
  const body = JSON.stringify({ expectedRevision: 1, changes: { drivers: ["Teste"] } });
  for (const [path, method] of [
    ["workspace/mutations", "POST"],
    ["workspace", "PATCH"],
  ]) {
    const result = await h.request(path, { "Content-Type": "application/json" }, method, body);
    assert.equal(result.status, 400);
    assert.equal((await result.json()).error.code, "MISSING_IDEMPOTENCY_KEY");
  }
});
