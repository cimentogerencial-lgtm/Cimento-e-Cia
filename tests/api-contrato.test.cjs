const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startApi } = require("./helpers/http.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

const syntheticSecret = ["sb", "secret", "synthetic", "api", "41"].join("_");
const syntheticPublic = ["sb", "publishable", "synthetic", "api", "41"].join("_");
const syntheticStrongPass = ["senha", "forte", "41"].join("-");

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function createWindowTarget() {
  const listeners = new Map();
  return {
    setTimeout: () => 1,
    clearTimeout: () => {},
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

test("Etapa 4.1: preflight CORS, cabeçalhos seguros, 500 de configuração, 404 e 405 com Allow", async (t) => {
  let downstreamCalls = 0;
  const misconfigured = await startApi(t, {}, async () => {
    downstreamCalls += 1;
  });

  const preflight = await misconfigured(
    new Request("https://api.example.test/v1/workspace", {
      method: "OPTIONS",
      headers: { "X-Request-Id": "req-preflight-41" },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("x-request-id"), "req-preflight-41");
  assert.equal(preflight.headers.get("x-content-type-options"), "nosniff");
  assert.equal(preflight.headers.get("cache-control"), "no-store");

  const configErr = await misconfigured(
    new Request("https://api.example.test/v1/workspace", { method: "GET" }),
  );
  assert.equal(configErr.status, 500);
  const configBody = await configErr.json();
  assert.equal(configBody.ok, false);
  assert.equal(configBody.error.code, "SERVER_MISCONFIGURED");
  assert.equal(downstreamCalls, 0);

  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
      ALLOWED_ORIGIN: "https://cimento.example.test",
    },
    async () => {
      downstreamCalls += 1;
      throw new Error("Não deveria chamar upstream em 404/405");
    },
  );

  const notFound = await handler(
    new Request("https://api.example.test/v1/rota-inexistente", {
      method: "GET",
      headers: { Authorization: "Bearer tok" },
    }),
  );
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("access-control-allow-origin"), "https://cimento.example.test");
  assert.equal(notFound.headers.get("vary"), "Origin");
  const notFoundBody = await notFound.json();
  assert.equal(notFoundBody.ok, false);
  assert.equal(notFoundBody.error.code, "NOT_FOUND");

  const wrongMethod = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "DELETE",
      headers: { Authorization: "Bearer tok" },
    }),
  );
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST, OPTIONS");
  const wrongMethodBody = await wrongMethod.json();
  assert.equal(wrongMethodBody.error.code, "METHOD_NOT_ALLOWED");
  assert.equal(downstreamCalls, 0);
});

