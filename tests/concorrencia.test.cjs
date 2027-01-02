const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function harness(file, dependencies = {}, globals = {}) {
  const storage = new Map();
  const events = [];
  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    structuredClone,
    console,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    window: { addEventListener() {}, dispatchEvent() {} },
    document: {
      hidden: false,
      createElement: () => ({ setAttribute() {}, style: {} }),
      body: { append() {} },
    },
    CustomEvent: class {
      constructor(type, data) {
        this.type = type;
        this.detail = data?.detail;
      }
    },
    setTimeout: (fn) => {
      timers.set(++timerId, fn);
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn) => {
      timers.set(++timerId, fn);
      return timerId;
    },
    clearInterval: (id) => timers.delete(id),
    ...globals,
  });
  if (file === "shared/sync.js") context.sessionStorage = context.localStorage;
  const module = new vm.SourceTextModule(
    await readFile(path.join(__dirname, "../frontend", file), "utf8"),
    { context },
  );
  await module.link(async (specifier) => {
    const values = dependencies[specifier];
    assert.ok(values, `Dependência não simulada: ${specifier}`);
    return new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      },
      { context },
    );
  });
  await module.evaluate();
  return { api: module.namespace, storage, events, timers, context };
}

async function syncHarness() {
  let uuidSequence = 0;
  const initial = {
    orders: [],
    stock: [],
    usersConfig: [],
    receivables: [{ id: "T", paidValue: 0 }],
    financialAccounts: [{ id: "C", balance: 0 }],
  };
  const state = structuredClone(initial);
  const users = [];
  const calls = [];
  const feedback = [];
  const profile = {
    user: "admin",
    authId: "A",
    name: "Admin",
    administrator: true,
  };
  const remote = (revision = 1) => ({
    revision,
    state: { ...structuredClone(initial), usersConfig: [profile] },
    profile,
  });
  let handler = async () => remote();
  const changes = await harness("shared/change-set.js");
  const draftModule = await harness("shared/drafts.js");
  const h = await harness(
    "shared/sync.js",
    {
      "./dom.js": {
        qs: () => ({ remove() {} }),
        showToast: (text) => feedback.push(text),
      },
      "./store.js": {
        state,
        emptyStateTemplate: initial,
        initializeLocalState() {},
      },
      "./users.js": {
        users,
        applyUsersConfig: (profiles) => users.push(...profiles),
      },
      "./navigation.js": { renderAll() {} },
      "./api-client.js": {
        postDelivery: (body, key) => handler("entrega", { body, key }),
        postBoardMoves: (body, key) => handler("mover", { body, key }),
        postSettlement: (action, body, key) => handler(action, { body, key }),
        loadWorkspace: ({ knownRevision } = {}) => {
          const params =
            knownRevision !== null && knownRevision !== undefined
              ? { p_known_revision: knownRevision }
              : undefined;
          calls.push({ name: "cimento_load", endpoint: "/v1/workspace", params });
          return handler("cimento_load", params);
        },
        saveWorkspaceMutations: ({ expectedRevision, changes, idempotencyKey }) => {
          const params = {
            p_expected_revision: expectedRevision,
            p_changes: changes,
            idempotencyKey,
          };
          calls.push({
            name: "cimento_save",
            endpoint: "/v1/workspace/mutations",
            params,
          });
          return handler("cimento_save", params);
        },
        updateAccessProfiles: ({ expectedRevision, profiles }) => {
          const params = {
            p_profiles: profiles,
            p_expected_revision: expectedRevision,
          };
          calls.push({
            name: "cimento_save_profiles",
            endpoint: "/v1/profiles",
            params,
          });
          return handler("cimento_save_profiles", params);
        },
      },
      "./format.js": { normalizeSearch: (s) => s.toLowerCase() },
      "./change-set.js": {
        buildWritePayload: changes.api.buildWritePayload,
        captureChanges: changes.api.captureChanges,
      },
      "./drafts.js": { createDraftStore: draftModule.api.createDraftStore },
    },
    {
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      crypto: { randomUUID: () => (uuidSequence++ === 0 ? "test-page" : "key-" + uuidSequence) },
    },
  );
  h.api.configureSync({ render() {} });
  await h.api.initializeSync({ id: "A" });
  return {
    ...h,
    state,
    users,
    calls,
    feedback,
    remote,
    setHandler: (value) => {
      handler = value;
    },
  };
}

