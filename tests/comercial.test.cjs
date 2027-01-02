const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile } = require("node:fs/promises");
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { createApp } = require("../backend/app.js");
const { startHttp } = require("./helpers/http.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

const clientUuid = "10000000-0000-4000-8000-000000000001";
const cityUuid = "20000000-0000-4000-8000-000000000002";
const sellerUuid = "30000000-0000-4000-8000-000000000003";
const protocolUuid = "40000000-0000-4000-8000-000000000004";
const productUuid = "50000000-0000-4000-8000-000000000005";
const product2Uuid = "50000000-0000-4000-8000-000000000006";

function createCommercialApp(t, { profile, onRpc }) {
  const app = createApp(
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    },
    async (url, options) => {
      if (url.endsWith("/auth/v1/user")) {
        return Response.json({ id: profile.authId, email: "comercial@example.test" });
      }
      if (url.includes("/rest/v1/rpc/")) {
        const name = url.split("/rest/v1/rpc/")[1];
        const body = JSON.parse(options.body || "{}");
        return Response.json(await onRpc(name, body));
      }
      throw new Error(`Chamada inesperada: ${url}`);
    },
  );
  return startHttp(t, app);
}

test("E.1: consulta e visita desacoplada (0 cotações) na API comercial com isolamento RBAC", async (t) => {
  const rpcCalls = [];
  const profile = {
    user: "comercial-1",
    authId: "00000000-0000-0000-0000-000000000099",
    name: "Consultor Comercial",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name, body) => {
      rpcCalls.push({ name, body });
      if (name === "cimento_api_load") {
        return {
          schema: "cimento_core",
          revision: 0,
          partial: false,
          profile,
          state: { usersConfig: [profile] },
        };
      }
      if (name === "cimento_comercial" && body.p_acao === "catalogo") {
        return {
          clientes: [
            {
              id: clientUuid,
              nome: "Construtora Alfa",
              documento: "11222333000181",
              cidade: cityUuid,
              vendedor: sellerUuid,
            },
          ],
          cidades: [{ id: cityUuid, nome: "Lavras / MG", regiao: null }],
          vendedores: [{ id: sellerUuid, nome: "Vendedor Sul" }],
          produtos: [],
          marcas: [],
          concorrentes: [],
          regioes: [],
          carteiras: [],
          pracas: [],
        };
      }
      if (name === "cimento_comercial" && body.p_acao === "consulta") {
        return { historico: [], medias: [] };
      }
      if (name === "cimento_comercial" && body.p_acao === "visitas") {
        return { id: body.p_dados.id, repetida: false };
      }
      throw new Error(`RPC não tratada: ${name}`);
    },
  });

  const headers = {
    Authorization: "Bearer jwt-comercial",
    "Content-Type": "application/json",
    "X-Cimento": "1",
  };

  const consultaRes = await fetch(`${base}/api/v1/comercial/consulta`, {
    method: "POST",
    headers,
    body: JSON.stringify({ filters: {} }),
  });
  assert.equal(consultaRes.status, 200);
  const consultaJson = await consultaRes.json();
  assert.equal(consultaJson.ok, true);
  assert.equal(consultaJson.data.commercial.catalog.clientes.length, 1);

  const visitaRes = await fetch(`${base}/api/v1/comercial/visitas`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": protocolUuid },
    body: JSON.stringify({
      id: protocolUuid,
      cliente: clientUuid,
      vendedor: sellerUuid,
      cidade: cityUuid,
      data: "2027-01-02",
      tipo: "presencial",
      obs: "Visita de relacionamento sem cotacao",
      itens: [],
    }),
  });
  assert.equal(visitaRes.status, 200);
  const visitaJson = await visitaRes.json();
  assert.equal(visitaJson.data.id, protocolUuid);
  assert.equal(visitaJson.data.repetida, false);

  const visitCall = rpcCalls.find(
    (entry) => entry.name === "cimento_comercial" && entry.body.p_acao === "visitas",
  );
  assert.deepEqual(visitCall.body.p_dados.itens, []);

  // Rejeita visita sem protocolo UUID válido ou sem Idempotency-Key
  const badKey = await fetch(`${base}/api/v1/comercial/visitas`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: protocolUuid,
      cliente: clientUuid,
      vendedor: sellerUuid,
      cidade: cityUuid,
      data: "2027-01-02",
      tipo: "presencial",
      itens: [],
    }),
  });
  assert.equal(badKey.status, 400);
});