test("Etapa 4.1: autenticação JWT (401), permissão/RLS (403) e conflitos (409) com redação de segredos (500)", async (t) => {
  let authValid = false;
  let rpcBehavior = "ok";
  let rpcCalls = 0;
  let authCalls = 0;

  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
      SUPABASE_SERVICE_ROLE_KEY: syntheticSecret,
    },
    async (url, options) => {
      const route = new URL(url).pathname;
      if (route === "/auth/v1/user") {
        authCalls += 1;
        if (!authValid) {
          return Response.json({ message: "JWT expired" }, { status: 401 });
        }
        return Response.json({ id: "user-41", email: "user@example.test" });
      }
      rpcCalls += 1;
      // Garante que a API encaminha o JWT do usuário e nunca Bearer service_role!
      assert.equal(options.headers.Authorization, "Bearer user-jwt-41");
      if (rpcBehavior === "forbidden") {
        return Response.json(
          { code: "42501", message: "Sem permissão para alterar este conjunto de dados." },
          { status: 403 },
        );
      }
      if (rpcBehavior === "revision_conflict") {
        return Response.json(
          { code: "40001", message: "Os dados foram alterados em outra sessão." },
          { status: 400 },
        );
      }
      if (rpcBehavior === "duplicate_conflict") {
        return Response.json(
          { code: "23505", message: "Chave de idempotência já utilizada para outra alteração." },
          { status: 409 },
        );
      }
      if (rpcBehavior === "leak_secret") {
        return Response.json(
          { message: `Erro interno com ${syntheticSecret} e user-jwt-41` },
          { status: 500 },
        );
      }
      return Response.json({ revision: 9, schema: "cimento_core" });
    },
  );

  // 1. Sem header Authorization -> 401 sem bater no Auth
  const missingAuth = await handler(
    new Request("https://api.example.test/v1/workspace", { method: "GET" }),
  );
  assert.equal(missingAuth.status, 401);
  assert.equal((await missingAuth.json()).error.code, "AUTH_REQUIRED");
  assert.equal(authCalls, 0);

  // 2. Token rejeitado pelo Supabase Auth -> 401 antes de validar ou tocar banco
  const expiredAuth = await handler(
    new Request("https://api.example.test/v1/workspace", {
      method: "GET",
      headers: { Authorization: "Bearer user-jwt-41" },
    }),
  );
  assert.equal(expiredAuth.status, 401);
  assert.equal((await expiredAuth.json()).error.code, "INVALID_TOKEN");
  assert.equal(rpcCalls, 0);

  authValid = true;

  // 3. Violação RBAC/RLS (42501) -> 403 FORBIDDEN
  rpcBehavior = "forbidden";
  const forbidden = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-jwt-41",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expectedRevision: 1, changes: { freightRates: [] } }),
    }),
  );
  assert.equal(forbidden.status, 403);
  const forbiddenBody = await forbidden.json();
  assert.equal(forbiddenBody.error.code, "FORBIDDEN");
  assert.equal(forbiddenBody.error.sqlState, "42501");

  // 4. Conflito otimista de revisão (40001) -> 409 REVISION_CONFLICT
  rpcBehavior = "revision_conflict";
  const conflict = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-jwt-41",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expectedRevision: 1, changes: { drivers: ["João"] } }),
    }),
  );
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.json();
  assert.equal(conflictBody.error.code, "REVISION_CONFLICT");
  assert.equal(conflictBody.error.sqlState, "40001");

  // 5. Conflito de duplicidade/idempotência (23505) -> 409 DUPLICATE_CONFLICT
  rpcBehavior = "duplicate_conflict";
  const duplicate = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-jwt-41",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-key-1",
      },
      body: JSON.stringify({ expectedRevision: 1, changes: { drivers: ["Maria"] } }),
    }),
  );
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, "DUPLICATE_CONFLICT");

  // 6. Erro 500 nunca vaza chaves secretas ou JWT
  rpcBehavior = "leak_secret";
  const internalErr = await handler(
    new Request("https://api.example.test/v1/health", {
      method: "GET",
      headers: { Authorization: "Bearer user-jwt-41" },
    }),
  );
  assert.equal(internalErr.status, 500);
  const errText = await internalErr.text();
  assert.equal(errText.includes(syntheticSecret), false);
  assert.equal(errText.includes("user-jwt-41"), false);
});

