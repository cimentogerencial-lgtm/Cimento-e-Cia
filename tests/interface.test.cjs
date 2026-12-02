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

test("inicialização, navegação e emissão pela interface com rede simulada", async (t) => {
  const errors = [];
  const root = path.resolve(__dirname, "..");
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const dom = new JSDOM(await readFile(path.join(root, "index.html"), "utf8"), {
    url: "http://localhost/",
    virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.CIMENTO_SUPABASE = {
    enabled: true,
    url: "https://database.example.test",
    publishableKey: "fictitious",
  };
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
    administrator: true,
    role: "Administrador",
    permissions: {},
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
      const target = new URL(url);
      if (target.protocol === "file:") {
        const file = fileURLToPath(target);
        assert.ok(file.startsWith(root + path.sep) && file.endsWith(".html"));
        return { ok: true, text: () => readFile(file, "utf8") };
      }
      assert.equal(
        target.origin,
        "https://database.example.test",
        "teste não pode acessar rede externa",
      );
      if (target.pathname === "/auth/v1/token")
        return response({
          user: { id: profile.authId },
          access_token: "fictitious",
          refresh_token: "fictitious",
          expires_in: 3600,
        });
      const params = JSON.parse(options.body);
      if (target.pathname === "/rest/v1/rpc/cimento_load")
        return response({
          revision,
          profile,
          state: { ...structuredClone(remote), usersConfig: [profile] },
        });
      assert.equal(target.pathname, "/rest/v1/rpc/cimento_save");
      assert.equal(params.p_expected_revision, revision);
      for (const [key, value] of Object.entries(params.p_changes)) {
        if (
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
      return response(++revision);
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
  await app.load("app.js");
  await until(() => !window.document.querySelector("#startup-screen"));
  const login = window.document.querySelector("#login-form");
  login.elements.user.value = "teste@example.test";
  login.elements.password.value = "fictitious";
  login.dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => !window.document.body.classList.contains("login-active"));
  for (const button of window.document.querySelectorAll(
    ".nav-item[data-view]",
  )) {
    button.click();
    assert.ok(
      window.document
        .querySelector(`#${button.dataset.view}`)
        .classList.contains("active"),
    );
  }
  window.document.querySelector('[data-view="pedidos"]').click();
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
  sale.dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => saves === 1);
  assert.equal(remote.orders.length, 1);
  assert.equal(remote.orders[0].value, 20);
  assert.equal(remote.receivables.length, 1);
  assert.equal(remote.stock[0].locations.Divinopolis, 100);
  const directLoad = await app.load("pedidos/carga-direta.js");
  directLoad.createDirectOrderFromEntry("ENT-1");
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
  sale.dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => saves === 2);
  assert.equal(remote.orders.length, 2);
  assert.equal(remote.orders[0].directLoad, true);
  assert.equal(remote.orders[0].value, 1200);
  assert.equal(remote.stockEntries[0].allocations[0].qty, 100);
  await new Promise(setImmediate);
  assert.deepEqual(errors, []);
});
