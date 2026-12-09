const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadApplication } = require("./helpers/modules.cjs");
const { startPostgres } = require("./helpers/postgres.cjs");
const {
  runRelationalMigration,
} = require("../scripts/migrar-dados-relacional.cjs");

function fixture(base) {
  const order = (
    id,
    type,
    customerDoc = "123",
    address = "Rua Teste, Lavras / MG",
  ) => ({
    id,
    date: "2026-12-01",
    customerDoc,
    customer: "Cliente " + customerDoc,
    address,
    productId: "p",
    product: "Cimento",
    qty: 10,
    price: 10,
    value: 100,
    stockLocation: "Divinopolis",
    deliveryStatus: "Pedido",
    freightType: type,
  });
  return {
    ...structuredClone(base),
    stock: [
      {
        id: "p",
        product: "Cimento",
        factory: "Teste",
        qty: 0,
        min: 0,
        locations: { Divinopolis: 0, Arcos: 0 },
      },
    ],
    customers: [
      {
        document: "123",
        name: "Cliente 123",
        city: "Lavras",
        uf: "MG",
        address: "Rua Teste, Lavras / MG",
        salesperson: "Vendedor referenciado",
        payment: "Crediario teste",
        paymentTerm: "42",
      },
      {
        document: "456",
        name: "Cliente 456",
        city: "",
        address: "Rua Teste, Lavras / MG",
      },
      { document: "999", name: "Cliente sem pedidos", city: "" },
      { document: "", name: "" },
      {
        document: "1.2.3",
        name: "Cliente 123",
        city: "Lavras",
        uf: "MG",
        lastPrices: null,
      },
    ],
    freightRates: [
      { id: "r", type: "retorno", city: "Lavras", value: 3 },
      { id: "e", type: "entrega", city: "Lavras", value: 7 },
    ],
    // A ordem é deliberadamente diferente de código/data; o legado usa a ordem da lista.
    orders: [
      order("PV-01", "retorno"),
      { ...order("PV-99", "entrega"), date: "2026-12-02" },
      order("PV-03", "retorno", "456"),
    ],
    receivables: [undefined, 0, null, "", 25, "0"].map((paidValue, i) => ({
      id: `R${i}`,
      origin: "PV-01",
      value: 100,
      status: "Recebido",
      paidValue,
    })),
  };
}