test("E.1: consulta comercial bloqueia usuário sem permissão comercial (403)", async (t) => {
  const profile = {
    user: "pedidos-1",
    authId: "00000000-0000-0000-0000-000000000088",
    name: "Operador Pedidos",
    administrator: false,
    role: "Vendas",
    permissions: { pedidos: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name) => {
      if (name === "cimento_comercial") {
        const err = new Error("Acesso ao módulo Comercial não liberado.");
        err.code = "42501";
        throw err;
      }
      if (name === "cimento_api_load") {
        return { revision: 1, profile, state: { usersConfig: [profile] } };
      }
      throw new Error("Não deveria consultar outra RPC");
    },
  });
  const res = await fetch(`${base}/api/v1/comercial/consulta`, {
    method: "POST",
    headers: {
      Authorization: "Bearer jwt-pedidos",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 403);
});

test("E.1: regras puras de histórico unificado e sugestão territorial", async () => {
  const app = await loadApplication();
  const regras = await app.load("comercial/regras.js");
  const catalog = {
    clientes: [{ id: clientUuid, nome: "Cliente A", cidade: cityUuid, vendedor: "" }],
    cidades: [{ id: cityUuid, nome: "Lavras / MG", regiao: "reg-1" }],
    vendedores: [{ id: sellerUuid, nome: "Vendedor Sul" }],
    regioes: [{ id: "reg-1", nome: "Sul de Minas" }],
    carteiras: [{ vendedor: sellerUuid, regiao: "reg-1" }],
    pracas: [],
  };
  assert.equal(regras.suggestCityForClient(catalog, clientUuid), cityUuid);
  assert.equal(regras.suggestSellerForClientOrCity(catalog, clientUuid, cityUuid), sellerUuid);

  const timeline = regras.buildCustomerTimeline([
    {
      id: "v-1",
      pesquisa: null,
      data: "2027-01-02",
      tipo: "whatsapp",
      cliente: "Cliente A",
      vendedor: "Vendedor Sul",
      cidade: "Lavras",
      uf: "MG",
      regiao: "Sul de Minas",
      nota: "Contato mensal",
    },
    {
      id: "v-2",
      pesquisa: "p-1",
      data: "2027-01-01",
      tipo: "presencial",
      cliente: "Cliente A",
      vendedor: "Vendedor Sul",
      cidade: "Lavras",
      uf: "MG",
      regiao: "Sul de Minas",
      produto: "CP II",
      marca: "Votoran",
      concorrente: "Concorrente X",
      modalidade: "CIF",
      preco: 35.5,
      observacao: "Cotacao balcao",
    },
  ]);
  assert.equal(timeline.length, 2);
  assert.equal(timeline[0].evento, "Visita sem cotação");
  assert.equal(timeline[0].preco, null);
  assert.equal(timeline[1].evento, "Pesquisa de preço");
  assert.equal(timeline[1].preco, 35.5);
});

test("E.2: cadastro rápido de concorrente e visita 1:N na API comercial", async (t) => {
  const rpcCalls = [];
  const profile = {
    user: "comercial-2",
    authId: "00000000-0000-0000-0000-000000000098",
    name: "Consultor 1:N",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name, body) => {
      rpcCalls.push({ name, body });
      if (name === "cimento_comercial" && body.p_acao === "concorrentes") {
        return { id: "60000000-0000-4000-8000-000000000001", nome: body.p_dados.nome, existente: false };
      }
      if (name === "cimento_comercial" && body.p_acao === "visitas") {
        return { id: body.p_dados.id, repetida: false };
      }
      throw new Error(`RPC inesperada: ${name}`);
    },
  });

  const headers = {
    Authorization: "Bearer jwt-comercial",
    "Content-Type": "application/json",
  };
  const compRes = await fetch(`${base}/api/v1/comercial/concorrentes`, {
    method: "POST",
    headers,
    body: JSON.stringify({ nome: "  Distribuidora   Sul  " }),
  });
  assert.equal(compRes.status, 200);
  const compJson = await compRes.json();
  assert.equal(compJson.data.nome, "Distribuidora Sul");

  const emptyComp = await fetch(`${base}/api/v1/comercial/concorrentes`, {
    method: "POST",
    headers,
    body: JSON.stringify({ nome: "   " }),
  });
  assert.equal(emptyComp.status, 422);

  const visitRes = await fetch(`${base}/api/v1/comercial/visitas`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": protocolUuid },
    body: JSON.stringify({
      id: protocolUuid,
      cliente: clientUuid,
      vendedor: sellerUuid,
      cidade: cityUuid,
      data: "2027-01-02",
      tipo: "presencial",
      obs: "Levantamento multi-item",
      itens: [
        {
          produto: productUuid,
          marca: "Votoran",
          concorrente: "Distribuidora Sul",
          preco: 34.9,
          modalidade: "CIF",
          frete: "Granel",
          obs: "Entrega 48h",
        },
        {
          produto: product2Uuid,
          marca: "CSN",
          concorrente: "Atacado Centro",
          preco: 33.25,
          modalidade: "FOB",
          frete: "Frota propria",
        },
      ],
    }),
  });
  assert.equal(visitRes.status, 200);
  const visitRpc = rpcCalls.find(
    (entry) => entry.name === "cimento_comercial" && entry.body.p_acao === "visitas",
  );
  assert.equal(visitRpc.body.p_dados.itens.length, 2);
});