test("Etapa 4.1: validação de payload (400, 413 e 422 com details estruturados) e sanitização antes do banco", async (t) => {
  let rpcCalls = 0;
  let lastSavedPayload = null;

  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
    },
    async (url, options) => {
      const route = new URL(url).pathname;
      if (route === "/auth/v1/user") {
        return Response.json({ id: "user-41" });
      }
      rpcCalls += 1;
      lastSavedPayload = JSON.parse(options.body);
      return Response.json({ revision: 2, schema: "cimento_core" });
    },
  );

  // Content-Type inválido -> 400
  const wrongType = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "text/plain",
      },
      body: "{}",
    }),
  );
  assert.equal(wrongType.status, 400);
  assert.equal((await wrongType.json()).error.code, "INVALID_CONTENT_TYPE");

  // JSON malformado -> 400
  const badJson = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
      },
      body: "{invalido",
    }),
  );
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, "INVALID_JSON");

  // Payload acima do limite -> 413
  const tooLarge = await handler(
    new Request("https://api.example.test/v1/workspace/mutations", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
      },
      body: "x".repeat(10 * 1024 * 1024 + 1),
    }),
  );
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).error.code, "PAYLOAD_TOO_LARGE");

  // Query params inválidos -> 400
  for (const invalidUrl of [
    "https://api.example.test/v1/workspace?knownRevision=-3",
    "https://api.example.test/v1/relatorios/pedidos?dataInicio=2026-02-30",
    "https://api.example.test/v1/relatorios/pedidos?vendedorId=nao-uuid",
    "https://api.example.test/v1/estoque/saldos?unidade=Invalida",
    "https://api.example.test/v1/financeiro/recebiveis-resumo?limite=0",
  ]) {
    const res = await handler(
      new Request(invalidUrl, {
        method: "GET",
        headers: { Authorization: "Bearer tok" },
      }),
    );
    assert.equal(res.status, 400, invalidUrl);
    const body = await res.json();
    assert.equal(body.error.code, "INVALID_QUERY_PARAM");
    assert.ok(body.error.details.length > 0);
  }

  // Validações semânticas de domínio -> 422 VALIDATION_ERROR sem tocar o banco
  const invalidPayloads = [
    { name: "changes", body: { expectedRevision: 1, changes: {} }, expectedField: "changes" },
    {
      name: "changes.orders.upserts[0].deliveryForecast",
      body: {
        expectedRevision: 1,
        changes: { orders: { upserts: [{ id: "PV-1", deliveryForecast: "2026-02-29" }] } },
      },
      expectedField: "changes.orders.upserts[0].deliveryForecast",
    },
    {
      name: "changes.stockEntries[0].date",
      body: { expectedRevision: 1, changes: { stockEntries: [{ id: "ENT-1", date: "2026-04-31" }] } },
      expectedField: "changes.stockEntries[0].date",
    },
    {
      name: "changes.receivables[0].due",
      body: { expectedRevision: 1, changes: { receivables: [{ id: "REC-1", due: "2026-00-00" }] } },
      expectedField: "changes.receivables[0].due",
    },
    {
      name: "sem expectedRevision",
      body: { changes: { drivers: ["Carlos"] } },
      expectedField: "expectedRevision",
    },
    {
      name: "usersConfig em mutação operacional",
      body: { expectedRevision: 1, changes: { usersConfig: [] } },
      expectedField: "changes.usersConfig",
    },
    {
      name: "chave de estado desconhecida",
      body: { expectedRevision: 1, changes: { campoInventado: [] } },
      expectedField: "changes.campoInventado",
    },
    {
      name: "quantidade negativa em pedido",
      body: {
        expectedRevision: 1,
        changes: { orders: [{ id: "PV-01", qty: -10, price: 20, value: 0 }] },
      },
      expectedField: "changes.orders[0].qty",
    },
    {
      name: "tipo de frete inválido em pedido",
      body: {
        expectedRevision: 1,
        changes: { orders: [{ id: "PV-01", freightType: "aereo" }] },
      },
      expectedField: "changes.orders[0].freightType",
    },
    {
      name: "alocação de entrada com quantidade <= 0",
      body: {
        expectedRevision: 1,
        changes: {
          stockEntries: [{ id: "ENT-1", quantity: 10, allocations: [{ type: "stock", qty: 0 }] }],
        },
      },
      expectedField: "changes.stockEntries[0].allocations[0].qty",
    },
    {
      name: "patch posicional com ordinal fora do limite",
      body: {
        expectedRevision: 1,
        changes: {
          drivers: { length: 1, items: [{ ordinal: 2, payload: "Carlos" }] },
        },
      },
      expectedField: "changes.drivers.items[0]",
    },
    {
      name: "data de trava de estoque em formato inválido",
      body: { expectedRevision: 1, changes: { stockLockDate: "15/12/2026" } },
      expectedField: "changes.stockLockDate",
    },
  ];

  for (const item of invalidPayloads) {
    const res = await handler(
      new Request("https://api.example.test/v1/workspace/mutations", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(item.body),
      }),
    );
    assert.equal(res.status, 422, item.name);
    const body = await res.json();
    assert.equal(body.error.code, "VALIDATION_ERROR", item.name);
    assert.ok(
      body.error.details.some((d) => d.field === item.expectedField),
      `${item.name}: esperava campo ${item.expectedField} em ${JSON.stringify(body.error.details)}`,
    );
  }

  // Validação de /v1/profiles -> 422 para permissão não booleana
  const badProfiles = await handler(
    new Request("https://api.example.test/v1/profiles", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expectedRevision: 1,
        profiles: [{ user: "u-1", permissions: { pedidos: "sim" } }],
      }),
    }),
  );
  assert.equal(badProfiles.status, 422);
  assert.equal(rpcCalls, 0);

  // Payload válido com caracteres nulos é sanitizado antes de chegar ao banco
  const cleanRes = await handler(
    new Request("https://api.example.test/v1/workspace", {
      method: "PATCH",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-clean-41",
      },
      body: JSON.stringify({
        expectedRevision: 1,
        changes: {
          customers: [
            {
              document: "12345678901",
              name: "Construtora\u0000 Alfa\u0007",
              address: "Linha 1\nLinha 2",
            },
          ],
        },
      }),
    }),
  );
  assert.equal(cleanRes.status, 200);
  assert.equal(rpcCalls, 1);
  assert.equal(lastSavedPayload.p_changes.customers[0].name, "Construtora Alfa");
  assert.equal(lastSavedPayload.p_changes.customers[0].address, "Linha 1\nLinha 2");
  assert.equal(lastSavedPayload.p_idempotency_key, "idem-clean-41");
});