test("salvamento aguarda edições feitas durante a requisição e mantém payload imutável", async () => {
  const h = await syncHarness();
  const first = deferred(),
    second = deferred();
  let count = 0;
  h.setHandler(() => (++count === 1 ? first.promise : second.promise));
  h.state.orders.push({ id: "1", value: 10 });
  h.api.saveState();
  const saved = h.api.saveStateToCloudNow();
  h.state.orders[0].value = 20;
  h.api.saveState();
  assert.equal(h.calls.at(-1).params.p_changes.orders[0].value, 10);
  let completed = false;
  saved.then(() => {
    completed = true;
  });
  first.resolve(2);
  await new Promise(setImmediate);
  assert.equal(completed, false);
  assert.equal(h.calls.at(-1).params.p_expected_revision, 2);
  second.resolve(3);
  assert.equal(await saved, true);
  assert.equal(h.storage.has("cimentoSupabaseDraft:A:writer:test-page"), false);
});

for (const outcome of ["resolve", "reject"]) {
  test(`resposta antiga (${outcome}) não altera nem desbloqueia gravação da nova sessão`, async () => {
    const h = await syncHarness();
    const old = deferred(),
      current = deferred();
    h.setHandler((name) => (name === "cimento_load" ? Promise.resolve(h.remote(7)) : old.promise));
    h.state.orders.push({ id: "old" });
    h.api.saveState();
    const first = h.api.saveStateToCloudNow();
    await h.api.initializeSync({ id: "B" });
    h.setHandler(() => current.promise);
    h.state.orders.push({ id: "new" });
    h.api.saveState();
    const second = h.api.saveStateToCloudNow();
    old[outcome](outcome === "resolve" ? 2 : new Error("antigo"));
    assert.equal(await first, false);
    assert.equal(h.feedback.length, 0);
    const waiting = h.api.saveStateToCloudNow();
    assert.equal(h.calls.filter((c) => c.name === "cimento_save").length, 2);
    current.resolve(8);
    assert.equal(await second, true);
    assert.equal(await waiting, true);
    assert.equal(h.state.orders[0].id, "new");
  });
}

test("conflito mantém o rascunho e não informa sucesso", async () => {
  const h = await syncHarness();
  h.setHandler(async () => {
    throw Object.assign(new Error("conflito"), { code: "40001" });
  });
  h.state.orders.push({ id: "local" });
  h.api.saveState();
  assert.equal(await h.api.saveStateToCloudNow(), false);
  const draft = JSON.parse(h.storage.get("cimentoSupabaseDraft:A:writer:test-page"));
  assert.equal(draft.changes.orders[0].id, "local");
  assert.match(h.feedback[0], /Outra sessão/);
});

test("confirmação em uma aba não apaga rascunho da outra aba do mesmo usuário", async () => {
  const h = await harness("shared/drafts.js");
  const tab = () => {
    const data = new Map();
    return {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
      removeItem: (k) => data.delete(k),
    };
  };
  const firstTab = tab(),
    secondTab = tab();
  const first = h.api.createDraftStore(h.context.localStorage, firstTab, "one");
  const second = h.api.createDraftStore(h.context.localStorage, secondTab, "two");
  first.write("A", { revision: 1, changes: { orders: ["first"] } });
  second.write("A", { revision: 1, changes: { orders: ["second"] } });
  first.clear("A");
  assert.equal(second.read("A").changes.orders[0], "second");
  const reloaded = h.api.createDraftStore(h.context.localStorage, secondTab, "three");
  assert.equal(reloaded.read("A").changes.orders[0], "second");
});