test("E.2: interface preserva preenchimento ao cadastrar concorrente rápido e envia 1:N", async (t) => {
  const root = path.resolve(__dirname, "../frontend");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(err));
  const dom = new JSDOM(await readFile(path.join(root, "index.html"), "utf8"), {
    url: "http://localhost/comercial",
    virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};

  const timers = new Set();
  const intervals = new Set();
  t.after(() => {
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  });

  const profile = {
    user: "comercial-ui",
    authId: "00000000-0000-4000-8000-000000000097",
    name: "Comercial UI",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const catalog = {
    clientes: [
      {
        id: clientUuid,
        nome: "Construtora Alfa",
        documento: "11222333000181",
        cidade: cityUuid,
        vendedor: sellerUuid,
      },
    ],
    cidades: [{ id: cityUuid, nome: "Lavras / MG", regiao: null }],
    vendedores: [{ id: sellerUuid, nome: "Vendedor Sul" }],
    produtos: [
      { id: productUuid, nome: "Cimento CP II 50kg", codigo: "cp2" },
      { id: product2Uuid, nome: "Cimento CP III 50kg", codigo: "cp3" },
    ],
    marcas: [{ id: "m-1", nome: "Votoran" }],
    concorrentes: ["Atacado A"],
    regioes: [],
    carteiras: [],
    pracas: [],
  };
  const sentVisits = [];
  const jsonOk = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });

  const app = await loadApplication({
    window,
    document: window.document,
    URL,
    URLSearchParams,
    CSS: { escape: (v) => String(v) },
    FormData: window.FormData,
    CustomEvent: window.CustomEvent,
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    console: { ...console, error: (...msg) => errors.push(msg.join(" ")) },
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.add(id);
      return id;
    },
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    fetch: async (url, options = {}) => {
      const target = new URL(url, window.location.href);
      if (target.protocol === "file:") {
        const file = fileURLToPath(target);
        return { ok: true, text: () => readFile(file, "utf8") };
      }
      if (target.pathname === "/api/v1/auth/session") return jsonOk({ id: profile.authId, tag: "ui" });
      if (target.pathname === "/api/v1/modulo") {
        return jsonOk({ revision: 0, profile, state: { usersConfig: [profile] } });
      }
      if (target.pathname === "/api/v1/comercial/consulta") {
        return jsonOk({
          ok: true,
          data: {
            revision: 0,
            partial: false,
            profile,
            state: { usersConfig: [profile] },
            commercial: { catalog, historico: [], medias: [] },
          },
        });
      }
      if (target.pathname === "/api/v1/comercial/concorrentes") {
        const body = JSON.parse(options.body);
        catalog.concorrentes.push(body.nome);
        return jsonOk({ ok: true, data: { id: "c-new", nome: body.nome, existente: false } });
      }
      if (target.pathname === "/api/v1/comercial/visitas") {
        const body = JSON.parse(options.body);
        sentVisits.push(body);
        return jsonOk({ ok: true, data: { id: body.id, repetida: false } });
      }
      throw new Error(`Chamada inesperada na UI: ${target.pathname}`);
    },
  });

  await app.load("app.js");

  const until = async (fn) => {
    for (let i = 0; i < 200; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("Timeout na UI comercial");
  };

  await until(() => window.document.querySelector("#comercial")?.classList.contains("active"));
  const doc = window.document;
  doc.querySelector("#commercial-visit-customer").value = clientUuid;
  doc.querySelector("#commercial-visit-customer").dispatchEvent(new window.Event("change"));
  doc.querySelector("#commercial-visit-obs").value = "Preenchimento preservado";

  doc.querySelector("#commercial-add-quote-btn").click();
  const card1 = doc.querySelector('[data-quote-index="0"]');
  card1.querySelector('[data-quote-field="produto"]').value = productUuid;
  card1
    .querySelector('[data-quote-field="produto"]')
    .dispatchEvent(new window.Event("change", { bubbles: true }));
  card1.querySelector('[data-quote-field="marca"]').value = "Votoran";
  card1
    .querySelector('[data-quote-field="marca"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));
  card1.querySelector('[data-quote-field="preco"]').value = "35.50";
  card1
    .querySelector('[data-quote-field="preco"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));
  card1.querySelector('[data-quote-field="frete"]').value = "Granel";
  card1
    .querySelector('[data-quote-field="frete"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));

  // Cadastro rápido de concorrente sem perder a visita ou a cotação preenchida
  card1.querySelector('[data-quick-competitor-for="0"]').click();
  assert.equal(doc.querySelector("#commercial-quick-competitor-panel").hidden, false);
  doc.querySelector("#commercial-new-competitor-name").value = "Distribuidora Nova";
  doc.querySelector("#commercial-save-competitor-btn").click();

  await until(() => doc.querySelector("#commercial-quick-competitor-panel").hidden === true);
  assert.equal(doc.querySelector("#commercial-visit-obs").value, "Preenchimento preservado");
  assert.equal(doc.querySelector('[data-quote-index="0"] [data-quote-field="preco"]').value, "35.50");
  assert.equal(
    doc.querySelector('[data-quote-index="0"] [data-quote-field="concorrente"]').value,
    "Distribuidora Nova",
  );

  // Adiciona segunda pesquisa (1:N) e envia
  doc.querySelector("#commercial-add-quote-btn").click();
  const card2 = doc.querySelector('[data-quote-index="1"]');
  card2.querySelector('[data-quote-field="produto"]').value = product2Uuid;
  card2
    .querySelector('[data-quote-field="produto"]')
    .dispatchEvent(new window.Event("change", { bubbles: true }));
  card2.querySelector('[data-quote-field="marca"]').value = "CSN";
  card2
    .querySelector('[data-quote-field="marca"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));
  card2.querySelector('[data-quote-field="concorrente"]').value = "Atacado A";
  card2
    .querySelector('[data-quote-field="concorrente"]')
    .dispatchEvent(new window.Event("change", { bubbles: true }));
  card2.querySelector('[data-quote-field="preco"]').value = "33.80";
  card2
    .querySelector('[data-quote-field="preco"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));
  card2.querySelector('[data-quote-field="modalidade"]').value = "FOB";
  card2
    .querySelector('[data-quote-field="modalidade"]')
    .dispatchEvent(new window.Event("change", { bubbles: true }));
  card2.querySelector('[data-quote-field="frete"]').value = "Retira";
  card2
    .querySelector('[data-quote-field="frete"]')
    .dispatchEvent(new window.Event("input", { bubbles: true }));

  doc
    .querySelector("#commercial-visit-form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await until(
    () =>
      sentVisits.length === 1 &&
      doc.querySelector("#commercial-visit-submit").disabled === false &&
      doc.querySelector("#commercial-visit-obs").value === "",
  );
  assert.equal(sentVisits[0].itens.length, 2);
  assert.equal(sentVisits[0].itens[0].concorrente, "Distribuidora Nova");
  assert.equal(sentVisits[0].itens[1].modalidade, "FOB");
  assert.deepEqual(errors, []);
});

test("E.3: API bloqueia duplicidade na mesma visita (409) e invalida cotação por UUID", async (t) => {
  let rpcCount = 0;
  const profile = {
    user: "comercial-3",
    authId: "00000000-0000-0000-0000-000000000096",
    name: "Consultor Dedup",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name, body) => {
      rpcCount += 1;
      if (name === "cimento_comercial" && body.p_acao === "invalidar") {
        return { id: body.p_dados.id, status: "invalidada" };
      }
      throw new Error(`RPC inesperada: ${name}`);
    },
  });

  const headers = {
    Authorization: "Bearer jwt-comercial",
    "Content-Type": "application/json",
  };
  const dupRes = await fetch(`${base}/api/v1/comercial/visitas`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": protocolUuid },
    body: JSON.stringify({
      id: protocolUuid,
      cliente: clientUuid,
      vendedor: sellerUuid,
      cidade: cityUuid,
      data: "2027-01-02",
      tipo: "presencial",
      itens: [
        {
          produto: productUuid,
          marca: "Votoran",
          concorrente: "Distribuidora Sul",
          preco: 35.5,
          modalidade: "CIF",
          frete: "Granel",
        },
        {
          produto: product2Uuid,
          marca: "  votoran  ",
          concorrente: "DISTRIBUIDORA   SUL",
          preco: 35.5,
          modalidade: "FOB",
          frete: "Retira",
        },
      ],
    }),
  });
  assert.equal(dupRes.status, 409);
  const dupJson = await dupRes.json();
  assert.equal(dupJson.error.code, "DUPLICATE_QUOTE");
  assert.equal(rpcCount, 0);

  const badInv = await fetch(`${base}/api/v1/comercial/pesquisas/invalidar`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: "nao-uuid" }),
  });
  assert.equal(badInv.status, 422);

  const okInv = await fetch(`${base}/api/v1/comercial/pesquisas/invalidar`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: protocolUuid }),
  });
  assert.equal(okInv.status, 200);
  assert.equal((await okInv.json()).data.status, "invalidada");
});