test("Etapa 4.1: clientes HTTP enviam Idempotency-Key e preservam rascunho em 409", async (t) => {
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const window = createWindowTarget();
  const toasts = [];
  let workspaceAttempts = 0;
  let saveAttempts = 0;

  const app = await loadApplication({
    window,
    localStorage,
    sessionStorage,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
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
    fetch: async (url, options = {}) => {
      if (url.endsWith("/auth/login")) return Response.json({ id: "u-api-1", tag: "tab-1" });
      if (url.endsWith("/api/v1/modulo")) {
        workspaceAttempts++;
        assert.equal(options.headers.Authorization, undefined);
        assert.equal(options.headers["X-Session-Tag"], "tab-1");
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              data: {
                revision: 5,
                schema: "cimento_core",
                profile: {
                  user: "u-api-1",
                  authId: "u-api-1",
                  name: "Admin",
                  administrator: true,
                  permissions: {},
                },
                state: { ...structuredClone(app.state), usersConfig: [] },
              },
              meta: { apiVersion: "v1", requestId: "r-load" },
            }),
        };
      }
      if (url.endsWith("/api/v1/workspace/mutations")) {
        saveAttempts += 1;
        assert.ok(options.headers["Idempotency-Key"]);
        return {
          ok: false,
          status: 409,
          text: async () =>
            JSON.stringify({
              ok: false,
              error: {
                code: "REVISION_CONFLICT",
                status: 409,
                sqlState: "40001",
                message: "Os dados foram alterados em outra sessão.",
              },
              meta: { apiVersion: "v1", requestId: "r-conflict" },
            }),
        };
      }
      if (url.includes("/api/v1/relatorios/pedidos")) {
        assert.ok(url.includes("produto=Cimento"));
        assert.ok(url.includes("limite=10"));
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              data: { items: [{ codigo: "PV-01", report_value: 385 }] },
              meta: { apiVersion: "v1", requestId: "r-rep" },
            }),
        };
      }
      throw new Error("URL inesperada no teste de transporte: " + url);
    },
  });

  const domMod = await app.load("shared/dom.js");
  assert.ok(domMod);
  const client = await app.load("shared/http.js");
  const apiClient = await app.load("shared/api-client.js");
  const sync = await app.load("shared/sync.js");

  // Substitui #toast simples no document simulado para capturar mensagens
  const toastEl = { textContent: "", classList: { add() {}, remove() {} } };
  const bannerMap = new Map();
  app.context.document.querySelector = (sel) => {
    if (sel === "#toast") return toastEl;
    return bannerMap.get(sel) || null;
  };
  app.context.document.body.append = (el) => {
    if (el.id) bannerMap.set(`#${el.id}`, el);
    toasts.push(el);
  };

  sync.configureSync({ render: () => {} });
  const user = await client.signIn("admin@example.test", syntheticStrongPass);
  await sync.initializeSync(user);
  assert.equal(workspaceAttempts, 1);
  assert.equal(sync.cloudReady, true);

  // Consulta parametrizada via api-client desempacota envelope padronizado
  const report = await apiClient.queryOrdersReport({ produto: "Cimento", limite: 10 });
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].codigo, "PV-01");

  // Conflito HTTP 409 preserva rascunho local e exibe alerta de sessão concorrente
  app.state.drivers.push("Motorista Conflito");
  sync.saveState();
  const saved = await sync.saveStateToCloudNow();
  assert.equal(saved, false);
  assert.equal(saveAttempts, 1);
  assert.match(toastEl.textContent, /Outra sessão alterou os dados/);
  sync.stopSync();
});

