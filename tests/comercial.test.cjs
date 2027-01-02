const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createApp } = require("../backend/app.js");
const { startHttp } = require("./helpers/http.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

const clientUuid = "10000000-0000-4000-8000-000000000001";
const cityUuid = "20000000-0000-4000-8000-000000000002";
const sellerUuid = "30000000-0000-4000-8000-000000000003";
const protocolUuid = "40000000-0000-4000-8000-000000000004";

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
      if (name === "cimento_api_load") {
        return { revision: 1, profile, state: { usersConfig: [profile] } };
      }
      throw new Error("Não deveria consultar catálogo comercial");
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