test("E.3: regra pura findDuplicateQuotes bloqueia 5-tupla repetida", async () => {
  const app = await loadApplication();
  const regras = await app.load("comercial/regras.js");
  const msg = regras.findDuplicateQuotes({
    clienteName: "Construtora Alfa",
    data: "2027-01-02",
    itens: [
      {
        produto: productUuid,
        marca: "VOTORAN",
        concorrente: "  Distribuidora Sul ",
        preco: 35.1,
      },
    ],
    historico: [
      {
        pesquisa: "q-1",
        cliente: "Construtora Alfa",
        data: "2027-01-02",
        marca: "Votoran",
        concorrente: "Distribuidora Sul",
        preco: 35.1,
      },
    ],
  });
  assert.match(msg, /já existe cotação idêntica/i);
});

test("E.4: média simples por cidade, média ponderada regional e filtros analíticos na API", async (t) => {
  const app = await loadApplication();
  const regras = await app.load("comercial/regras.js");

  const { regional, cidades } = regras.computeWeightedRegionalAverages([
    {
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: "Lavras",
      produto: "CP II",
      marca: "Votoran",
      modalidade: "CIF",
      preco: 34,
      peso: 1,
    },
    {
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: "Lavras",
      produto: "CP II",
      marca: "Votoran",
      modalidade: "CIF",
      preco: 36,
      peso: 1,
    },
    {
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: "Formiga",
      produto: "CP II",
      marca: "Votoran",
      modalidade: "CIF",
      preco: 32,
      peso: 1,
    },
  ]);

  assert.equal(cidades.length, 2);
  const lavras = cidades.find((c) => c.cidade === "Lavras");
  const formiga = cidades.find((c) => c.cidade === "Formiga");
  assert.equal(lavras.quantidade, 2);
  assert.equal(lavras.media, 35);
  assert.equal(formiga.quantidade, 1);
  assert.equal(formiga.media, 32);

  // Ponderada regional: (34 + 36 + 32) / 3 = 34 (diferente de (35 + 32)/2 = 33.5)
  assert.equal(regional.length, 1);
  assert.equal(regional[0].quantidade, 3);
  assert.equal(regional[0].volume, 3);
  assert.equal(regional[0].media, 34);

  const recordedFilters = [];
  const profile = {
    user: "comercial-4",
    authId: "00000000-0000-0000-0000-000000000095",
    name: "Analista Comercial",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name, body) => {
      if (name === "cimento_api_load") {
        return { revision: 0, profile, state: { usersConfig: [profile] } };
      }
      if (name === "cimento_comercial" && body.p_acao === "catalogo") {
        return {};
      }
      if (name === "cimento_comercial" && body.p_acao === "consulta") {
        recordedFilters.push(body.p_dados);
        return { historico: [], medias: regional.concat(cidades) };
      }
      throw new Error(`RPC inesperada: ${name}`);
    },
  });

  const headers = { Authorization: "Bearer jwt-comercial", "Content-Type": "application/json" };
  const badRange = await fetch(`${base}/api/v1/comercial/consulta`, {
    method: "POST",
    headers,
    body: JSON.stringify({ filters: { inicio: "2027-01-10", fim: "2027-01-01" } }),
  });
  assert.equal(badRange.status, 422);

  const okRes = await fetch(`${base}/api/v1/comercial/consulta`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      filters: {
        inicio: "2027-01-01",
        fim: "2027-01-31",
        vendedor: sellerUuid,
        regiao: protocolUuid,
        cidade: cityUuid,
        produto: productUuid,
        marca: product2Uuid,
      },
    }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(recordedFilters.length, 1);
  assert.equal(recordedFilters[0].regiao, protocolUuid);
  assert.equal(recordedFilters[0].marca, product2Uuid);
});