test("Express separa indisponibilidade do Auth de expiração e omite a autorização CORS para origens externas por padrão", async (t) => {
  const calls = [];
  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
      SUPABASE_SERVICE_ROLE_KEY: syntheticSecret,
    },
    async (url, options) => {
      calls.push(url);
      assert.equal(options.headers.apikey, syntheticPublic);
      return Response.json({ message: "offline" }, { status: 503 });
    },
  );
  const res = await handler(
    new Request("https://api.example.test/v1/modulo", {
      headers: { Authorization: "Bearer test-user", Origin: "https://other.example.test" },
    }),
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "AUTH_UNAVAILABLE");
  assert.equal(res.headers.has("access-control-allow-origin"), false);
  assert.equal(res.headers.has("x-powered-by"), false);
  assert.deepEqual(calls, ["https://db.example.test/auth/v1/user"]);
});

test("Express rejeita chave de serviço como única credencial e não chama o banco", async (t) => {
  let calls = 0;
  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: syntheticSecret,
    },
    () => {
      calls++;
    },
  );
  const res = await handler(
    new Request("https://api.example.test/v1/modulo", {
      headers: { Authorization: "Bearer test-user" },
    }),
  );
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, "SERVER_MISCONFIGURED");
  assert.equal(calls, 0);
});