test("falha de armazenamento após confirmação não transforma sucesso em erro", async () => {
  const h = await syncHarness();
  h.context.localStorage.removeItem = () => {
    throw new Error("indisponível");
  };
  h.setHandler(async () => 2);
  h.state.orders.push({ id: "1" });
  h.api.saveState();
  assert.equal(await h.api.saveStateToCloudNow(), true);
  assert.equal(h.feedback.length, 0);
});

test("rascunho legado confirmado ou arquivado não reaparece na mesma aba", async () => {
  const h = await harness("shared/drafts.js");
  const pointers = new Map();
  const tab = {
    getItem: (k) => pointers.get(k),
    setItem: (k, v) => pointers.set(k, v),
  };
  const store = h.api.createDraftStore(h.context.localStorage, tab, "one");
  const legacy = { revision: 1, changes: { orders: ["legacy"] } };
  h.context.localStorage.setItem("cimentoSupabaseDraft:A", JSON.stringify(legacy));
  store.write("A", store.read("A"));
  store.clear("A");
  assert.equal(store.read("A"), null);
  store.write("A", legacy);
  const reloaded = h.api.createDraftStore(h.context.localStorage, tab, "two");
  reloaded.archive("A", reloaded.read("A"));
  assert.equal(reloaded.read("A"), null);
  assert.ok([...h.storage.keys()].some((key) => key.includes(":review:")));
});

test("polling iniciado antes da gravação de acessos é descartado durante a gravação", async () => {
  const h = await syncHarness();
  const poll = deferred(),
    profileSave = deferred();
  h.setHandler((name) => (name === "cimento_save_profiles" ? profileSave.promise : poll.promise));
  const refreshing = [...h.timers.values()][0]();
  const saving = h.api.saveProfiles([{ user: "admin", name: "Nome novo" }]);
  await new Promise(setImmediate);
  const stale = structuredClone(h.remote(2));
  stale.state.usersConfig[0].name = "Perfil do polling";
  poll.resolve(stale);
  await refreshing;
  assert.equal(h.users[0].name, "Admin");
  h.setHandler(async () => h.remote(2));
  profileSave.resolve(2);
  assert.equal(await saving, true);
});

test("atualização de acessos preserva edições operacionais e sua revisão", async () => {
  const h = await syncHarness();
  const savedProfiles = deferred(),
    loadedProfiles = deferred();
  h.setHandler((name) =>
    name === "cimento_save_profiles" ? savedProfiles.promise : loadedProfiles.promise,
  );
  const profiles = [{ user: "admin", name: "Novo nome" }];
  const operation = h.api.saveProfiles(profiles);
  await new Promise(setImmediate);
  profiles[0].name = "Mudou depois";
  assert.equal(h.calls.at(-1).params.p_profiles[0].name, "Novo nome");
  assert.equal(h.calls.at(-1).params.p_expected_revision, 1);
  h.state.orders.push({ id: "durante-perfil" });
  h.api.saveState();
  assert.equal(await h.api.saveStateToCloudNow(), false);
  savedProfiles.resolve(2);
  await new Promise(setImmediate);
  loadedProfiles.resolve(h.remote(3));
  assert.equal(await operation, true);
  assert.equal(h.state.orders[0].id, "durante-perfil");
  h.setHandler(async (name, params) => {
    assert.equal(
      params.p_expected_revision,
      2,
      "leitura de perfis não pode avançar revisão operacional",
    );
    return 4;
  });
  assert.equal(await h.api.saveStateToCloudNow(), true);
});

test("consulta periódica iniciada antes de edição não substitui o estado local", async () => {
  const h = await syncHarness();
  const response = deferred();
  h.setHandler(() => response.promise);
  const refresh = [...h.timers.values()][0]();
  h.state.orders.push({ id: "local" });
  h.api.saveState();
  response.resolve(h.remote(2));
  await refresh;
  assert.equal(h.state.orders[0].id, "local");
});