test("E.5: exportação dual (Interna vs Fábrica) e auditoria de sigilo sem vazamento de cliente", async (t) => {
  const app = await loadApplication();
  const regras = await app.load("comercial/regras.js");
  const exportacao = await app.load("relatorios/exportacao.js");

  const secretMarkers = [
    "CONSTRUTORA SIGILO MAXIMO LTDA",
    "99887766000155",
    "Vendedor Secreto",
    "PROCURAR JOAO RUA CONFIDENCIAL 999",
    "COMENTARIO INTERNO DO CLIENTE",
  ];

  const sampleHistorico = [
    {
      id: protocolUuid,
      pesquisa: "70000000-0000-4000-8000-000000000001",
      data: "2027-01-05",
      tipo: "presencial",
      cliente: secretMarkers[0],
      documento: secretMarkers[1],
      vendedor: secretMarkers[2],
      nota: secretMarkers[3],
      observacao: secretMarkers[4],
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: "Lavras",
      produto: "Cimento CP II 50kg",
      marca: "Votoran",
      concorrente: "Distribuidora Alfa",
      modalidade: "CIF",
      frete: "Granel",
      preco: 35.4,
      peso: 1,
    },
  ];
  const sampleMedias = [
    {
      nivel: "Região",
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: null,
      produto: "Cimento CP II 50kg",
      marca: "Votoran",
      modalidade: "CIF",
      quantidade: 1,
      volume: 1,
      media: 35.4,
    },
    {
      nivel: "Cidade",
      regiao: "Regiao Sul",
      uf: "MG",
      cidade: "Lavras",
      produto: "Cimento CP II 50kg",
      marca: "Votoran",
      modalidade: "CIF",
      quantidade: 1,
      volume: 1,
      media: 35.4,
    },
  ];

  const profile = {
    user: "comercial-5",
    authId: "00000000-0000-0000-0000-000000000094",
    name: "Exportador Comercial",
    administrator: false,
    role: "Comercial",
    permissions: { comercial: true },
  };
  const { base, fetch } = await createCommercialApp(t, {
    profile,
    onRpc: async (name, body) => {
      if (name === "cimento_comercial" && body.p_acao === "consulta") {
        return { historico: sampleHistorico, medias: sampleMedias };
      }
      throw new Error(`RPC inesperada: ${name}`);
    },
  });

  const headers = { Authorization: "Bearer jwt-comercial", "Content-Type": "application/json" };

  // 1) Resposta da API em modo 'fabrica' não contém nenhum marcador de cliente
  const fabRes = await fetch(`${base}/api/v1/comercial/exportacao`, {
    method: "POST",
    headers,
    body: JSON.stringify({ modo: "fabrica", filters: {} }),
  });
  assert.equal(fabRes.status, 200);
  const fabText = await fabRes.text();
  const fabJson = JSON.parse(fabText);
  assert.equal(fabJson.data.anonimizado, true);
  assert.equal(fabJson.data.amostras.length, 1);
  for (const marker of secretMarkers) {
    assert.equal(fabText.includes(marker), false, `Vazamento na API Fábrica: ${marker}`);
  }

  // 2) Planilha Excel (.xls) e CSV gerados no modo 'fabrica' também têm zero vazamento
  const factoryBundle = regras.buildCommercialFactoryExport(fabJson.data);
  const factoryXls = exportacao.buildExcelWorkbookHtml(factoryBundle.sheets);
  assert.ok(factoryXls.includes("Regiao Sul"));
  assert.ok(factoryXls.includes("Votoran"));
  assert.ok(factoryBundle.csv.startsWith("\uFEFF"));
  for (const marker of secretMarkers) {
    assert.equal(factoryXls.includes(marker), false, `Vazamento no Excel Fábrica: ${marker}`);
    assert.equal(factoryBundle.csv.includes(marker), false, `Vazamento no CSV Fábrica: ${marker}`);
  }

  // 3) Versão Interna (Auditoria) contém todos os campos nominais para conferência
  const intRes = await fetch(`${base}/api/v1/comercial/exportacao`, {
    method: "POST",
    headers,
    body: JSON.stringify({ modo: "interna", filters: {} }),
  });
  assert.equal(intRes.status, 200);
  const intJson = await intRes.json();
  const internalBundle = regras.buildCommercialInternalExport(intJson.data);
  const internalXls = exportacao.buildExcelWorkbookHtml(internalBundle.sheets);
  for (const marker of secretMarkers) {
    assert.equal(internalXls.includes(marker), true, `Faltou na Interna Excel: ${marker}`);
    assert.equal(internalBundle.csv.includes(marker), true, `Faltou na Interna CSV: ${marker}`);
  }
});

