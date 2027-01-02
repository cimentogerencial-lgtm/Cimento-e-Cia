const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile } = require("node:fs/promises");
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { loadApplication } = require("./helpers/modules.cjs");

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("A interface não concluiu a operação esperada.");
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function bootInterface(
  t,
  {
    seedRemote,
    onSave,
    onDelivery,
    onExternalFetch,
    onOrderCustomersSearch,
    limited = false,
    initialPath = "/",
  } = {},
) {
  const errors = [];
  const root = path.resolve(__dirname, "../frontend");
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const dom = new JSDOM(await readFile(path.join(root, "index.html"), "utf8"), {
    url: "http://localhost" + initialPath,
    virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;

  window.HTMLElement.prototype.scrollIntoView = () => {};
  const timers = new Set(),
    intervals = new Set();
  t.after(() => {
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  });
  const profile = {
    user: "teste",
    authId: "00000000-0000-0000-0000-000000000001",
    name: "Operador teste",
    administrator: !limited,
    role: limited ? "Usuario" : "Administrador",
    permissions: limited ? { clientes: true } : {},
  };
  let remote,
    revision = 1,
    saves = 0;
  function response(data) {
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  }
  const app = await loadApplication({
    window,
    document: window.document,
    URL,
    URLSearchParams,
    CSS: { escape: (value) => String(value) },
    FormData: window.FormData,
    CustomEvent: window.CustomEvent,
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    console: {
      ...console,
      error: (...messages) => errors.push(messages.join(" ")),
    },
    setTimeout: (fn, delay) => {
      const id = setTimeout(fn, delay);
      timers.add(id);
      return id;
    },
    setInterval: (fn, delay) => {
      const id = setInterval(fn, delay);
      intervals.add(id);
      return id;
    },
    fetch: async (url, options) => {
      const target = new URL(url, window.location.href);
      if (target.protocol === "file:") {
        const file = fileURLToPath(target);
        assert.ok(file.startsWith(root + path.sep) && file.endsWith(".html"));
        return { ok: true, text: () => readFile(file, "utf8") };
      }
      if (target.origin === window.location.origin) {
        assert.ok(target.pathname.startsWith("/api/v1/"));
        assert.equal(options.headers.apikey, undefined);
      } else if (target.origin !== "https://database.example.test") {
        if (onExternalFetch) return onExternalFetch(target, options);
        assert.equal(
          target.origin,
          "https://database.example.test",
          "teste não pode acessar rede externa",
        );
      }
      if (target.pathname === "/api/v1/auth/session") return response(null);
      if (target.pathname === "/api/v1/auth/login")
        return response({ id: profile.authId, tag: "ui-session" });
      assert.equal(options.headers["X-Session-Tag"], "ui-session");
      if (target.pathname === "/api/v1/modulo")
        return response({ revision, profile, state: { usersConfig: [profile] } });
      if (target.pathname === "/api/v1/logistica/atualizar") {
        const { updateDelivery } = require("../backend/api/logistics.js");
        const result = await updateDelivery({
          body: JSON.parse(options.body),
          idempotencyKey: options.headers["Idempotency-Key"],
          rpc: async (name, params) => {
            assert.equal(name, "cimento_atualizar_entrega");
            assert.equal(params.p_expected_revision, revision);
            if (onDelivery) await onDelivery(params);
            const row = remote.orders.find((r) => r.id === params.p_id);
            row[params.p_campo] = params.p_valor;
            return { revision: ++revision };
          },
        });
        return response({ ok: true, data: result });
      }
      if (target.pathname.endsWith("/consulta")) {
        const view = target.pathname.split("/")[3];
        const { viewQuery } = require("../backend/api/queries.js");
        const data = await viewQuery(view)({
          body: JSON.parse(options.body),
          rpc: async (name, params) => {
            if (name === "cimento_api_load") {
              return { revision, profile, state: { usersConfig: [profile] } };
            }
            if (name === "cimento_comercial") {
              if (params.p_acao === "catalogo") {
                return {
                  clientes: [],
                  cidades: [],
                  vendedores: [],
                  produtos: [],
                  marcas: [],
                  concorrentes: [],
                  regioes: [],
                  carteiras: [],
                  pracas: [],
                };
              }
              return { historico: [], medias: [] };
            }
            if (name === "cimento_listar_entregas") {
              const { p_inicio: inicio, p_fim: fim, p_status: status, p_offset: offset } = params;
              const rows = remote.orders.filter(
                (r) => !status || (r.deliveryStatus === "Entregue") === (status === "Entregue"),
              );
              return {
                revision,
                profile,
                state: {
                  usersConfig: [profile],
                  orders: structuredClone(rows.slice(offset, offset + 50)),
                  drivers: remote.drivers,
                },
                logisticsPage: {
                  inicio: inicio ?? "2027-01-01",
                  fim: fim ?? "2027-01-01",
                  status,
                  offset,
                  total: rows.length,
                  more: offset + 50 < rows.length,
                },
              };
            }
            const { p_chaves } = params;
            return {
              revision,
              profile,
              more: [],
              orderPage: p_chaves.includes("orderPage") ? { max: 51, offset: 0, more: false } : null,
              state: {
                ...Object.fromEntries(
                  p_chaves
                    .flatMap((key) =>
                      key === "orderPage"
                        ? ["orders", "receivables", "reusableOrderIds"]
                        : key === "dashboard"
                          ? []
                          : [key],
                    )
                    .map((key) => [key, structuredClone(remote[key])]),
                ),
                usersConfig: [profile],
              },
            };
          },
        });
        return response({ ok: true, data });
      }
      if (target.pathname.startsWith("/api/v1/clientes/cnpj/")) {
        const cnpj = target.pathname.split("/").pop();
        if (onExternalFetch) {
          const ext = await onExternalFetch(
            new URL(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`),
            options,
          );
          const raw = await ext.json();
          return response({
            ok: true,
            data: {
              document: cnpj,
              name: raw.razao_social || raw.nome_fantasia || "",
              address: "",
              phone: raw.ddd_telefone_1 || "",
              city: raw.municipio || "",
              uf: raw.uf || "",
            },
          });
        }
        return {
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ error: { message: "CNPJ nao encontrado." } }),
        };
      }
      if (target.pathname === "/api/v1/pedidos/clientes") {
        const { search = "" } = JSON.parse(options.body || "{}");
        if (onOrderCustomersSearch) {
          const custom = await onOrderCustomersSearch(search, options);
          if (custom !== undefined) return custom;
        }
        const term = String(search).toLowerCase();
        const digits = String(search).replace(/\D/g, "");
        const customers = (remote.customers || []).filter(
          (c) =>
            (term &&
              String(c.name || "")
                .toLowerCase()
                .includes(term)) ||
            (digits && String(c.document || "").includes(digits)),
        );
        return response({ ok: true, data: { customers, revision } });
      }
      if (target.pathname.endsWith("/ultimo-preco")) return response({ lastPrice: null });
      const single = target.pathname.endsWith("/salvar");
      if (!single) assert.equal(target.pathname, "/api/v1/workspace/mutations");
      assert.equal(options?.method, "POST");
      const params = JSON.parse(options.body);
      assert.equal(params.expectedRevision, revision);
      assert.ok(options.headers["Idempotency-Key"]);
      if (single) {
        const key = {
          clientes: "customers",
          estoque: "stockEntries",
          pedidos: "orders",
          financeiro: "receivables",
        }[target.pathname.split("/")[3]];
        params.changes = { [key]: { upserts: params.records } };
      }
      if (onSave) await onSave(params);
      for (const [key, value] of Object.entries(params.changes)) {
        if (value?.upserts) {
          const property = key === "customers" ? "document" : "id";
          for (const item of value.upserts) {
            const idx = remote[key].findIndex((row) => row[property] === item[property]);
            if (idx < 0) remote[key].push(item);
            else remote[key][idx] = item;
          }
        } else if (
          value &&
          !Array.isArray(value) &&
          Array.isArray(value.items) &&
          Number.isInteger(value.length)
        ) {
          const rows = remote[key].slice(0, value.length);
          for (const entry of value.items) rows[entry.ordinal] = entry.payload;
          remote[key] = rows;
        } else remote[key] = value;
      }
      saves++;
      const nextRevision = ++revision;
      return response({
        ok: true,
        data: { revision: nextRevision, schema: "cimento_core" },
        meta: { apiVersion: "v1", requestId: "ui-save" },
      });
    },
  });
  remote = structuredClone(app.state);
  remote.stock = [
    {
      id: "cimento",
      product: "Cimento",
      factory: "Teste",
      batch: "Fictício",
      qty: 100,
      min: 0,
      locations: { Divinopolis: 100, Arcos: 0 },
    },
  ];
  remote.stockEntries = [
    {
      id: "ENT-1",
      productId: "cimento",
      product: "Cimento",
      date: "2026-12-01",
      quantity: 100,
      location: "Divinopolis",
      invoice: "100",
      supplier: "Teste",
      allocations: [],
    },
  ];
  remote.customers = [
    {
      document: "12345678901",
      name: "CLIENTE TESTE",
      city: "DIVINOPOLIS",
      address: "RUA TESTE",
      lastPrices: {},
      salesperson: "Edmilson",
    },
  ];
  if (seedRemote) seedRemote(remote);
  await app.load("app.js");
  await until(() => !window.document.querySelector("#startup-screen"));
  const login = window.document.querySelector("#login-form");
  login.elements.user.value = "teste@example.test";
  login.elements.password.value = "fictitious";
  login.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => !window.document.body.classList.contains("login-active"));
  await until(() => !window.document.querySelector("main").inert);
  if (!limited) assert.equal(app.state.customers.length, 0);
  assert.equal(app.state.receivables.length, 0);
  return {
    app,
    window,
    remote,
    errors,
    getSaves: () => saves,
  };
}

test("resposta CNPJ atrasada não substitui seleção local, formulário reiniciado ou busca editada", async (t) => {
  const calls = [];
  const { app, window, errors } = await bootInterface(t, {
    onExternalFetch: async (target, options) => {
      const operation = deferred();
      calls.push({ ...operation, signal: options.signal });
      return { ok: true, json: async () => operation.promise };
    },
  });
  const document = window.document;
  document.querySelector('[data-view="pedidos"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const form = await app.load("pedidos/formulario.js");
  const search = document.querySelector("#customer-search");
  const name = document.querySelector("#customer-name");
  const button = document.querySelector("#lookup-customer-btn");
  for (const action of ["selecionar", "reiniciar", "digitar"]) {
    search.value = "11222333000181";
    button.click();
    await until(() => calls.length > 0);
    const request = calls.pop();
    if (action === "selecionar") {
      search.value = "CLIENTE TESTE";
      search.dispatchEvent(new window.Event("input", { bubbles: true }));
      await until(() => document.querySelector('[data-select-customer="12345678901"]'));
      document.querySelector('[data-select-customer="12345678901"]').click();
    } else if (action === "reiniciar") form.resetSaleForm();
    else {
      search.value = "Nova busca";
      search.dispatchEvent(new window.Event("input", { bubbles: true }));
    }
    const selected = { search: search.value, name: name.value };
    assert.equal(request.signal.aborted, true, action);
    assert.equal(button.disabled, false, action);
    request.resolve({
      cnpj: "11222333000181",
      razao_social: "RESPOSTA ANTIGA",
    });
    await new Promise(setImmediate);
    assert.deepEqual({ search: search.value, name: name.value }, selected, action);
    assert.equal(
      app.state.customers.some((c) => c.document === "11222333000181"),
      false,
    );
  }
  assert.deepEqual(errors, []);
});

test("edição de cliente cadastrado invalida consulta CNPJ pendente no cadastro", async (t) => {
  const response = deferred();
  let signal;
  const { window, app, errors } = await bootInterface(t, {
    onExternalFetch: async (target, options) => {
      signal = options.signal;
      return { ok: true, json: async () => response.promise };
    },
  });
  const document = window.document;
  document.querySelector('[data-view="clientes"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const form = document.querySelector("#customer-form");
  form.elements.document.value = "11222333000181";
  document.querySelector("#lookup-customer-register-btn").click();
  await until(() => signal);
  document.querySelector('[data-edit-customer="12345678901"]').click();
  const selected = form.elements.name.value;
  assert.equal(selected, "CLIENTE TESTE");
  assert.equal(signal.aborted, true);
  response.resolve({ cnpj: "11222333000181", razao_social: "RESPOSTA ANTIGA" });
  await new Promise(setImmediate);
  assert.equal(form.elements.name.value, selected);
  assert.equal(
    app.state.customers.some((c) => c.document === "11222333000181"),
    false,
  );
  assert.deepEqual(errors, []);
});

test("inicialização, navegação e emissão pela interface com rede simulada", async (t) => {
  const { app, window, remote, errors, getSaves } = await bootInterface(t);
  for (const button of window.document.querySelectorAll(".nav-item[data-view]")) {
    button.click();
    await until(() => !window.document.querySelector("main").inert);
    assert.ok(window.document.querySelector(`#${button.dataset.view}`).classList.contains("active"));
  }
  window.document.querySelector('[data-view="pedidos"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const sale = window.document.querySelector("#sale-form");
  for (const [name, value] of Object.entries({
    document: "12345678901",
    customer: "CLIENTE TESTE",
    address: "RUA TESTE",
    product: "cimento",
    quantity: "2",
    price: "10",
    stockLocation: "Divinopolis",
    salesperson: "Edmilson",
    payment: "Pix",
  }))
    sale.elements[name].value = value;
  sale.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => getSaves() === 1);
  assert.equal(remote.orders.length, 1);
  assert.equal(remote.orders[0].value, 20);
  assert.equal(remote.receivables.length, 1);
  assert.equal(remote.stock[0].locations.Divinopolis, 100);
  assert.equal(remote.orders[0].id, "PV-52");
  window.document.querySelector('[data-view="estoque"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const directLoad = await app.load("pedidos/carga-direta.js");
  directLoad.createDirectOrderFromEntry("ENT-1");
  await until(() => !window.document.querySelector("main").inert);
  for (const [name, value] of Object.entries({
    document: "12345678901",
    customer: "CLIENTE TESTE",
    address: "RUA TESTE",
    quantity: "100",
    price: "12",
    salesperson: "Edmilson",
    payment: "Pix",
  }))
    sale.elements[name].value = value;
  sale.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => getSaves() === 2);
  assert.equal(remote.orders.length, 2);
  assert.equal(remote.orders.find((row) => row.directLoad)?.value, 1200);
  assert.equal(remote.stockEntries[0].allocations[0].qty, 100);
  await new Promise(setImmediate);
  assert.deepEqual(errors, []);
});

test("edição de preços de carga direta agrupada pela interface preserva paridade com a main", async (t) => {
  const { app, window, remote, errors, getSaves } = await bootInterface(t, {
    seedRemote(remote) {
      remote.stock.push({
        id: "argamassa",
        product: "Argamassa",
        factory: "Teste",
        batch: "Fictício",
        qty: 0,
        min: 0,
        locations: { Divinopolis: 0, Arcos: 0 },
      });
      remote.stockEntries = [
        {
          id: "ENT-A",
          productId: "cimento",
          product: "Cimento",
          date: "2026-12-01",
          quantity: 100,
          location: "",
          invoice: "500",
          supplier: "Teste",
          distributionStarted: true,
          allocations: [{ id: "ALOC-1", type: "order", orderId: "PVN-10", qty: 100 }],
        },
        {
          id: "ENT-B",
          productId: "argamassa",
          product: "Argamassa",
          date: "2026-12-01",
          quantity: 50,
          location: "",
          invoice: "500",
          supplier: "Teste",
          distributionStarted: true,
          allocations: [{ id: "ALOC-2", type: "order", orderId: "PVN-10", qty: 50 }],
        },
      ];
      remote.orders = [
        {
          id: "PVN-10",
          date: "2026-12-01",
          customerDoc: "12345678901",
          customer: "CLIENTE TESTE",
          address: "RUA TESTE",
          phone: "",
          productId: "cimento",
          product: "Cimento 100 R$ 30,00 / Argamassa 50 R$ 20,00",
          qty: 150,
          price: 4000 / 150,
          value: 4000,
          payment: "Pix",
          paymentTerm: "",
          salesperson: "Edmilson",
          directLoad: true,
          stockPosted: true,
          deliveryStatus: "Entregue",
          sourceInvoice: "500",
          sourceEntryId: "ENT-A",
          sourceEntryIds: ["ENT-A", "ENT-B"],
          items: [
            {
              productId: "cimento",
              product: "Cimento",
              qty: 100,
              price: 30,
              value: 3000,
            },
            {
              productId: "argamassa",
              product: "Argamassa",
              qty: 50,
              price: 20,
              value: 1000,
            },
          ],
          directLoadItems: [
            {
              sourceEntryId: "ENT-A",
              productId: "cimento",
              product: "Cimento",
              qty: 100,
              price: 30,
              value: 3000,
            },
            {
              sourceEntryId: "ENT-B",
              productId: "argamassa",
              product: "Argamassa",
              qty: 50,
              price: 20,
              value: 1000,
            },
          ],
        },
      ];
      remote.receivables = [
        {
          id: "PVN-10-P1",
          origin: "PVN-10",
          customer: "CLIENTE TESTE",
          value: 4000,
          paidValue: 0,
          status: "Aberto",
          due: "2026-12-01",
        },
      ];
    },
  });

  window.document.querySelector('[data-view="pedidos"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const formulario = await app.load("pedidos/formulario.js");
  await (await app.load("shared/sync.js")).refreshView("pedidos", { complete: true });
  formulario.startEditOrder("PVN-10");

  const sale = window.document.querySelector("#sale-form");
  assert.equal(sale.elements.quantity.readOnly, true);
  assert.equal(sale.elements.price.readOnly, true);
  assert.equal(window.document.querySelector("#enable-load-distribution").hidden, true);
  assert.equal(window.document.querySelector("#direct-load-items-panel").hidden, false);

  const firstPrice = window.document.querySelector('[data-direct-edit-price="0"]');
  const secondPrice = window.document.querySelector('[data-direct-edit-price="1"]');
  assert.ok(firstPrice && secondPrice);
  firstPrice.value = "35.50";
  secondPrice.value = "25.00";
  window.document
    .querySelector("#direct-load-items-table")
    .dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.match(window.document.querySelector("#sale-total-preview").textContent, /4\.800,00/);

  sale.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => getSaves() === 1);

  assert.equal(remote.orders[0].value, 4800);
  assert.equal(remote.orders[0].items[0].price, 35.5);
  assert.equal(remote.orders[0].items[1].price, 25);
  assert.equal(remote.orders[0].directLoadItems[0].value, 3550);
  assert.equal(remote.orders[0].directLoadItems[1].value, 1250);
  assert.equal(remote.receivables[0].value, 4800);
  assert.equal(remote.customers[0].lastPrices.cimento, 35.5);
  assert.equal(remote.customers[0].lastPrices.argamassa, 25);
  assert.equal(sale.elements.quantity.readOnly, false);
  assert.equal(sale.elements.price.readOnly, false);
  await new Promise(setImmediate);
  assert.deepEqual(errors, []);
});

test("duplo envio simultâneo no formulário de pedido bloqueia botão e evita duplicação", async (t) => {
  const pendingSave = deferred();
  let saveAttempts = 0;
  const { window, remote, errors, getSaves } = await bootInterface(t, {
    async onSave() {
      saveAttempts++;
      await pendingSave.promise;
    },
  });

  window.document.querySelector('[data-view="pedidos"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const sale = window.document.querySelector("#sale-form");
  const submitButton = window.document.querySelector("#sale-submit-btn");
  for (const [name, value] of Object.entries({
    document: "12345678901",
    customer: "CLIENTE TESTE",
    address: "RUA TESTE",
    product: "cimento",
    quantity: "3",
    price: "15",
    stockLocation: "Divinopolis",
    salesperson: "Edmilson",
    payment: "Pix",
  }))
    sale.elements[name].value = value;

  sale.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(submitButton.disabled, true);
  sale.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));

  await new Promise(setImmediate);
  assert.equal(saveAttempts, 1);

  pendingSave.resolve();
  await until(() => getSaves() === 1 && !submitButton.disabled);
  assert.equal(remote.orders.length, 1);
  assert.equal(remote.orders[0].value, 45);
  assert.equal(submitButton.disabled, false);
  await new Promise(setImmediate);
  assert.deepEqual(errors, []);
});

test("consulta concorrente de CNPJ aborta requisição anterior, deduplica em voo e descarta resposta atrasada", async (t) => {
  const cnpjA = "11222333000181";
  const cnpjB = "99888777000166";
  const pending = {
    [cnpjA]: deferred(),
    [cnpjB]: deferred(),
  };
  const calls = [];
  const signals = {};

  const { window, errors } = await bootInterface(t, {
    async onExternalFetch(target, options) {
      assert.equal(target.origin, "https://brasilapi.com.br");
      const doc = target.pathname.split("/").pop();
      calls.push(doc);
      signals[doc] = options?.signal || null;
      const data = await pending[doc].promise;
      return {
        ok: true,
        status: 200,
        json: async () => data,
      };
    },
  });

  window.document.querySelector('[data-view="pedidos"]').click();
  await until(() => !window.document.querySelector("main").inert);
  const searchInput = window.document.querySelector("#customer-search");
  const nameInput = window.document.querySelector("#customer-name");
  const lookupBtn = window.document.querySelector("#lookup-customer-btn");

  searchInput.value = cnpjA;
  lookupBtn.click();
  // Segunda chamada imediata para o mesmo CNPJ em voo não dispara novo fetch
  lookupBtn.click();
  await until(() => calls.length === 1);
  assert.deepEqual(calls, [cnpjA]);
  assert.equal(lookupBtn.disabled, true);

  // Nova busca para CNPJ B aborta CNPJ A e inicia apenas uma requisição para B
  searchInput.value = cnpjB;
  lookupBtn.disabled = false;
  lookupBtn.click();
  await until(() => calls.length === 2);
  assert.deepEqual(calls, [cnpjA, cnpjB]);
  assert.equal(signals[cnpjA]?.aborted, true);

  // Resposta de B chega primeiro e preenche o formulário
  pending[cnpjB].resolve({
    razao_social: "EMPRESA NOVA B",
    municipio: "DIVINOPOLIS",
    uf: "MG",
  });
  await until(() => nameInput.value === "EMPRESA NOVA B");
  assert.equal(lookupBtn.disabled, false);
  assert.equal(lookupBtn.textContent, "Buscar");

  // Resposta atrasada de A chega depois e NÃO pode sobrescrever B
  pending[cnpjA].resolve({
    razao_social: "EMPRESA ANTIGA A",
    municipio: "ARCOS",
    uf: "MG",
  });
  await new Promise(setImmediate);
  assert.equal(nameInput.value, "EMPRESA NOVA B");
  assert.equal(lookupBtn.disabled, false);
  assert.equal(lookupBtn.textContent, "Buscar");
  await new Promise(setImmediate);
  assert.deepEqual(errors, []);
});

test("login com acesso só a clientes abre a primeira tela autorizada sem buscar pedidos", async (t) => {
  const { app, window, errors } = await bootInterface(t, { limited: true });
  assert.equal(window.document.querySelector(".view.active")?.id, "clientes");
  assert.equal(app.state.orders.length, 0);
  assert.equal(app.state.customers.length, 1);
  assert.deepEqual(errors, []);
});

test("logística pagina, aguarda a confirmação da baixa e impede duplo envio", async (t) => {
  const saved = deferred(),
    calls = [];
  const { window, app, errors, getSaves } = await bootInterface(t, {
    seedRemote: (remote) => {
      remote.orders = Array.from({ length: 51 }, (_, i) => ({
        id: "P" + i,
        date: "2027-01-01",
        customer: "Teste",
        deliveryStatus: "Pedido",
        driver: "",
        deliveryForecast: "",
        qty: 1,
        items: [{ qty: 1, product: "Cimento" }],
      }));
    },
    onDelivery: async (params) => {
      calls.push(params);
      await saved.promise;
    },
  });
  const qs = (s) => window.document.querySelector(s);
  qs('[data-view="logistica"]').click();
  await until(() => qs("#logistica").classList.contains("active"));
  assert.equal(app.state.orders.length, 50);
  assert.equal(app.state.movements.length, 0);
  qs("#logistics-next").click();
  await until(() => app.state.orders.length === 1);
  const button = qs("[data-logistics-action]");
  button.click();
  button.click();
  await until(() => calls.length === 1);
  assert.equal(qs("#logistica").inert, true);
  assert.equal(app.state.orders[0].deliveryStatus, "Pedido");
  saved.resolve();
  await until(() => !qs("#logistica").inert);
  assert.equal(app.state.orders[0].deliveryStatus, "Entregue");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_id, "P50");
  assert.equal(getSaves(), 0);
  qs("#logistics-stage-filter").value = "Entregue";
  qs("#logistics-stage-filter").dispatchEvent(new window.Event("change"));
  await until(() => qs("#logistics-count").textContent === "1 pedido");
  assert.equal(qs("#logistics-pagination").hidden, true);
  assert.deepEqual(errors, []);
});

test("link direto de logística e histórico carregam o módulo autorizado", async (t) => {
  const { window, errors } = await bootInterface(t, { initialPath: "/logistica" });
  const active = () => window.document.querySelector(".view.active")?.id;
  await until(() => active() === "logistica");
  assert.equal(window.document.querySelector("#logistics-date-start-filter").value, "2027-01-01");
  window.document.querySelector('[data-view="dashboard"]').click();
  await until(() => active() === "dashboard");
  assert.equal(window.location.pathname, "/dashboard");
  window.history.back();
  await until(() => active() === "logistica");
  assert.equal(window.location.pathname, "/logistica");
  window.history.forward();
  await until(() => active() === "dashboard");
  assert.deepEqual(errors, []);
});

test("link restrito redireciona para o primeiro módulo permitido", async (t) => {
  const { window } = await bootInterface(t, { initialPath: "/logistica", limited: true });
  await until(() => window.document.querySelector(".view.active")?.id === "clientes");
  assert.equal(window.location.pathname, "/clientes");
  assert.equal(window.document.querySelector('[data-view="logistica"]').hidden, true);
});

test("busca debounced em pedidos não invalida consulta CNPJ ativa e erro invalidado não sobrescreve seleção", async (t) => {
  const pendingSearch = deferred();
  const pendingCnpj = deferred();
  let cnpjCalls = 0;
  let searchMode = "hold";
  const searchQueries = [];
  const { window, errors } = await bootInterface(t, {
    seedRemote(data) {
      data.customers.push({
        document: "99888777000166",
        name: "Loja 2000",
        address: "Rua Central, 2000",
        phone: "3799999999",
      });
    },
    onExternalFetch: async () => {
      cnpjCalls++;
      const res = await pendingCnpj.promise;
      return { ok: true, status: 200, json: async () => res };
    },
    onOrderCustomersSearch: async (search) => {
      searchQueries.push(search);
      if (searchMode === "hold") return await pendingSearch.promise;
      if (searchMode === "fail") {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ error: { message: "Erro temporário" } }),
        };
      }
      return undefined;
    },
  });

  const qs = (s) => window.document.querySelector(s);
  qs('[data-view="pedidos"]').click();
  await until(() => qs("#pedidos").classList.contains("active"));

  // Cenário 1: busca em nuvem invalidada por cancelamento que falha depois não dispara CNPJ.
  qs("#customer-search").value = "11222333000181";
  qs("#lookup-customer-btn").click();
  await until(() => searchQueries.length === 1);
  qs("#customer-search").value = "";
  qs("#customer-search").dispatchEvent(new window.Event("input", { bubbles: true }));
  pendingSearch.reject(new Error("Falha temporária"));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cnpjCalls, 0);

  // Cenário 2: nome com dígitos ("Loja 2000") envia termo integral na busca explícita.
  searchMode = "default";
  qs("#customer-search").value = "Loja 2000";
  qs("#lookup-customer-btn").click();
  await until(() => qs("#customer-name").value === "Loja 2000");
  assert.equal(searchQueries[1], "Loja 2000");

  // Cenário 3: sugestão debounced em paralelo não invalida CNPJ em voo nem trava o botão Buscar.
  searchMode = "fail";
  qs("#customer-search").value = "11222333000181";
  qs("#customer-search").dispatchEvent(new window.Event("input", { bubbles: true }));
  qs("#lookup-customer-btn").click();
  await until(() => cnpjCalls === 1 && qs("#lookup-customer-btn").disabled === true);
  const queriesBeforeDebounce = searchQueries.length;
  await until(() => searchQueries.length > queriesBeforeDebounce);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(qs("#lookup-customer-btn").disabled, true);
  assert.equal(searchQueries.at(-1), "11222333000181");
  pendingCnpj.resolve({ razao_social: "Empresa Nova", municipio: "Divinópolis", uf: "MG" });
  await until(
    () =>
      qs("#customer-name").value === "Empresa Nova" &&
      qs("#lookup-customer-btn").disabled === false &&
      qs("#lookup-customer-btn").textContent === "Buscar",
  );
  assert.equal(errors.length, 0);
});