for (const status of [200, 401]) {
  test("resposta pendente " + status + " não substitui nem encerra login novo", async () => {
    const pending = deferred();
    let ended = 0;
    const response = (value, status = 200) => ({
      ok: status < 400,
      status,
      text: async () => JSON.stringify(value),
    });
    const h = await harness(
      "shared/http.js",
      {},
      {
        window: {},
        fetch: async (url, options) => {
          if (url.endsWith("/login")) {
            const { email } = JSON.parse(options.body);
            return response({ id: email, tag: email });
          }
          if (options.headers["X-Session-Tag"] === "old") return pending.promise;
          return response({ id: options.headers["X-Session-Tag"] });
        },
      },
    );
    h.api.onSessionEnded(() => ended++);
    await h.api.signIn("old", "password");
    const rejected = assert.rejects(h.api.apiRequest("/v1/health"), /sessão foi alterada/);
    await h.api.signIn("new", "password");
    pending.resolve(response({}, status));
    await rejected;
    assert.equal((await h.api.apiRequest("/v1/health")).id, "new");
    assert.equal(ended, 0);
  });
}

test("patches reconstroem inclusão, exclusão e reordenação das coleções", async () => {
  const h = await harness("shared/change-set.js");
  const before = Array.from({ length: 30 }, (_, id) => ({
    id,
    name: "Produto " + id,
  }));
  for (const after of [before.slice(1), [...before, { id: 31 }], [...before].reverse(), []]) {
    const { stock } = h.api.buildWritePayload({ stock: after }, { stock: JSON.stringify(before) });
    let reconstructed;
    if (Array.isArray(stock)) reconstructed = stock;
    else {
      reconstructed = structuredClone(before).slice(0, stock.length);
      for (const item of stock.items) reconstructed[item.ordinal] = item.payload;
    }
    assert.deepEqual(JSON.parse(JSON.stringify(reconstructed)), after);
  }
});

test("perda da resposta preserva a chave de idempotência até nova alteração", async () => {
  const h = await syncHarness();
  const keys = [];
  h.setHandler(async (name, params) => {
    keys.push(params.idempotencyKey);
    if (keys.length === 1) throw new Error("offline");
    return 2;
  });
  h.state.orders.push({ id: "retry" });
  h.api.saveState();
  assert.equal(await h.api.saveStateToCloudNow(), false);
  assert.equal(await h.api.saveStateToCloudNow(), true);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);
});

test("baixa aguarda resposta, não grava duas vezes nem sobrescreve edição paralela", async () => {
  const h = await syncHarness();
  const receipt = deferred();
  const calls = [];
  h.setHandler((name, params) => {
    calls.push({ name, params });
    return name === "receber" ? receipt.promise : Promise.resolve(3);
  });
  const data = { id: "T", accountId: "C", amount: 10, paymentDate: "2026-12-20" };
  const first = h.api.movimentarRecebivel("receber", data);
  await assert.rejects(h.api.movimentarRecebivel("receber", data), /Aguarde/);
  h.state.stock.push({ id: "P" });
  h.api.saveState();
  const flush = h.api.saveStateToCloudNow();
  receipt.resolve({
    revision: 2,
    receivable: { id: "T", paidValue: 10 },
    account: { id: "C", balance: 10 },
  });
  await first;
  assert.equal(await flush, true);
  assert.equal(h.state.financialAccounts[0].balance, 10);
  assert.equal(h.state.receivables[0].paidValue, 10);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.p_expected_revision, 2);
  assert.deepEqual(Object.keys(calls[1].params.p_changes), ["stock"]);
});

test("estorno ignora resposta da sessão anterior", async () => {
  const h = await syncHarness();
  const response = deferred();
  h.setHandler(() => response.promise);
  const request = h.api.movimentarRecebivel("estornar", { id: "T" });
  h.api.stopSync();
  response.resolve({ revision: 2, receivable: { id: "T", paidValue: 200 } });
  await assert.rejects(request, /sessão/);
  assert.equal(h.state.receivables[0].paidValue, 0);
});