test("otimização de fluxo: proxy CNPJ no Express, busca sob demanda em pedidos e comercial sem cimento_api_load", async (t) => {
  const rpcCalls = [];
  const profile = {
    user: "admin-1",
    authId: "00000000-0000-0000-0000-000000000001",
    name: "Admin",
    administrator: true,
    role: "Administrador",
    permissions: {},
  };
  const app = createApp(
    {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    },
    async (url, options) => {
      if (url === "https://brasilapi.com.br/api/cnpj/v1/11222333000181") {
        return Response.json({
          cnpj: "11222333000181",
          razao_social: "CIMENTO BRASILAPI LTDA",
          logradouro: "AV CENTRAL",
          numero: "100",
          municipio: "LAVRAS",
          uf: "MG",
        });
      }
      if (url === "https://brasilapi.com.br/api/cnpj/v1/00000000000000") {
        return Response.json({ message: "not found" }, { status: 404 });
      }
      if (url.endsWith("/auth/v1/user")) {
        return Response.json({ id: profile.authId, email: "admin@admin" });
      }
      if (url.includes("/rest/v1/rpc/")) {
        const name = url.split("/rest/v1/rpc/")[1];
        const body = JSON.parse(options.body || "{}");
        rpcCalls.push({ name, body });
        if (name === "cimento_api_load") {
          throw new Error("Não deve chamar cimento_api_load quando catalogo retorna perfil");
        }
        if (name === "cimento_comercial" && body.p_acao === "catalogo") {
          return Response.json({
            perfil: profile,
            revisao: 18,
            clientes: [],
            cidades: [],
            vendedores: [],
            produtos: [],
            marcas: [],
            concorrentes: [],
            regioes: [],
            carteiras: [],
            pracas: [],
          });
        }
        if (name === "cimento_comercial" && body.p_acao === "consulta") {
          return Response.json({ historico: [], medias: [] });
        }
        if (name === "cimento_ler_modulo") {
          return Response.json({
            revision: 18,
            profile,
            state: { customers: [{ document: "11222333000181", name: "Cliente Busca" }] },
          });
        }
      }
      throw new Error(`Chamada inesperada: ${url}`);
    },
  );
  const { base, fetch } = await startHttp(t, app);
  const headers = { Authorization: "Bearer jwt-admin", "Content-Type": "application/json" };

  // 1) Proxy CNPJ no Express funciona sem CORS no navegador
  const badCnpj = await fetch(`${base}/api/v1/clientes/cnpj/123`, { headers });
  assert.equal(badCnpj.status, 422);

  const missingCnpj = await fetch(`${base}/api/v1/clientes/cnpj/00000000000000`, { headers });
  assert.equal(missingCnpj.status, 404);

  const okCnpj = await fetch(`${base}/api/v1/clientes/cnpj/11222333000181`, { headers });
  assert.equal(okCnpj.status, 200);
  const okCnpjJson = await okCnpj.json();
  assert.equal(okCnpjJson.data.name, "CIMENTO BRASILAPI LTDA");
  assert.equal(okCnpjJson.data.city, "LAVRAS");

  // 2) Comercial usa catalogo.perfil sem chamar cimento_api_load
  const comRes = await fetch(`${base}/api/v1/comercial/consulta`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
  assert.equal(comRes.status, 200);
  assert.equal((await comRes.json()).data.revision, 18);
  assert.equal(
    rpcCalls.some((c) => c.name === "cimento_api_load"),
    false,
  );

  // 3) Busca de clientes sob demanda em pedidos
  const custRes = await fetch(`${base}/api/v1/pedidos/clientes`, {
    method: "POST",
    headers,
    body: JSON.stringify({ search: "Cliente" }),
  });
  assert.equal(custRes.status, 200);
  assert.equal((await custRes.json()).data.customers.length, 1);
});