test("produção exige configuração explícita e não herda o projeto de testes", () => {
  const { readConfig } = require("../backend/config.js");
  assert.throws(() => readConfig({ NODE_ENV: "production" }), /SUPABASE_URL/);
  const env = {
    NODE_ENV: "production",
    SUPABASE_URL: "https://db.example.test",
    SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
    PORT: "8080",
    SUPABASE_SERVICE_ROLE_KEY: syntheticSecret,
  };
  const { host, port, config } = readConfig(env);
  assert.deepEqual([host, port], ["0.0.0.0", 8080]);
  assert.deepEqual(Object.keys(config).sort(), ["NODE_ENV", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_URL"]);
  assert.throws(() => readConfig({ ...env, PORT: "65536" }), /PORT/);
});

test("as quatro rotas de escrita aceitam somente registros do próprio domínio e exigem idempotência", async (t) => {
  const handler = await startApi(
    t,
    { SUPABASE_URL: "https://db.example.test", SUPABASE_PUBLISHABLE_KEY: syntheticPublic },
    async (url) => {
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: "tester" });
      throw new Error("O corpo inválido não pode atingir o banco");
    },
  );
  for (const module of ["clientes", "pedidos", "financeiro", "estoque"]) {
    for (const body of [{ records: [] }, { records: [], changes: { customers: [] } }]) {
      const response = await handler(
        new Request("https://example.test/v1/" + module + "/salvar", {
          method: "POST",
          headers: {
            Authorization: "Bearer tester",
            "Content-Type": "application/json",
            ...(body.changes ? { "Idempotency-Key": "req-write-1" } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
      assert.equal(response.status, 400, module);
      assert.equal((await response.json()).error.code, "INVALID_OPERATION");
    }
  }
});

test("financeiro aceita somente os campos da operação e envia a identidade autenticada", async (t) => {
  const calls = [];
  const handler = await startApi(
    t,
    { SUPABASE_URL: "https://db.example.test", SUPABASE_PUBLISHABLE_KEY: syntheticPublic },
    async (url, options) => {
      assert.equal(options.headers.Authorization, "Bearer tok");
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: "u" });
      assert.ok(url.endsWith("/rpc/cimento_movimentar_recebivel"));
      calls.push(JSON.parse(options.body));
      return Response.json({ revision: 2 });
    },
  );
  const request = (action, data, key = "req-1") =>
    handler(
      new Request("https://api.example.test/v1/financeiro/" + action, {
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(data),
      }),
    );
  const base = { expectedRevision: 1, id: "T1" };
  const payment = { ...base, amount: 35.25, accountId: "C", paymentDate: "2026-12-01" };
  for (const patch of [
    { amount: 0 },
    { amount: 0.001 },
    { amount: "45" },
    { paymentDate: "2026-02-30" },
    { accountId: "" },
  ])
    assert.equal((await request("receber", { ...payment, ...patch })).status, 422);
  assert.equal((await request("estornar", payment)).status, 400);
  assert.equal((await request("receber", { ...payment, receivedBy: "outro" })).status, 400);
  assert.equal((await request("receber", payment, "")).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await request("receber", payment)).status, 200);
  assert.equal((await request("estornar", base, "req-2")).status, 200);
  assert.deepEqual(calls, [
    {
      p_expected_revision: 1,
      p_idempotency_key: "req-1",
      p_acao: "receber",
      p_id: "T1",
      p_valor: 35.25,
      p_conta: "C",
      p_data: "2026-12-01",
    },
    { p_expected_revision: 1, p_idempotency_key: "req-2", p_acao: "estornar", p_id: "T1" },
  ]);
});

test("consulta de cadastro não carrega pedidos e financeiro e rejeita filtros inválidos antes da RPC", async () => {
  const { viewQuery } = require("../backend/api/queries.js");
  const calls = [];
  const rpc = async (name, params) => {
    calls.push(params);
    return {
      profile: { permissions: { clientes: true } },
      state: { customers: [] },
      more: [],
      revision: 7,
    };
  };
  await viewQuery("clientes")({ body: { search: "12345678901" }, rpc });
  assert.equal(calls[0].p_busca, "12345678901");
  assert.equal(calls[0].p_tamanho, 50);
  assert.ok(!calls[0].p_chaves.some((key) => ["orders", "receivables"].includes(key)));
  for (const [view, filters] of [
    ["financeiro", { valor: -1 }],
    ["financeiro", { vencimento: "2026-02-30" }],
    ["pedidos", { inicio: "2026-01-02", fim: "2026-01-01" }],
  ]) {
    await assert.rejects(
      viewQuery(view)({ body: { filters }, rpc }),
      (err) => err.problem.status === 400,
    );
  }
  assert.equal(calls.length, 1);
});

test("API recusa campos ambíguos e objetos profundos antes de gravar dados e perfis", async () => {
  const { save, profiles, modulePage, saveRecords } = require("../backend/api/operations.js");
  const rpc = () => assert.fail("Não deve gravar");
  const invalid = (e) => e.problem?.status === 400;
  for (const field of [
    { "na\u0000me": "Teste" },
    { constructor: "Teste" },
    Array.from({ length: 40 }).reduce((value) => [value], 0),
  ]) {
    assert.throws(
      () => save({ body: { expectedRevision: 1, changes: { customers: [field] } }, rpc }),
      invalid,
    );
    await assert.rejects(profiles({ body: { expectedRevision: 1, profiles: [field] }, rpc }), invalid);
  }
  await assert.rejects(modulePage({ params: new URLSearchParams("day=2026-02-30"), rpc }), invalid);
  assert.throws(
    () =>
      saveRecords("orders")({
        body: { expectedRevision: 1, records: [{ id: "PV-1" }], extra: true },
        idempotencyKey: "abc",
        rpc,
      }),
    invalid,
  );
});

test("painel aceita apenas uma carga por comando e encaminha a posição zero", async (t) => {
  const calls = [];
  const handler = await startApi(
    t,
    { SUPABASE_URL: "https://db.example.test", SUPABASE_PUBLISHABLE_KEY: syntheticPublic },
    async (url, options) => {
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: "u" });
      assert.ok(url.endsWith("/rpc/cimento_mover_carga"));
      calls.push(JSON.parse(options.body));
      return Response.json({ revision: 5 });
    },
  );
  const request = (moves, key = "move-1") =>
    handler(
      new Request("https://api.example.test/v1/dashboard/mover", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ expectedRevision: 4, moves }),
      }),
    );
  const row = { kind: "entry", id: "N1", slot: 0, day: "2027-01-05" };
  for (const moves of [
    [],
    [row, row],
    [row, { ...row, id: "N2", slot: 2 }],
    [{ ...row, slot: 24 }],
    [{ ...row, slot: "0" }],
    [{ ...row, day: "2027-02-29" }],
    [{ ...row, quantity: 1 }],
    [null],
  ]) {
    assert.equal((await request(moves)).status, 400);
  }
  assert.equal((await request([row], "")).status, 400);
  assert.equal((await request([row])).status, 200);
  assert.deepEqual(calls, [
    { p_expected_revision: 4, p_movimentos: [row], p_idempotency_key: "move-1" },
  ]);
});