test(
  "regressões da auditoria: paridade e conferência da migração relacional",
  { timeout: 180000 },
  async (t) => {
    const browser = await loadApplication();
    const source = fixture(browser.state);
    Object.assign(browser.state, structuredClone(source));
    const reports = await browser.load("relatorios/consultas.js");
    const rules = await browser.load("pedidos/regras.js");
    const db = await startPostgres(source);
    t.after(() => db.stop());
    const query = (sql, args) => db.admin.query(sql, args);
    const verify = async () =>
      (
        await query(
          "select cimento_core.validar_integridade_migracao() as report",
        )
      ).rows[0].report;

    await t.test(
      "Recebido com paidValue ausente, zero, null ou vazio mantém a quitação legada",
      async () => {
        const rows = (
          await query(
            "select codigo_legado,valor_pago,status from cimento_core.recebiveis order by codigo_legado",
          )
        ).rows;
        assert.deepEqual(
          rows.map((row) => Number(row.valor_pago)),
          [100, 100, 100, 100, 25, 0],
        );
        assert.ok(rows.every((row) => row.status === "Recebido"));
        const report = await verify();
        assert.equal(report.totais.recebiveis_pago.origem, 425);
        assert.equal(report.totais.recebiveis_pago.core, 425);
        assert.equal(report.integridade_ok, true);
      },
    );

    await t.test(
      "cidade e frete derivados de endereço coincidem com o JavaScript",
      async () => {
        const row = (
          await query(
            "select cidade_nome from cimento_core.consultar_pedidos_relatorio() where codigo='PV-03'",
          )
        ).rows[0];
        assert.equal(row.cidade_nome, rules.cityFromOrder(source.orders[2]));
        const actual = (
          await query(
            "select cidade,frete from cimento_core.consultar_media_ponderada_vendas()",
          )
        ).rows;
        assert.ok(
          actual.every(
            (row) => row.cidade !== "NAO INFORMADO" && Number(row.frete) === 3,
          ),
        );
      },
    );

    await t.test(
      "frete é o primeiro não zero da lista, incluindo filtros e reordenação",
      async () => {
        const expected = reports.weightedAverageSummaryRows(
          reports.weightedAverageRows(source.orders),
        );
        const actual = (
          await query(
            "select cidade,produto,frete from cimento_core.consultar_media_ponderada_vendas()",
          )
        ).rows;
        for (const row of actual) {
          const match = expected.find(
            (value) =>
              value.city.toLowerCase() === row.cidade.toLowerCase() &&
              value.product === row.produto,
          );
          assert.ok(match);
          assert.equal(Number(row.frete), match.freight);
        }
        await query("begin");
        try {
          await query(
            "update cimento_app.pedidos set payload=$1 where ordinal=0",
            [source.orders[1]],
          );
          await query(
            "update cimento_app.pedidos set payload=$1 where ordinal=1",
            [source.orders[0]],
          );
          await query("select cimento_core.migrar_legado_para_core()");
          const reordered = (
            await query(
              "select frete from cimento_core.consultar_media_ponderada_vendas()",
            )
          ).rows;
          assert.ok(reordered.every((row) => Number(row.frete) === 7));
        } finally {
          await query("rollback");
        }
      },
    );

    await t.test(
      "contagens explicam descartes e referências adicionais em todos os domínios",
      async () => {
        const report = await verify();
        assert.equal(report.integridade_ok, true);
        assert.equal(report.contagens_ok, true);
        assert.equal(report.contagens.clientes.lidos, 5);
        assert.equal(report.contagens.clientes.esperados, 3);
        assert.ok(
          report.contagens.vendedores.esperados >
            report.contagens.vendedores.lidos,
        );
        assert.ok(
          report.contagens.formas_pagamento.esperados >
            report.contagens.formas_pagamento.lidos,
        );
        for (const [name, counts] of Object.entries(report.contagens)) {
          assert.equal(counts.core, counts.esperados, name);
          assert.equal(counts.bate, true, name);
        }
      },
    );

    await t.test(
      "cidade respeita todas as prioridades e formatos de endereço do legado",
      async () => {
        const cases = [
          {
            customer: { city: "Campinas", uf: "SP" },
            address: "Rua, Lavras / MG",
          },
          {
            customer: { address: "Atendido em Arcos" },
            address: "Rua, Lavras / MG",
            sellerCities: [{ city: "Arcos" }],
          },
          { address: "Rua, Lavras / MG" },
          { address: "Rua, Alfenas - MG" },
          { address: "Rua, Varginha, MG, CEP 37000-000" },
          { address: "Rua, Centro / MG" },
          { address: "Entrega em Lavras", freightRates: [{ city: "Lavras" }] },
          {
            address: "Entrega em Lavras Novas",
            freightRates: [{ city: "Lavras" }, { city: "Lavras Novas" }],
          },
          {
            address: "Entrega em LavrasNovas",
            freightRates: [{ city: "Lavras" }],
          },
          {
            address: "Entrega em São Tomé / MG",
            freightRates: [{ city: "São Tomé / MG" }],
          },
          {
            address: "Entrega em Lavras  Novas",
            freightRates: [{ city: "Lavras Novas" }],
          },
        ];
        for (const item of cases) {
          const state = {
            ...structuredClone(source),
            customers: [{ document: "123", name: "Cliente", ...item.customer }],
            sellerCities: item.sellerCities || [],
            freightRates: item.freightRates || [],
          };
          const order = {
            customerDoc: "123",
            customer: "Cliente",
            address: item.address,
          };
          Object.assign(browser.state, state);
          const result = (
            await query(
              "select cimento_core.legacy_order_city($1,$2) as city",
              [state, order],
            )
          ).rows[0].city;
          assert.equal(result, rules.cityFromOrder(order), item.address);
        }
        Object.assign(browser.state, structuredClone(source));
      },
    );

    await t.test(
      "contagens aceitam contas sem id e referências de pedidos consolidados",
      async () => {
        await query("begin");
        try {
          await query(
            "insert into cimento_app.contas_financeiras(ordinal,payload) values (99,$1)",
            [{ id: "", name: "Caixa Extra", balance: 0 }],
          );
          await query(
            "insert into cimento_app.pedidos(ordinal,payload) values (99,$1)",
            [
              {
                ...source.orders[0],
                salesperson: "Vendedor adicional",
                payment: "Pagamento adicional",
              },
            ],
          );
          await query("select cimento_core.migrar_legado_para_core()");
          const report = await verify();
          assert.equal(report.contagens.contas_financeiras.bate, true);
          assert.equal(report.contagens.vendedores.bate, true);
          assert.equal(report.contagens.formas_pagamento.bate, true);
          assert.equal(report.contagens.pedido_itens.bate, true);
        } finally {
          await query("rollback");
        }
      },
    );

    await t.test(
      "frete zero é ignorado e o filtro de data precede a escolha do frete",
      async () => {
        const filtered = (
          await query(
            "select frete from cimento_core.consultar_media_ponderada_vendas(null,null,'2026-12-02')",
          )
        ).rows;
        assert.ok(filtered.every((row) => Number(row.frete) === 7));
        await query("begin");
        try {
          await query(
            "update cimento_app.fretes set payload=$1 where ordinal=0",
            [{ ...source.freightRates[0], value: 0 }],
          );
          await query("select cimento_core.migrar_legado_para_core()");
          assert.ok(
            (
              await query(
                "select frete from cimento_core.consultar_media_ponderada_vendas()",
              )
            ).rows.every((row) => Number(row.frete) === 7),
          );
          await query(
            "update cimento_app.fretes set payload=$1 where ordinal=1",
            [{ ...source.freightRates[1], value: 0 }],
          );
          await query("select cimento_core.migrar_legado_para_core()");
          assert.ok(
            (
              await query(
                "select frete from cimento_core.consultar_media_ponderada_vendas()",
              )
            ).rows.every((row) => Number(row.frete) === 0),
          );
        } finally {
          await query("rollback");
        }
      },
    );

    await t.test("helpers corretivos continuam privados", async () => {
      const result = await query(
        "select bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as exposed from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='cimento_core' and p.proname like 'legacy_%'",
      );
      assert.equal(result.rows[0].exposed, false);
    });

    await t.test(
      "cliente excedente, mesmo sem efeito nas somas, reprova conferência e aplicação",
      async () => {
        await query(
          "insert into cimento_core.clientes(chave_legado,documento,nome,nome_normalizado) values ('doc:888','888','Excedente','excedente')",
        );
        try {
          const before = await verify();
          assert.equal(before.integridade_ok, false);
          assert.equal(before.contagens.clientes.bate, false);
          const logs = (
            await query(
              "select count(*) from cimento_core.migracoes_relacionais_log",
            )
          ).rows[0].count;
          await assert.rejects(
            runRelationalMigration(db.admin, {
              mode: "aplicar",
              origem: "cimento_app",
              batchId: null,
            }),
            /Integridade/,
          );
          assert.equal(
            (
              await query(
                "select count(*) from cimento_core.migracoes_relacionais_log",
              )
            ).rows[0].count,
            logs,
          );
        } finally {
          await query(
            "delete from cimento_core.clientes where documento='888'",
          );
        }
      },
    );

    await t.test(
      "cliente ausente e item excedente também reprovam a conferência",
      async () => {
        await query("begin");
        try {
          await query(
            "delete from cimento_core.clientes where documento='999'",
          );
          assert.equal((await verify()).integridade_ok, false);
        } finally {
          await query("rollback");
        }
        await query("begin");
        try {
          await query(
            "insert into cimento_core.pedido_itens(pedido_id,ordem,quantidade) select id,99,0 from cimento_core.pedidos limit 1",
          );
          assert.equal((await verify()).integridade_ok, false);
        } finally {
          await query("rollback");
        }
      },
    );
  },
);