test("consulta atrasada não substitui a baixa e o reenvio conserva a chave", async () => {
  const h = await syncHarness();
  const read = deferred();
  h.api.configureSync({ render() {}, reader: { clear() {}, read: () => read.promise } });
  const stale = h.api.loadView("financeiro");
  const keys = [];
  h.setHandler(async (_, params) => {
    keys.push(params.key);
    if (keys.length === 1) throw new Error("Sem resposta");
    return { revision: 2, receivable: { id: "T", paidValue: 9 }, account: { id: "C", balance: 9 } };
  });
  const data = { id: "T", accountId: "C", amount: 9, paymentDate: "2026-12-20" };
  await assert.rejects(h.api.movimentarRecebivel("receber", data), /Sem resposta/);
  await h.api.movimentarRecebivel("receber", data);
  read.resolve(h.remote(1));
  assert.equal(await stale, false);
  assert.equal(h.state.receivables[0].paidValue, 9);
  assert.equal(keys[0], keys[1]);
});

test("movimento de carga bloqueia segundo envio, preserva a chave e exige confirmação", async () => {
  const h = await syncHarness();
  const requests = [];
  const first = deferred();
  h.setHandler((action, params) => {
    assert.equal(action, "mover");
    requests.push(params);
    return requests.length === 1 ? first.promise : { revision: 2 };
  });
  const moves = [{ kind: "order", id: "P", day: "2027-01-01", slot: 0 }];
  const command = h.api.movimentarPainel(moves);
  await assert.rejects(h.api.movimentarPainel(moves), /Aguarde/);
  const navigation = h.api.saveStateToCloudNow();
  first.resolve({ revision: 1 });
  await assert.rejects(command, /revisão/);
  assert.equal(await navigation, false);
  await h.api.movimentarPainel(moves);
  assert.deepEqual(requests[1], requests[0]);
});
test("resposta sem revisão não limpa o rascunho e mantém a chave do reenvio", async () => {
  const h = await syncHarness();
  h.state.stock.push({ id: "A" });
  h.api.saveState();
  h.setHandler(async () => ({}));
  assert.equal(await h.api.saveStateToCloudNow(), false);
  const request = h.calls.at(-1).params;
  h.setHandler(async () => ({ revision: 2 }));
  assert.equal(await h.api.saveStateToCloudNow(), true);
  assert.deepEqual(request, h.calls.at(-1).params);
});

test("troca de consulta cancela a anterior e limpar a sessão cancela a leitura ativa", async () => {
  const signals = [];
  const h = await harness(
    "shared/module-data.js",
    {
      "./http.js": {
        apiRequest: (_, options) =>
          new Promise((resolve, reject) => {
            signals.push(options.signal);
            options.signal.addEventListener("abort", () => reject(options.signal.reason));
          }),
      },
    },
    { AbortController },
  );
  const reader = h.api.createModuleReader();
  const old = reader.read("clientes");
  const latest = reader.read("financeiro");
  await assert.rejects(old, { name: "AbortError" });
  assert.equal(signals[1].aborted, false);
  reader.clear();
  await assert.rejects(latest, { name: "AbortError" });
});

test("entrega sem resposta usa a mesma chave até a confirmação e invalida uma leitura antiga", async () => {
  const h = await syncHarness();
  const calls = [];
  const page = deferred();
  h.api.configureSync({ render() {}, reader: { read: () => page.promise, clear() {} } });
  h.setHandler(async (action, params) => {
    assert.equal(action, "entrega");
    calls.push(params);
    if (calls.length === 1) throw new Error("Rede indisponível");
    return { revision: 2, idempotentReplay: true };
  });
  const old = h.api.loadView("logistica");
  await assert.rejects(h.api.atualizarEntrega("PV-1", "deliveryStatus", "Entregue"), /Rede/);
  await h.api.atualizarEntrega("PV-1", "deliveryStatus", "Entregue");
  assert.deepEqual(calls[1], calls[0]);
  page.resolve(h.remote(1));
  assert.equal(await old, false);
});