test("logística consulta só uma página por RPC e mantém o período e status", async () => {
  const { viewQuery } = require("../backend/api/queries.js");
  const run = viewQuery("logistica");
  const calls = [];
  const rpc = async (name, params) => {
    calls.push({ name, params });
    return {
      profile: { permissions: { logistica: true } },
      revision: 1,
      state: { orders: [] },
      logisticsPage: { offset: 50, total: 51 },
    };
  };
  const filters = { inicio: "2027-01-01", fim: "2027-01-02", status: "Entregue" };
  for (const body of [
    { filters: { ...filters, inicio: "2027-01-03" } },
    { offset: 9 },
    { filters: { ...filters, status: "x" } },
    { mode: "complete" },
  ])
    await assert.rejects(run({ body, rpc }), (e) => e.problem.status === 400);
  await run({ body: { filters, offset: 50 }, rpc });
  assert.deepEqual(calls, [
    {
      name: "cimento_listar_entregas",
      params: { p_inicio: filters.inicio, p_fim: filters.fim, p_status: filters.status, p_offset: 50 },
    },
  ]);
});

test("consulta em lotes recusa revisões diferentes", async () => {
  const { viewQuery } = require("../backend/api/queries.js");
  let revision = 0;
  await assert.rejects(
    viewQuery("fretes")({
      body: {},
      rpc: async () => ({
        profile: { administrator: true },
        revision: ++revision,
        state: { orders: Array(500).fill({}) },
        more: revision === 1 ? ["orders"] : [],
      }),
    }),
    (e) => e.problem.status === 409,
  );
});

test("entrega aceita apenas o comando logístico e traduz erros sem expor dados da RPC", async (t) => {
  const calls = [];
  const handler = await startApi(
    t,
    { SUPABASE_URL: "https://db.example.test", SUPABASE_PUBLISHABLE_KEY: syntheticPublic },
    async (url, options) => {
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: "u" });
      assert.ok(url.endsWith("/rpc/cimento_atualizar_entrega"));
      calls.push(JSON.parse(options.body));
      return Response.json({ code: "CE004", message: "dados privados" }, { status: 400 });
    },
  );
  const row = { id: "P1", expectedRevision: 2, field: "deliveryStatus", value: "Entregue" };
  const request = (patch, key = "entrega-1") =>
    handler(
      new Request("https://api.example.test/v1/logistica/atualizar", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ ...row, ...patch }),
      }),
    );
  for (const patch of [
    { value: "outro" },
    { field: "quantity" },
    { stockPosted: true },
    { field: "deliveryForecast", value: "2027-02-29" },
    { field: "driver", value: 2 },
    { id: "" },
  ]) {
    assert.equal((await request(patch)).status, 400);
  }
  assert.equal((await request({}, "")).status, 400);
  const response = await request({});
  assert.equal(response.status, 422);
  assert.match((await response.json()).error.message, /^Estoque insuficiente na unidade de entrega.$/);
  assert.deepEqual(calls, [
    {
      p_expected_revision: 2,
      p_idempotency_key: "entrega-1",
      p_id: "P1",
      p_campo: "deliveryStatus",
      p_valor: "Entregue",
    },
  ]);
});

