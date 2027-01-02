const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

test(
  "concorrência real em PostgreSQL 17 isolado, com migrações e dados fictícios",
  { timeout: 120000 },
  async (t) => {
    const app = await loadApplication();
    const initial = structuredClone(app.state);
    const db = await startPostgres(initial);
    t.after(() => db.stop());
    const member = "00000000-0000-0000-0000-000000000001";
    const otherMember = "00000000-0000-0000-0000-000000000002";
    await db.admin.query("insert into auth.users values ($1,'teste@example.test')", [member]);
    await db.admin.query(
      "select public.cimento_register_member($1,'teste@example.test','Teste','Administrador','{}')",
      [member],
    );
    await db.admin.query("insert into auth.users values ($1,'outro@example.test')", [otherMember]);
    await db.admin.query(
      "select public.cimento_register_member($1,'outro@example.test','Outro teste','Administrador','{}')",
      [otherMember],
    );

    async function transaction(name = "cimento-writer", identity = member) {
      const client = await db.connect(name);
      await client.query("begin; set local role authenticated");
      await client.query("select set_config('request.jwt.claim.sub',$1,true)", [identity]);
      return client;
    }
    async function rpc(name, args = [], identity = member) {
      const client = await transaction("cimento-rpc", identity);
      try {
        const result = await client.query(
          `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as result`,
          args.map((value) => (Array.isArray(value) ? JSON.stringify(value) : value)),
        );
        await client.query("commit");
        return result.rows[0].result;
      } finally {
        await client.end();
      }
    }
    async function seed(overrides) {
      // A troca completa da massa entre cenários não é uma exclusão operacional.
      await db.admin.query("begin; set local cimento.importacao = 'on'");
      try {
        await db.admin.query("select cimento_core.aplicar_estado_relacional($1::jsonb)", [
          { ...structuredClone(initial), ...overrides, usersConfig: undefined },
        ]);
        await db.admin.query("commit");
      } catch (error) {
        await db.admin.query("rollback");
        throw error;
      }
    }
    async function prepared(identity = member) {
      const loaded = await rpc("cimento_load", [], identity);
      const browser = await loadApplication();
      Object.assign(browser.state, loaded.state);
      const baseline = Object.fromEntries(
        Object.entries(browser.state).map(([key, value]) => [key, JSON.stringify(value)]),
      );
      const patch = await browser.load("shared/change-set.js");
      return {
        ...browser,
        identity,
        revision: loaded.revision,
        payload: () =>
          patch.buildWritePayload(patch.captureChanges(browser.state, baseline).changes, baseline),
      };
    }
    async function compete(first, second) {
      assert.equal(first.revision, second.revision);
      const results = await Promise.allSettled(
        [first, second].map(async (browser) => {
          const client = await transaction("cimento-competition", browser.identity);
          try {
            const result = await client.query("select public.cimento_save($1,$2)", [
              browser.revision,
              browser.payload(),
            ]);
            await client.query("commit");
            return result;
          } finally {
            await client.end();
          }
        }),
      );
      assert.equal(
        results.filter((r) => r.status === "fulfilled").length,
        1,
        results.map((r) => r.reason?.message).join(" / "),
      );
      const rejected = results.find((r) => r.status === "rejected");
      assert.equal(rejected.reason.code, "40001");
      return rpc("cimento_load");
    }
    const stock = {
      id: "cimento",
      product: "Cimento",
      factory: "Teste",
      qty: 10,
      locations: { Divinopolis: 10, Arcos: 0 },
    };
    const entry = {
      id: "ENT-1",
      productId: "cimento",
      product: "Cimento",
      quantity: 10,
      location: "Divinopolis",
      date: "2026-12-01",
      invoice: "100",
      supplier: "Teste",
    };

    await t.test(
      "duas emissões com o mesmo número confirmam apenas um pedido e suas parcelas",
      async () => {
        await seed({ stock: [stock], stockEntries: [entry] });
        const browsers = await Promise.all([prepared(), prepared(otherMember)]);
        for (const browser of browsers) {
          const rules = await browser.load("pedidos/regras.js"),
            emission = await browser.load("pedidos/emissao.js");
          emission.postPreparedOrder(
            {
              id: rules.nextOrderId(),
              customer: "Cliente Teste",
              productId: "cimento",
              price: 10,
              deliveryStatus: "Pedido",
              stockPosted: false,
              date: "2026-12-01",
              qty: 2,
              value: 20,
              payment: "Pix",
              stockLocation: "Divinopolis",
              directLoad: false,
            },
            { product: browser.state.stock[0], stockQtyBeforeOrder: 10 },
          );
        }
        const result = await compete(...browsers);
        assert.equal(result.state.orders.length, 1);
        assert.equal(result.state.receivables.length, 1);
        assert.equal(result.state.stock[0].locations.Divinopolis, 10);
      },
    );
    await t.test(
      "duas entregas concorrentes não deixam estoque negativo nem gravações parciais",
      async () => {
        const order = (id) => ({
          id,
          date: "2026-12-01",
          deliveryStatus: "Pedido",
          stockPosted: false,
          stockLocation: "Divinopolis",
          customer: "Cliente Teste",
          qty: 8,
          price: 10,
          value: 80,
          payment: "Pix",
          items: [
            {
              productId: "cimento",
              product: "Cimento",
              qty: 8,
              price: 10,
              value: 80,
            },
          ],
        });
        await seed({
          stock: [stock],
          stockEntries: [entry],
          orders: [order("PV-01"), order("PV-02")],
          receivables: ["PV-01", "PV-02"].map((origin) => ({
            origin,
            id: origin + "-1",
            installment: "1/1",
            due: "2026-12-01",
            value: 80,
            paidValue: 0,
            status: "Aberto",
          })),
        });
        const browsers = await Promise.all([prepared(), prepared(otherMember)]);
        for (let i = 0; i < browsers.length; i++) {
          const logistics = await browsers[i].load("../tests/helpers/logistica-legado.mjs");
          assert.equal(logistics.transitionOrderStage(browsers[i].state.orders[i], "Entregue").ok, true);
        }
        const result = await compete(...browsers);
        assert.equal(result.state.stock[0].locations.Divinopolis, 2);
        assert.equal(result.state.orders.filter((order) => order.stockPosted).length, 1);
        assert.equal(result.state.movements.length, 1);
      },
    );
    await t.test(
      "duas baixas da mesma parcela não duplicam recebimento nem saldo da conta",
      async () => {
        await seed({
          receivables: [
            {
              id: "R-1",
              origin: "PV-1",
              value: 100,
              paidValue: 0,
              status: "Aberto",
            },
          ],
        });
        const loaded = await rpc("cimento_load");
        const results = await Promise.allSettled(
          [member, otherMember].map((identity) =>
            rpc(
              "cimento_movimentar_recebivel",
              [
                loaded.revision,
                "baixa-" + identity,
                "receber",
                "R-1",
                100,
                "2026-12-12",
                loaded.state.financialAccounts[0].id,
              ],
              identity,
            ),
          ),
        );
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        assert.equal(results.find((r) => r.status === "rejected").reason.code, "40001");
        const result = await rpc("cimento_load");
        assert.equal(result.state.receivables[0].paidValue, 100);
        assert.equal(result.state.financialAccounts[0].balance, 100);
        const undone = await rpc("cimento_movimentar_recebivel", [
          result.revision,
          "estorno-concorrencia",
          "estornar",
          "R-1",
        ]);
        assert.equal(undone.account.balance, 0);
      },
    );
    await t.test(
      "distribuições concorrentes da mesma nota não excedem a quantidade disponível",
      async () => {
        await seed({
          stock: [{ ...stock, qty: 100, locations: { Divinopolis: 100, Arcos: 0 } }],
          stockEntries: [{ ...entry, quantity: 100 }],
          notes: [{ number: "100", supplier: "Teste" }],
        });
        const browsers = await Promise.all([prepared(), prepared(otherMember)]);
        for (const browser of browsers) {
          const emission = await browser.load("pedidos/emissao.js");
          emission.postPreparedOrder(
            {
              id: "PVN-01",
              customer: "Cliente Teste",
              productId: "cimento",
              price: 10,
              payment: "Pix",
              date: "2026-12-01",
              directLoad: true,
              deliveryStatus: "Entregue",
              stockPosted: true,
              qty: 60,
              value: 600,
            },
            {
              product: browser.state.stock[0],
              sourceEntry: browser.state.stockEntries[0],
            },
          );
        }
        const result = await compete(...browsers);
        assert.equal(result.state.stockEntries[0].allocations.length, 1);
        assert.equal(result.state.stockEntries[0].allocations[0].qty, 60);
        assert.equal(result.state.orders.length, 1);
        assert.equal(result.state.receivables.length, 1);
      },
    );
    await t.test("leitura aguarda escritor e recebe dados e revisão da mesma transação", async () => {
      const base = await rpc("cimento_load");
      const writer = await transaction();
      const reader = await transaction("cimento-consistency-reader");
      try {
        await writer.query("select public.cimento_save($1,$2)", [
          base.revision,
          { stockLockDate: "2026-12-01" },
        ]);
        const loading = reader.query("select public.cimento_load() as result");
        let blocked = false;
        for (let i = 0; i < 100; i++) {
          const result = await db.admin.query(
            "select cardinality(pg_blocking_pids(pid)) > 0 as blocked from pg_stat_activity where application_name='cimento-consistency-reader'",
          );
          if (result.rows[0]?.blocked) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(blocked, true, "o leitor deve aguardar a trava de workspace");
        await writer.query("commit");
        const result = (await loading).rows[0].result;
        assert.equal(result.revision, base.revision + 1);
        assert.equal(result.state.stockLockDate, "2026-12-01");
        await reader.query("commit");
      } finally {
        await writer.end();
        await reader.end();
      }
    });
    await t.test("erro em uma coleção reverte todas as coleções e a revisão", async () => {
      const before = await rpc("cimento_load");
      await assert.rejects(
        rpc("cimento_save", [
          before.revision,
          {
            customers: [{ name: "Não persistir" }],
            orders: { length: 2, items: [] },
          },
        ]),
      );
      const after = await rpc("cimento_load");
      assert.equal(after.revision, before.revision);
      assert.deepEqual(after.state.customers, before.state.customers);
    });
    await t.test(
      "dois administradores não sobrescrevem alterações de acesso com revisão antiga",
      async () => {
        const before = await rpc("cimento_load");
        const results = await Promise.allSettled(
          [member, otherMember].map((identity, index) =>
            rpc(
              "cimento_save_profiles",
              [
                [
                  {
                    user: member,
                    name: `Alteração ${index}`,
                    role: "Administrador",
                    permissions: {},
                  },
                ],
                before.revision,
              ],
              identity,
            ),
          ),
        );
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        assert.equal(results.find((result) => result.status === "rejected").reason.code, "40001");
        const after = await rpc("cimento_load");
        assert.equal(after.revision, before.revision + 1);
        assert.match(
          after.state.usersConfig.find((profile) => profile.authId === member).name,
          /^Alteração [01]$/,
        );
      },
    );
    await t.test("acesso sem vínculo não pode consultar nem gravar dados", async () => {
      const unknown = "00000000-0000-0000-0000-000000000099";
      await assert.rejects(rpc("cimento_load", [], unknown), {
        code: "42501",
      });
      const before = await rpc("cimento_load");
      await assert.rejects(
        rpc("cimento_save", [before.revision, { stockLockDate: "2099-12-01" }], unknown),
        { code: "42501" },
      );
      assert.equal((await rpc("cimento_load")).revision, before.revision);
    });
    await t.test("regressões SQL anteriores também passam no cluster descartável", async () => {
      await db.admin.query(
        await readFile(path.join(__dirname, "../supabase/tests/concorrencia.sql"), "utf8"),
      );
    });
  },
);
