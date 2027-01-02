const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startApi } = require("./helpers/http.cjs");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

const syntheticPublic = ["sb", "publishable", "pg", "api", "41"].join("_");

// O Express despacha cada RPC sob o papel authenticated do PostgreSQL local.
async function createRealPostgresApiHarness(t, db, tokenDirectory) {
  const allowedRpcDefinitions = {
    cimento_api_health: () => ({
      sql: "select public.cimento_api_health() as result",
      values: [],
    }),
    cimento_api_load: (body) => ({
      sql: "select public.cimento_api_load($1) as result",
      values: [body?.p_known_revision ?? null],
    }),
    cimento_listar_entregas: (body) => ({
      sql: "select public.cimento_listar_entregas($1,$2,$3,$4) as result",
      values: [body.p_inicio, body.p_fim, body.p_status, body.p_offset],
    }),
    cimento_atualizar_entrega: (body) => ({
      sql: "select public.cimento_atualizar_entrega($1,$2,$3,$4,$5) as result",
      values: [body.p_expected_revision, body.p_idempotency_key, body.p_id, body.p_campo, body.p_valor],
    }),
    cimento_movimentar_recebivel: (body) => ({
      sql: "select public.cimento_movimentar_recebivel($1,$2,$3,$4,$5,$6,$7) as result",
      values: [
        body.p_expected_revision,
        body.p_idempotency_key,
        body.p_acao,
        body.p_id,
        body.p_valor,
        body.p_data,
        body.p_conta,
      ],
    }),
    cimento_api_save: (body) => ({
      sql: "select public.cimento_api_save($1, $2::jsonb, $3) as result",
      values: [
        body?.p_expected_revision ?? null,
        JSON.stringify(body?.p_changes ?? {}),
        body?.p_idempotency_key ?? null,
      ],
    }),
    cimento_save_profiles: (body) => ({
      sql: "select public.cimento_save_profiles($1::jsonb, $2) as result",
      values: [JSON.stringify(body?.p_profiles ?? []), body?.p_expected_revision ?? null],
    }),
    cimento_ler_modulo: (body) => ({
      sql: "select public.cimento_ler_modulo($1,$2,$3,$4,$5) as result",
      values: [body.p_chaves, body.p_inicio, body.p_tamanho, body.p_dia, body.p_busca],
    }),
    cimento_api_query: (body) => ({
      sql: "select public.cimento_api_query($1, $2::jsonb) as result",
      values: [body?.p_resource ?? "", JSON.stringify(body?.p_filters ?? {})],
    }),
  };

  async function upstreamFetch(url, options = {}) {
    const parsed = new URL(url);
    const authHeader = options.headers?.Authorization || options.headers?.authorization || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const userRecord = tokenDirectory.get(token) || null;

    if (parsed.pathname === "/auth/v1/user") {
      if (!userRecord) {
        return Response.json({ message: "Invalid JWT" }, { status: 401 });
      }
      return Response.json({ id: userRecord.id, email: userRecord.email }, { status: 200 });
    }

    const rpcMatch = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(parsed.pathname);
    assert.ok(rpcMatch, `Rota upstream inesperada: ${parsed.pathname}`);
    const rpcName = rpcMatch[1];
    const builder = allowedRpcDefinitions[rpcName];
    assert.ok(builder, `RPC não permitida no harness: ${rpcName}`);
    assert.ok(userRecord, "Token não autenticado não deveria alcançar o PostgREST");

    const body = options.body ? JSON.parse(options.body) : {};
    const { sql, values } = builder(body);

    const client = await db.connect(`cimento-api-${rpcName}`);
    try {
      await client.query("begin");
      await client.query("set local role authenticated");
      await client.query("select set_config('request.jwt.claim.sub', $1, true)", [userRecord.id]);
      const queryResult = await client.query(sql, values);
      await client.query("commit");
      return Response.json(queryResult.rows[0].result, { status: 200 });
    } catch (pgError) {
      await client.query("rollback").catch(() => {});
      const status = pgError.code === "42501" ? 403 : 400;
      return Response.json(
        {
          code: pgError.code || "P0001",
          message: pgError.message,
        },
        { status },
      );
    } finally {
      await client.end();
    }
  }

  const handler = await startApi(
    t,
    {
      SUPABASE_URL: "https://postgres.example.test",
      SUPABASE_PUBLISHABLE_KEY: syntheticPublic,
    },
    upstreamFetch,
  );

  async function callApi(pathAndQuery, { method = "GET", token = "", body, headers = {} } = {}) {
    const reqHeaders = {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    };
    const response = await handler(
      new Request(`https://api.example.test${pathAndQuery}`, {
        method,
        headers: reqHeaders,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const json = response.status === 204 ? null : await response.json();
    return { status: response.status, headers: response.headers, body: json };
  }

  return { handler, callApi };
}

test(
  "Etapa 4.1: Camada de API integrada ao PostgreSQL 17 isolado (cimento_core, Auth/RBAC/RLS, concorrência e paridade)",
  { timeout: 180000 },
  async (t) => {
    const baseApp = await loadApplication();
    const initialState = {
      ...structuredClone(baseApp.state),
      stock: [
        {
          id: "cp-ii-50",
          product: "Cimento CP II 50kg",
          factory: "Nacional",
          batch: "L-100",
          qty: 200,
          min: 50,
          locations: { Divinopolis: 200, Arcos: 0 },
        },
        {
          id: "cp-v-40",
          product: "Cimento CP V 40kg",
          factory: "Votorantim",
          batch: "L-200",
          qty: 80,
          min: 100,
          locations: { Divinopolis: 0, Arcos: 80 },
        },
      ],
      stockEntries: [
        {
          id: "ENT-INI-1",
          productId: "cp-ii-50",
          product: "Cimento CP II 50kg",
          date: "2026-12-01",
          quantity: 200,
          location: "Divinopolis",
          invoice: "1001",
          supplier: "Nacional",
          allocations: [],
        },
        {
          id: "ENT-INI-2",
          productId: "cp-v-40",
          product: "Cimento CP V 40kg",
          date: "2026-12-01",
          quantity: 80,
          location: "Arcos",
          invoice: "1002",
          supplier: "Votorantim",
          allocations: [],
        },
      ],
      customers: [
        {
          document: "12345678000199",
          name: "CONSTRUTORA HORIZONTE LTDA",
          city: "Lavras",
          uf: "MG",
          address: "Av. Norte, 100, Lavras / MG",
          phone: "35999990000",
          salesperson: "Edmilson",
          payment: "Boleto",
          paymentTerm: "28",
          lastPrices: { "cp-ii-50": 37.5 },
        },
      ],
      freightRates: [
        { id: "fr-lavras-ent", type: "entrega", city: "Lavras", value: 3.1 },
        { id: "fr-lavras-ret", type: "retorno", city: "Lavras", value: 2.4 },
      ],
      drivers: ["Marcos"],
    };

    const db = await startPostgres(initialState);
    t.after(() => db.stop());

    // Espelha o ambiente hospedado: cimento_api não possui acesso direto a auth.uid()
    await db.admin.query("revoke all on function auth.uid() from public, cimento_api");

    const tokens = new Map();
    const actors = [
      ["tok-admin", "00000000-0000-0000-0000-000000000401", "Gestão", {}, true, true],
      [
        "tok-clientes",
        "00000000-0000-0000-0000-000000000402",
        "Comercial",
        { clientes: true },
        true,
        true,
      ],
      ["tok-pedidos", "00000000-0000-0000-0000-000000000403", "Vendas", { pedidos: true }, true, true],
      [
        "tok-financeiro",
        "00000000-0000-0000-0000-000000000404",
        "Financeiro",
        { financeiro: true },
        true,
        true,
      ],
      ["tok-fretes", "00000000-0000-0000-0000-000000000405", "Logística", { fretes: true }, true, true],
      [
        "tok-config",
        "00000000-0000-0000-0000-000000000406",
        "Operação",
        { configuracoes: true },
        true,
        true,
      ],
      ["tok-leitor", "00000000-0000-0000-0000-000000000407", "Painel", { dashboard: true }, true, true],
      ["tok-inativo", "00000000-0000-0000-0000-000000000408", "Vendas", { pedidos: true }, false, true],
      ["tok-sem-perm", "00000000-0000-0000-0000-000000000409", "Novo", {}, true, true],
      ["tok-sem-vinculo", "00000000-0000-0000-0000-000000000410", "Externo", {}, true, false],
    ];

    for (const [token, id, role, perms, active, registerMember] of actors) {
      const email = `${token}@example.test`;
      await db.admin.query("insert into auth.users values ($1, $2)", [id, email]);
      tokens.set(token, { id, email });
      if (registerMember) {
        await db.admin.query("select public.cimento_register_member($1, $2, $3, $4, $5)", [
          id,
          email,
          `Usuário ${token}`,
          role,
          perms,
        ]);
        if (!active) {
          await db.admin.query("update cimento_app.members set active = false where auth_id = $1", [id]);
        }
      }
    }

    const api = await createRealPostgresApiHarness(t, db, tokens);

    await t.test(
      "autenticação JWT (401) e RBAC/RLS granular (403) ponta a ponta em todos os endpoints",
      async () => {
        // Sem token ou token inválido -> 401
        assert.equal((await api.callApi("/v1/health")).status, 401);
        assert.equal((await api.callApi("/v1/workspace", { token: "token-falso" })).status, 401);

        // Sem vínculo, inativo e sem permissões -> 403 FORBIDDEN (42501)
        for (const blockedToken of ["tok-sem-vinculo", "tok-inativo", "tok-sem-perm"]) {
          const res = await api.callApi("/v1/workspace", { token: blockedToken });
          assert.equal(res.status, 403, blockedToken);
          assert.equal(res.body.ok, false);
          assert.equal(res.body.error.code, "FORBIDDEN");
          assert.equal(res.body.error.sqlState, "42501");
        }

        // Leitor autenticado lê /v1/health e /v1/workspace de cimento_core, mas recebe 403 ao gravar
        const health = await api.callApi("/v1/health", { token: "tok-leitor" });
        assert.equal(health.status, 200);
        assert.equal(health.body.data.schema, "cimento_core");

        const loaded = await api.callApi("/v1/workspace", { token: "tok-leitor" });
        assert.equal(loaded.status, 200);
        assert.equal(loaded.body.data.schema, "cimento_core");
        assert.equal(loaded.body.data.state.usersConfig.length, 1);
        assert.equal(loaded.body.data.state.customers, undefined);
        for (const url of [
          "/v1/modulo?key=financePage",
          "/v1/modulo?key=financialAccounts",
          "/v1/financeiro/recebiveis-resumo",
          "/v1/relatorios/pedidos",
        ]) {
          assert.equal((await api.callApi(url, { token: "tok-leitor" })).status, 403, url);
        }
        const reader = await api.callApi("/v1/dashboard/consulta", {
          method: "POST",
          token: "tok-leitor",
          body: { day: "2026-12-09" },
        });
        assert.equal(reader.status, 200, JSON.stringify(reader.body.error));
        const denied = await api.callApi("/v1/financeiro/consulta", {
          method: "POST",
          token: "tok-leitor",
          body: { keys: ["dashboard"] },
        });
        assert.equal(denied.status, 403);
        for (const view of [
          "clientes",
          "financeiro",
          "pedidos",
          "estoque",
          "produtos",
          "logistica",
          "relatorios",
          "configuracoes",
          "fretes",
          "notas",
        ]) {
          const page = await api.callApi("/v1/" + view + "/consulta", {
            method: "POST",
            token: "tok-admin",
            body: {},
          });
          assert.equal(page.status, 200, view + JSON.stringify(page.body.error));
          assert.equal(page.body.data.revision, loaded.body.data.revision);
        }
        const rev = loaded.body.data.revision;

        const readerDenied = await api.callApi("/v1/workspace/mutations", {
          method: "POST",
          token: "tok-leitor",
          body: { expectedRevision: rev, changes: { customers: [] } },
        });
        assert.equal(readerDenied.status, 403);

        // Escopos cruzados negados por RBAC/RLS com 403
        for (const [token, deniedChanges] of [
          ["tok-clientes", { orders: [] }],
          ["tok-clientes", { freightRates: [] }],
          ["tok-pedidos", { freightRates: [] }],
          ["tok-pedidos", { stockLockDate: "2026-12-15" }],
          ["tok-financeiro", { stockLockDate: "2026-12-15" }],
          ["tok-financeiro", { drivers: ["Marcos"] }],
          ["tok-fretes", { customers: [] }],
        ]) {
          const denied = await api.callApi("/v1/workspace/mutations", {
            method: "POST",
            token,
            body: { expectedRevision: rev, changes: deniedChanges },
          });
          assert.equal(denied.status, 403, `${token} -> ${Object.keys(deniedChanges)[0]}`);
        }

        // Não-administrador com configuracoes: true é bloqueado em PUT /v1/profiles (403)
        const nonAdminProfiles = await api.callApi("/v1/profiles", {
          method: "PUT",
          token: "tok-config",
          body: {
            expectedRevision: rev,
            profiles: [{ user: tokens.get("tok-config").id, role: "Administrador" }],
          },
        });
        assert.equal(nonAdminProfiles.status, 403);

        // Administrador atualiza perfil via PUT /v1/profiles e sofre bloqueio 422 ao tentar se rebaixar
        const adminUpdate = await api.callApi("/v1/profiles", {
          method: "PUT",
          token: "tok-admin",
          body: {
            expectedRevision: rev,
            profiles: [
              {
                user: tokens.get("tok-leitor").id,
                name: "Painel Atualizado",
                role: "Painel",
                permissions: { dashboard: true, relatorios: true },
              },
            ],
          },
        });
        assert.equal(adminUpdate.status, 200);
        assert.equal(adminUpdate.body.data.revision, rev + 1);

        const selfDemote = await api.callApi("/v1/profiles", {
          method: "PUT",
          token: "tok-admin",
          body: {
            expectedRevision: adminUpdate.body.data.revision,
            profiles: [
              {
                user: tokens.get("tok-admin").id,
                role: "Usuario",
                permissions: { dashboard: true },
              },
            ],
          },
        });
        assert.equal(selfDemote.status, 422);
      },
    );

    await t.test(
      "persistência relacional em cimento_core, delta incremental e paridade 100% com regras e relatórios da main",
      async () => {
        // Simula o ciclo completo da aplicação frontend sobre a API padronizada
        const initialLoad = await api.callApi("/v1/workspace", { token: "tok-admin" });
        assert.equal(initialLoad.status, 200);
        let revision = initialLoad.body.data.revision;

        const browser = await loadApplication();
        Object.assign(browser.state, structuredClone(initialLoad.body.data.state));
        const { initializeLocalState } = await browser.load("../tests/helpers/estado-legado.mjs");
        initializeLocalState();

        const { captureChanges, buildWritePayload } = await browser.load("shared/change-set.js");
        const { upsertCustomer } = await browser.load("clientes/cadastro.js");
        const { buildStandardOrderItems, nextOrderId } = await browser.load("pedidos/regras.js");
        const { postPreparedOrder } = await browser.load("pedidos/emissao.js");
        const { calculateStockBalances } = await browser.load("estoque/saldos.js");
        const reports = await browser.load("relatorios/consultas.js");

        let baseline = Object.fromEntries(
          Object.entries(browser.state).map(([k, v]) => [k, JSON.stringify(v)]),
        );

        async function flushThroughApi(actorToken) {
          const { changes, serialized } = captureChanges(browser.state, baseline);
          const writePayload = buildWritePayload(changes, baseline, { keyed: true });
          const customerOnly = Object.keys(writePayload).length === 1 && writePayload.customers?.upserts;
          const res = await api.callApi(
            customerOnly ? "/v1/clientes/salvar" : "/v1/workspace/mutations",
            {
              method: "POST",
              token: actorToken,
              headers: { "Idempotency-Key": "test-flow-" + revision },
              body: customerOnly
                ? { expectedRevision: revision, records: writePayload.customers.upserts }
                : { expectedRevision: revision, changes: writePayload },
            },
          );
          assert.equal(res.status, 200, JSON.stringify(res.body));
          revision = res.body.data.revision;
          Object.assign(baseline, serialized);
          return res.body.data;
        }

        // 1. Perfil clientes cadastra novo cliente com cidade nova e histórico de preços
        const newCustomer = upsertCustomer({
          document: "98.765.432/0001-10",
          name: "Depósito São João",
          city: "Divinópolis",
          uf: "MG",
          address: "Rua Goiás, 500, Divinópolis / MG",
          phone: "3732221111",
          salesperson: "Edson",
          payment: "Pix",
          paymentTerm: "14/28",
          lastPrices: { "cp-ii-50": 39.0 },
        });
        await flushThroughApi("tok-clientes");

        // Verifica gravação relacional normalizada em cimento_core.clientes e cliente_ultimos_precos
        const dbCustomer = (
          await db.admin.query(
            "select c.id, c.documento, c.nome, cp.ultimo_preco from cimento_core.clientes c join cimento_core.cliente_ultimos_precos cp on cp.cliente_id = c.id where c.documento = '98765432000110'",
          )
        ).rows[0];
        assert.ok(dbCustomer);
        assert.equal(dbCustomer.nome, newCustomer.name);
        assert.equal(Number(dbCustomer.ultimo_preco), 39);

        // 2. Perfil pedidos emite pedido multi-item entregue (baixa estoque) + pedido em Lavras
        const prod1 = browser.state.stock.find((p) => p.id === "cp-ii-50");
        const prod2 = browser.state.stock.find((p) => p.id === "cp-v-40");
        const multiItems = [
          ...buildStandardOrderItems(prod1, 20, 39, "Divinopolis"),
          {
            productId: prod2.id,
            product: prod2.product,
            qty: 10,
            price: 42,
            value: 420,
            stockLocation: "Arcos",
          },
        ];
        const order1Id = nextOrderId("PV");
        const order1 = {
          id: order1Id,
          customerDoc: newCustomer.document,
          customer: newCustomer.name,
          address: newCustomer.address,
          phone: newCustomer.phone,
          productId: prod1.id,
          product: `${prod1.product} 20 / ${prod2.product} 10`,
          qty: 30,
          price: 40,
          value: 20 * 39 + 10 * 42,
          date: "2026-12-15",
          payment: "Pix",
          paymentTerm: "14/28",
          salesperson: "Edson",
          freightType: "entrega",
          pickupOrder: false,
          status: "Aberto",
          deliveryStatus: "Pedido",
          stockPosted: false,
          stockLocation: "Divinopolis",
          directLoad: false,
          items: multiItems,
          sellerUser: "u-pedidos",
          sellerName: "Vendedor",
          sellerRole: "Vendas",
        };
        postPreparedOrder(order1, {
          product: prod1,
          stockQtyBeforeOrder: prod1.locations.Divinopolis,
        });
        // Confirma entrega do pedido (regra da main: deliveryStatus = Entregue + stockPosted = true)
        order1.deliveryStatus = "Entregue";
        order1.stockPosted = true;

        // Segundo pedido em Lavras para validar frete e média ponderada
        const lavrasCustomer = browser.state.customers.find((c) => c.document === "12345678000199");
        const order2Id = nextOrderId("PV");
        const order2Items = buildStandardOrderItems(prod1, 15, 38, "Divinopolis");
        const order2 = {
          id: order2Id,
          customerDoc: lavrasCustomer.document,
          customer: lavrasCustomer.name,
          address: lavrasCustomer.address,
          phone: lavrasCustomer.phone,
          productId: prod1.id,
          product: prod1.product,
          qty: 15,
          price: 38,
          value: 15 * 38,
          date: "2026-12-15",
          payment: "Boleto",
          paymentTerm: "28",
          salesperson: "Edmilson",
          freightType: "entrega",
          pickupOrder: false,
          status: "Aberto",
          deliveryStatus: "Pedido",
          stockPosted: false,
          stockLocation: "Divinopolis",
          directLoad: false,
          items: order2Items,
        };
        postPreparedOrder(order2, {
          product: prod1,
          stockQtyBeforeOrder: prod1.locations.Divinopolis,
        });
        await flushThroughApi("tok-pedidos");

        // 3. Perfil financeiro registra baixa da primeira parcela de order1 (atualiza receivables + financialAccounts)
        const firstInstallment = browser.state.receivables.find(
          (r) => r.origin === order1Id && r.installment === "1/2",
        );
        assert.ok(firstInstallment);
        const revBeforeFinance = revision;
        const payment = {
          method: "POST",
          token: "tok-financeiro",
          headers: { "Idempotency-Key": "test-receber-" + revision },
          body: {
            expectedRevision: revision,
            id: firstInstallment.id,
            amount: firstInstallment.value,
            accountId: browser.state.financialAccounts[0].id,
            paymentDate: "2026-12-15",
          },
        };
        const deniedPayment = await api.callApi("/v1/financeiro/receber", {
          ...payment,
          token: "tok-pedidos",
        });
        assert.equal(deniedPayment.status, 403);

        const paid = await api.callApi("/v1/financeiro/receber", payment);
        assert.equal(paid.status, 200, JSON.stringify(paid.body));
        const updated = paid.body.data;
        assert.equal(updated.receivable.paidValue, 600);
        assert.equal(updated.receivable.status, "Recebido");
        assert.equal(updated.account.balance, 600);
        assert.equal(updated.orderStatus, "Aberto");
        assert.equal(updated.revision, revision + 1);
        revision = updated.revision;
        const replay = await api.callApi("/v1/financeiro/receber", payment);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.data.idempotentReplay, true);
        assert.equal(replay.body.data.account.balance, 600);
        Object.assign(firstInstallment, updated.receivable);

        // 4. Consulta incremental (?knownRevision=) traz apenas as chaves alteradas na última revisão
        const unchangedCheck = await api.callApi(`/v1/workspace?knownRevision=${revision}`, {
          token: "tok-leitor",
        });
        assert.equal(unchangedCheck.status, 200);
        assert.equal(unchangedCheck.body.data.unchanged, true);

        const deltaLoad = await api.callApi(`/v1/workspace?knownRevision=${revBeforeFinance}`, {
          token: "tok-financeiro",
        });
        assert.equal(deltaLoad.status, 200);
        assert.equal(deltaLoad.body.data.partial, true);
        assert.ok(Array.isArray(deltaLoad.body.data.state.receivables));
        assert.ok(Array.isArray(deltaLoad.body.data.state.financialAccounts));
        assert.ok(Array.isArray(deltaLoad.body.data.state.orders));

        // 5. Carga completa a partir de cimento_core reconstrói 100% do estado sem perda de paridade
        const fullReload = await api.callApi("/v1/workspace", { token: "tok-admin" });
        assert.equal(fullReload.status, 200);
        const reloadedOrder1 = fullReload.body.data.state.orders.find((o) => o.id === order1Id);
        assert.ok(reloadedOrder1);
        assert.equal(reloadedOrder1.items.length, 2);
        assert.equal(reloadedOrder1.deliveryStatus, "Entregue");
        assert.equal(reloadedOrder1.stockPosted, true);
        assert.equal(reloadedOrder1.value, 1200);

        // 6. Oráculo de integridade relacional (20 domínios + saldos por unidade) permanece 100% íntegro
        const integrity = (
          await db.admin.query("select cimento_core.validar_integridade_migracao($1::jsonb) as report", [
            fullReload.body.data.state,
          ])
        ).rows[0].report;
        assert.equal(integrity.integridade_ok, true, JSON.stringify(integrity));
        assert.equal(integrity.contagens_ok, true);
        assert.equal(integrity.estoque_divergencias, 0);

        // 7. Endpoints analíticos/operacionais dedicados batem 100% com os cálculos JS da main
        const expectedBalances = calculateStockBalances();
        const apiStock = await api.callApi("/v1/estoque/saldos", {
          token: "tok-admin",
        });
        assert.equal(apiStock.status, 200);
        for (const [product, locs] of expectedBalances) {
          for (const unit of ["Divinopolis", "Arcos"]) {
            const row = apiStock.body.data.items.find(
              (r) => r.codigo_legado === product.id && r.unidade_codigo === unit,
            );
            assert.ok(row, `${product.id}/${unit}`);
            assert.equal(Number(row.quantidade), locs[unit]);
          }
        }
        // Cimento CP II 50kg em Divinópolis: 200 iniciais - 20 entregues (order1) - 0 não entregues (order2) = 180
        const divCp2 = apiStock.body.data.items.find(
          (r) => r.codigo_legado === "cp-ii-50" && r.unidade_codigo === "Divinopolis",
        );
        assert.equal(Number(divCp2.quantidade), 180);
        // Cimento CP V 40kg em Arcos: 80 iniciais - 10 entregues (order1) = 70 (< min 100 -> abaixo_minimo: true)
        const arcCp5 = apiStock.body.data.items.find(
          (r) => r.codigo_legado === "cp-v-40" && r.unidade_codigo === "Arcos",
        );
        assert.equal(Number(arcCp5.quantidade), 70);
        assert.equal(arcCp5.abaixo_minimo, true);

        const jsOrdersReport = reports.projectReportOrders(browser.state.orders);
        const apiOrdersReport = await api.callApi("/v1/relatorios/pedidos", {
          token: "tok-admin",
        });
        assert.equal(apiOrdersReport.status, 200);
        assert.equal(apiOrdersReport.body.data.items.length, jsOrdersReport.length);

        const jsWeighted = reports.weightedAverageSummaryRows(
          reports.weightedAverageRows(browser.state.orders),
        );
        const apiWeighted = await api.callApi("/v1/relatorios/media-ponderada-vendas?cidade=Lavras", {
          token: "tok-admin",
        });
        assert.equal(apiWeighted.status, 200);
        assert.equal(apiWeighted.body.data.items.length, 1);
        const lavrasExpected = jsWeighted.find((r) => r.city.toLowerCase() === "lavras");
        assert.equal(
          Number(apiWeighted.body.data.items[0].media_ponderada),
          Number(lavrasExpected.average.toFixed(4)),
        );
        assert.equal(Number(apiWeighted.body.data.items[0].frete), lavrasExpected.freight);

        const apiReceivables = await api.callApi("/v1/financeiro/recebiveis-resumo?status=Aberto", {
          token: "tok-financeiro",
        });
        assert.equal(apiReceivables.status, 200);
        assert.equal(apiReceivables.body.data.items.length, 2);
      },
    );

    await t.test(
      "concorrência simultânea (409 REVISION_CONFLICT) e idempotência (Idempotency-Key) sob conexões paralelas",
      async () => {
        const current = await api.callApi("/v1/workspace", { token: "tok-config" });
        assert.equal(current.status, 200);
        const baseRevision = current.body.data.revision;

        // Duas requisições simultâneas com a mesma expectedRevision: exatamente 1 vence (200) e 1 recebe 409
        const [resA, resB] = await Promise.all([
          api.callApi("/v1/workspace/mutations", {
            method: "POST",
            token: "tok-config",
            headers: { "Idempotency-Key": "idem-concurrent-a" },
            body: {
              expectedRevision: baseRevision,
              changes: { drivers: ["Marcos", "Motorista Sessão A"] },
            },
          }),
          api.callApi("/v1/workspace/mutations", {
            method: "POST",
            token: "tok-config",
            headers: { "Idempotency-Key": "idem-concurrent-b" },
            body: {
              expectedRevision: baseRevision,
              changes: { drivers: ["Marcos", "Motorista Sessão B"] },
            },
          }),
        ]);

        const statuses = [resA.status, resB.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409]);

        const winner = resA.status === 200 ? resA : resB;
        const loser = resA.status === 409 ? resA : resB;
        const winnerKey = resA.status === 200 ? "idem-concurrent-a" : "idem-concurrent-b";
        const winnerDrivers =
          resA.status === 200 ? ["Marcos", "Motorista Sessão A"] : ["Marcos", "Motorista Sessão B"];

        assert.equal(winner.body.data.revision, baseRevision + 1);
        assert.equal(winner.body.data.idempotentReplay, false);
        assert.equal(loser.body.error.code, "REVISION_CONFLICT");
        assert.equal(loser.body.error.sqlState, "40001");

        // Replay de rede com a mesma Idempotency-Key e mesmo payload devolve 200 sem avançar revisão
        const replay = await api.callApi("/v1/workspace/mutations", {
          method: "POST",
          token: "tok-config",
          headers: { "Idempotency-Key": winnerKey },
          body: {
            expectedRevision: baseRevision,
            changes: { drivers: winnerDrivers },
          },
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.data.idempotentReplay, true);
        assert.equal(replay.body.data.revision, baseRevision + 1);

        // Reuso indevido da mesma Idempotency-Key com payload distinto é bloqueado com 409 DUPLICATE_CONFLICT
        const mismatchedReplay = await api.callApi("/v1/workspace/mutations", {
          method: "POST",
          token: "tok-config",
          headers: { "Idempotency-Key": winnerKey },
          body: {
            expectedRevision: baseRevision + 1,
            changes: { drivers: ["Outro Payload"] },
          },
        });
        assert.equal(mismatchedReplay.status, 409);
        assert.equal(mismatchedReplay.body.error.code, "DUPLICATE_CONFLICT");
        assert.equal(mismatchedReplay.body.error.sqlState, "23505");

        const reloaded = await api.callApi("/v1/workspace", { token: "tok-config" });
        assert.equal(reloaded.body.data.revision, baseRevision + 1);
        assert.deepEqual(reloaded.body.data.state.drivers, winnerDrivers);
      },
    );

    await t.test(
      "carga direta vinculada a NF-e, alocações 1:N, exclusão de pedido e tombstones mantêm integridade relacional em cimento_core",
      async () => {
        const snapshot = await api.callApi("/v1/workspace", { token: "tok-admin" });
        assert.equal(snapshot.status, 200);
        let revision = snapshot.body.data.revision;

        const browser = await loadApplication();
        Object.assign(browser.state, structuredClone(snapshot.body.data.state));
        const { initializeLocalState } = await browser.load("../tests/helpers/estado-legado.mjs");
        initializeLocalState();

        const { captureChanges, buildWritePayload } = await browser.load("shared/change-set.js");
        const { postPreparedOrder } = await browser.load("pedidos/emissao.js");
        const { deletePreparedOrder } = await browser.load("pedidos/edicao.js");
        const { nextOrderId } = await browser.load("pedidos/regras.js");

        let baseline = Object.fromEntries(
          Object.entries(browser.state).map(([k, v]) => [k, JSON.stringify(v)]),
        );

        // Registra nota fiscal XML e entrada sem unidade (pendente de distribuição em carga direta)
        browser.state.notes.unshift({
          number: "NF-9001",
          supplier: "Nacional",
          issue: "2026-12-15",
          ovNumber: "OV-77",
          factoryOrder: "OV-77",
          loadedBy: "Marcos",
          location: "Divinopolis",
          items: 1,
          status: "Importada",
          observation: "Carga direta fábrica",
          linkedOrderIds: [],
          linkedOrderId: "",
        });
        const directEntry = {
          id: "ENT-DIR-9001",
          productId: "cp-ii-50",
          product: "Cimento CP II 50kg",
          date: "2026-12-15",
          quantity: 120,
          location: "",
          invoice: "NF-9001",
          supplier: "Nacional",
          ovNumber: "OV-77",
          factoryOrder: "OV-77",
          loadedBy: "Marcos",
          distributionStarted: false,
          allocations: [],
        };
        browser.state.stockEntries.unshift(directEntry);

        const customer = browser.state.customers[0];
        const prod = browser.state.stock.find((p) => p.id === "cp-ii-50");
        const directOrderId = nextOrderId("PVN");
        const directOrder = {
          id: directOrderId,
          customerDoc: customer.document,
          customer: customer.name,
          address: customer.address,
          phone: customer.phone,
          productId: prod.id,
          product: prod.product,
          qty: 120,
          price: 36.5,
          value: 120 * 36.5,
          date: "2026-12-15",
          payment: "Boleto",
          paymentTerm: "28",
          salesperson: "Edmilson",
          freightType: "entrega",
          pickupOrder: false,
          status: "Aberto",
          deliveryStatus: "Entregue",
          stockPosted: true,
          driver: "Marcos",
          deliveryForecast: "2026-12-15",
          stockLocation: "Divinopolis",
          directLoad: true,
          sourceEntryId: directEntry.id,
          sourceInvoice: "NF-9001",
          sourceFactoryOrder: "OV-77",
          distributionPending: false,
          distributionComplete: true,
          items: [
            {
              productId: prod.id,
              product: prod.product,
              qty: 120,
              price: 36.5,
              value: 4380,
              stockLocation: "Divinopolis",
              sourceEntryId: directEntry.id,
              sourceInvoice: "NF-9001",
              sourceFactoryOrder: "OV-77",
            },
          ],
        };
        postPreparedOrder(directOrder, {
          product: prod,
          stockQtyBeforeOrder: prod.locations.Divinopolis,
          sourceEntry: directEntry,
        });

        // Exclui o pedido aberto sem baixa financeira (PV-02) registrando motivo em deletedOrders
        const openOrder = browser.state.orders.find(
          (o) => !o.directLoad && o.deliveryStatus === "Pedido",
        );
        assert.ok(openOrder);
        const delResult = deletePreparedOrder(
          openOrder.id,
          "Cancelamento solicitado pelo cliente",
          "Gestora",
        );
        assert.equal(delResult.ok, true);

        const { changes } = captureChanges(browser.state, baseline);
        const saveRes = await api.callApi("/v1/workspace/mutations", {
          method: "POST",
          token: "tok-pedidos",
          body: {
            expectedRevision: revision,
            changes: buildWritePayload(changes, baseline),
          },
        });
        assert.equal(saveRes.status, 200);

        // Verifica vínculos relacionais em cimento_core (nota_fiscal_pedidos, alocacoes_entrada e pedidos_excluidos)
        const linkedCount = Number(
          (
            await db.admin.query(
              "select count(*) from cimento_core.nota_fiscal_pedidos nfp join cimento_core.notas_fiscais nf on nf.id = nfp.nota_fiscal_id join cimento_core.pedidos p on p.id = nfp.pedido_id where nf.numero = 'NF-9001' and p.codigo = $1",
              [directOrderId],
            )
          ).rows[0].count,
        );
        assert.equal(linkedCount, 1);

        const allocRow = (
          await db.admin.query(
            "select ae.tipo, ae.quantidade, ae.pedido_codigo from cimento_core.alocacoes_entrada ae join cimento_core.entradas_estoque ee on ee.id = ae.entrada_estoque_id where ee.codigo_legado = 'ENT-DIR-9001'",
          )
        ).rows[0];
        assert.equal(allocRow.tipo, "order");
        assert.equal(Number(allocRow.quantidade), 120);
        assert.equal(allocRow.pedido_codigo, directOrderId);

        // Carga direta NÃO baixa o estoque físico do galpão (permanece 180 em Divinópolis)
        const stockAfterDirect = await api.callApi("/v1/estoque/saldos?unidade=Divinopolis", {
          token: "tok-leitor",
        });
        const cp2After = stockAfterDirect.body.data.items.find((r) => r.codigo_legado === "cp-ii-50");
        assert.equal(Number(cp2After.quantidade), 180);

        const deletedHistory = (
          await db.admin.query(
            "select codigo_pedido, motivo, excluido_por from cimento_core.pedidos_excluidos where codigo_pedido = $1",
            [openOrder.id],
          )
        ).rows[0];
        assert.equal(deletedHistory.motivo, "Cancelamento solicitado pelo cliente");
        assert.equal(deletedHistory.excluido_por, "Usuário tok-pedidos");

        // Integridade relacional pós-operações permanece 100% aprovada
        const finalIntegrity = (
          await db.admin.query("select cimento_core.validar_integridade_migracao($1::jsonb) as report", [
            (await api.callApi("/v1/workspace", { token: "tok-admin" })).body.data.state,
          ])
        ).rows[0].report;
        assert.equal(finalIntegrity.integridade_ok, true, JSON.stringify(finalIntegrity));
        assert.equal(finalIntegrity.contagens_ok, true);
        assert.equal(finalIntegrity.estoque_divergencias, 0);
      },
    );

    await t.test(
      "A API recusa totais, parcelas, baixas e exclusões inconsistentes sem avançar a revisão",
      async () => {
        const token = "tok-admin";
        const load = async () => (await api.callApi("/v1/workspace", { token })).body.data;
        const { state, revision } = await load();
        const pago = state.receivables.find((t) => t.paidValue > 0);
        assert.ok(pago);
        const pedido = state.orders.find((o) => o.id === pago.origin);
        const alterar = (campo) => state.orders.map((o) => (o === pedido ? { ...o, ...campo } : o));
        for (const changes of [
          { orders: alterar({ value: pedido.value + 1 }) },
          { orders: alterar({ paymentTerm: "15/30/45/60" }) },
          { orders: alterar({ stockPosted: false }) },
          { orders: state.orders.filter((o) => o !== pedido) },
          {
            receivables: state.receivables.map((t) =>
              t === pago ? { ...t, paidValue: t.value + 1 } : t,
            ),
          },
          {
            stockEntries: state.stockEntries.map((t) => ({
              ...t,
              allocations: [{ qty: t.quantity + 1 }],
            })),
          },
        ]) {
          const res = await api.callApi("/v1/workspace/mutations", {
            token,
            method: "POST",
            body: { expectedRevision: revision, changes },
          });
          assert.equal(res.status, 422, JSON.stringify(res.body));
        }
        assert.equal((await load()).revision, revision);
      },
    );
    await t.test(
      "Leitura por módulo e edições por chave preservam páginas vizinhas e recusam revisões antigas",
      async () => {
        const token = "tok-admin";
        const session = await api.callApi("/v1/modulo", { token });
        assert.equal(session.status, 200, JSON.stringify(session.body));
        assert.deepEqual(Object.keys(session.body.data.state), ["usersConfig"]);
        assert.equal((await api.callApi("/v1/modulo?key=orders&limit=501", { token })).status, 400);
        assert.equal((await api.callApi("/v1/modulo?key=orders", { token: "tok-inativo" })).status, 403);
        const first = await api.callApi("/v1/modulo?key=stockEntries&limit=1", { token });
        const second = await api.callApi("/v1/modulo?key=stockEntries&limit=1&offset=1", { token });
        assert.ok(first.body.data.more.includes("stockEntries"));
        const entry = first.body.data.state.stockEntries[0];
        const other = second.body.data.state.stockEntries[0];
        assert.notEqual(entry.id, other.id);
        const mutate = (observation, id) =>
          api.callApi("/v1/workspace/mutations", {
            token,
            method: "POST",
            headers: { "Idempotency-Key": id },
            body: {
              expectedRevision: first.body.data.revision,
              changes: { stockEntries: { upserts: [{ ...entry, observation }] } },
            },
          });
        const race = await Promise.all([
          mutate("A", "lote-entrada-001"),
          mutate("B", "lote-entrada-002"),
        ]);
        assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], JSON.stringify(race));
        const rows = (await api.callApi("/v1/modulo?key=stockEntries", { token })).body.data.state
          .stockEntries;
        assert.deepEqual(rows[1], other);
        assert.equal(rows[0].observation, race[0].status === 200 ? "A" : "B");
        const dash = (await api.callApi("/v1/modulo?key=dashboard&day=2026-12-01", { token })).body.data;
        const page = (await api.callApi("/v1/modulo?key=orderPage&limit=1", { token })).body.data;
        assert.equal(page.orderPage.ids.length, 1);
        assert.equal(page.state.orders[0].id, page.orderPage.ids[0]);
        assert.ok(page.state.receivables.every((t) => t.origin === page.state.orders[0].id));
        const prices = await api.callApi(
          "/v1/modulo?key=lastPrice&search=" +
            encodeURIComponent(JSON.stringify({ document: "123", product: "teste" })),
          { token },
        );
        assert.equal(prices.status, 200);
        assert.equal(dash.state.receivables, undefined);
        assert.equal(dash.dashboard.day, "2026-12-01");
        const finance = await api.callApi("/v1/modulo?key=financePage&limit=1", { token });
        assert.equal(finance.status, 200, JSON.stringify(finance.body));
        assert.equal(finance.body.data.finance.ids.length, 1);
        assert.ok(finance.body.data.finance.summary.count >= 1);
        const empty = await api.callApi(
          "/v1/modulo?key=financePage&search=" +
            encodeURIComponent(JSON.stringify({ cliente: "inexistente123" })),
          { token },
        );
        assert.equal(empty.body.data.finance.summary.count, 0);
        assert.equal(empty.body.data.state.receivables.length, 0);
      },
    );
    await t.test(
      "estorno pelo Express respeita o perfil, idempotência e a releitura no banco",
      async () => {
        const token = "tok-admin";
        const deliveryPage = () =>
          api.callApi("/v1/logistica/consulta", {
            token,
            method: "POST",
            body: { filters: { inicio: "2026-01-01", fim: "2027-12-31" } },
          });
        const rows = (await deliveryPage()).body.data;
        const order = rows.state.orders.find(
          (row) => !row.directLoad && row.deliveryStatus === "Entregue",
        );
        assert.ok(order);
        assert.ok(!("price" in order || "payment" in order));
        const deliver = (as) =>
          api.callApi("/v1/logistica/atualizar", {
            token: as,
            method: "POST",
            headers: { "Idempotency-Key": "entrega-api" },
            body: {
              expectedRevision: rows.revision,
              id: order.id,
              field: "deliveryStatus",
              value: "Pedido",
            },
          });
        assert.equal((await deliver("tok-clientes")).status, 403);
        const result = await deliver(token);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal((await deliver(token)).body.data.idempotentReplay, true);
        const confirmed = (await deliveryPage()).body.data;
        assert.equal(confirmed.revision, rows.revision + 1);
        assert.equal(confirmed.state.orders.find((row) => row.id === order.id).deliveryStatus, "Pedido");
      },
    );
  },
);