test("logística informa a incompatibilidade do banco sem revelar a função ou os dados", async (t) => {
  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
    },
    async (url) => {
      if (url.endsWith("/auth/v1/user")) return Response.json({ id: "operador" });
      assert.ok(url.endsWith("/rpc/cimento_listar_entregas"));
      return Response.json(
        { code: "PGRST202", message: "interno: cimento_listar_entregas" },
        { status: 404 },
      );
    },
  );
  const result = await handler(
    new Request("https://api.example.test/v1/logistica/consulta", {
      method: "POST",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(result.status, 503);
  const payload = await result.json();
  assert.equal(payload.error.code, "DATABASE_OUTDATED");
  assert.doesNotMatch(JSON.stringify(payload), /cimento_listar_entregas/);
});

test("consulta de logística usa a data do servidor e limita as ações ao estado da entrega", async () => {
  const { deliveryPage } = require("../backend/api/logistics.js");
  const page = await deliveryPage({
    body: {},
    rpc: async (_, args) => {
      assert.equal(args.p_inicio, null);
      assert.equal(args.p_fim, null);
      return {
        profile: { administrator: true },
        revision: 4,
        logisticsPage: { offset: 0, total: 3 },
        state: {
          orders: [
            { id: "a", directLoad: true },
            { id: "b", deliveryStatus: "Entregue" },
            { id: "c", deliveryStatus: "Pedido" },
          ],
        },
      };
    },
  });
  assert.deepEqual(page.logisticsPage.actions, { a: null, b: "Pedido", c: "Entregue" });
  assert.equal(page.logisticsPage.pageNumber, 1);
});

test("homologação passa pelo login e encerra a sessão mesmo com migração ausente", async () => {
  const { checkLogistics } = require("../scripts/verificar-homologacao.cjs");
  for (const outdated of [false, true]) {
    const calls = [];
    const run = checkLogistics({ email: "qa@example.test", password: "fictitious" }, async (url) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === "/auth/v1/token")
        return Response.json({
          access_token: "access",
          refresh_token: "refresh",
          user: { id: "qa" },
          expires_in: 3600,
        });
      if (path === "/auth/v1/user") return Response.json({ id: "qa" });
      if (path === "/auth/v1/logout") return Response.json({});
      if (outdated && path.endsWith("/cimento_listar_entregas"))
        return Response.json({ code: "PGRST202" }, { status: 404 });
      return Response.json({
        revision: 1,
        profile: { administrator: false, permissions: { logistica: true } },
        state: { orders: [] },
        logisticsPage: { offset: 0, total: 0 },
      });
    });
    if (outdated) await assert.rejects(run, /consulta .*503/);
    else await run;
    assert.ok(calls.includes("/rest/v1/rpc/cimento_listar_entregas"));
    assert.equal(calls.at(-1), "/auth/v1/logout");
  }
});

test("proxy CNPJ mapeia falha ao ler corpo JSON para 502 CNPJ_UPSTREAM_ERROR", async () => {
  const { lookupCnpj } = require("../backend/api/operations.js");
  await assert.rejects(
    lookupCnpj(async () => new Response("{json-invalido", { status: 200 }))({
      routeParams: { cnpj: "11222333000181" },
    }),
    (e) => e.problem?.status === 502 && e.problem?.code === "CNPJ_UPSTREAM_ERROR",
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    lookupCnpj(async () => ({
      ok: true,
      status: 200,
      async json() {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      },
    }))({
      routeParams: { cnpj: "11222333000181" },
      signal: controller.signal,
    }),
    (e) => e.name === "AbortError",
  );
});
