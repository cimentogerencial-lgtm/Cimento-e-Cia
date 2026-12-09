const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");
const {
  buildClientConfig,
  parseCliArgs,
  runRelationalMigration,
} = require("../scripts/migrar-dados-relacional.cjs");

function buildRichLegacyState(base) {
  return {
    ...structuredClone(base),
    stockLockDate: "2026-11-30",
    manualStockSequence: 7,
    reusableOrderIds: ["PV-09"],
    deletedOrders: [
      {
        orderId: "PV-05",
        reason: "Cancelado pelo cliente",
        deletedBy: "Admin",
        deletedAt: "2026-11-25T10:00:00.000Z",
      },
    ],
    deletedProductKeys: ["produto-antigo"],
    deletedCustomerKeys: ["99999999000199"],
    salespeople: ["Edmilson", "Edson", "Douglas", "Balcao"],
    drivers: ["Carlos Silva", "Marcos Souza"],
    paymentMethods: ["Boleto", "Pix", "Dinheiro"],
    paymentTerms: ["7", "14", "28", "21/28"],
    sellerCities: [
      { id: "sc-1", city: "Lavras", uf: "MG", salesperson: "Edmilson" },
      { id: "sc-2", city: "Divinopolis", uf: "MG", salesperson: "Edson" },
    ],
    paymentRules: [
      {
        id: "pr-1",
        type: "city",
        reference: "Lavras",
        payment: "Boleto",
        term: "28",
      },
      {
        id: "pr-2",
        type: "seller",
        reference: "Edmilson",
        payment: "Pix",
        term: "7",
      },
    ],
    financialAccounts: [
      { id: "caixa", name: "Caixa", balance: 1500.5 },
      { id: "banco", name: "Banco", balance: 12340.75 },
      { id: "pix", name: "Pix", balance: 850 },
    ],
    freightRates: [
      { id: "fr-1", type: "entrega", city: "Lavras", value: 4.5 },
      { id: "fr-2", type: "retorno", city: "Lavras", value: 3.25 },
      { id: "fr-3", type: "entrega", city: "Divinopolis", value: 2.0 },
    ],
    stock: [
      {
        id: "cp2-50-votoran",
        product: "Cimento CP II 50kg",
        factory: "Votorantim",
        batch: "L-2026",
        min: 100,
        qty: 350,
        locations: { Divinopolis: 250, Arcos: 100 },
      },
      {
        id: "cp3-50-csn",
        product: "Cimento CP III 50kg",
        factory: "CSN",
        batch: "L-2026B",
        min: 150,
        qty: 80,
        locations: { Divinopolis: 80, Arcos: 0 },
      },
    ],
    customers: [
      {
        document: "12.345.678/0001-90",
        name: "Deposito Lavras Ltda",
        fantasy: "Deposito Lavras",
        address: "Rua Central, 100, Lavras, MG",
        city: "Lavras",
        uf: "MG",
        phone: "35999990001",
        salesperson: "Edmilson",
        payment: "Boleto",
        paymentTerm: "28",
        lastPrices: { "cp2-50-votoran": 34.5, "cp3-50-csn": 32.0 },
      },
      {
        document: "98.765.432/0001-10",
        name: "Construtora Divinopolis SA",
        fantasy: "Construtora Divinopolis",
        address: "Av Brasil, 500, Divinopolis, MG",
        city: "Divinopolis",
        uf: "MG",
        phone: "37999990002",
        salesperson: "Edson",
        payment: "Pix",
        paymentTerm: "7",
        lastPrices: { "cp2-50-votoran": 33.0 },
      },
      {
        document: "",
        name: "",
      },
    ],
    notes: [
      {
        number: "1001",
        supplier: "Votorantim",
        issue: "2026-12-01",
        ovNumber: "OV-5501",
        factoryOrder: "OV-5501",
        loadedBy: "Carlos Silva",
        location: "Divinopolis",
        items: 1,
        status: "Distribuição concluida",
        linkedOrderId: "PVN-01",
        linkedOrderIds: ["PVN-01"],
      },
    ],
    stockEntries: [
      {
        id: "ENT-1001-0",
        productId: "cp2-50-votoran",
        product: "Cimento CP II 50kg",
        quantity: 200,
        location: "",
        date: "2026-12-01",
        invoice: "1001",
        supplier: "Votorantim",
        ovNumber: "OV-5501",
        factoryOrder: "OV-5501",
        loadedBy: "Carlos Silva",
        distributionStarted: true,
        generatedOrderId: "PVN-01",
        linkedOrderId: "PVN-01",
        allocations: [
          {
            id: "ALOC-1",
            type: "order",
            orderId: "PVN-01",
            qty: 120,
            customer: "Deposito Lavras Ltda",
            customerDoc: "12345678000190",
            product: "Cimento CP II 50kg",
          },
          {
            id: "ALOC-2",
            type: "stock",
            location: "Divinopolis",
            qty: 80,
            product: "Cimento CP II 50kg",
          },
        ],
      },
      {
        id: "MAN-1",
        productId: "cp3-50-csn",
        product: "Cimento CP III 50kg",
        quantity: 80,
        requestedQuantity: 80,
        movementType: "entrada",
        location: "Divinopolis",
        date: "2026-12-02",
        invoice: "MAN-0001",
        supplier: "Ajuste inicial",
      },
    ],
    orders: [
      {
        id: "PV-01",
        customerDoc: "12345678000190",
        customer: "Deposito Lavras Ltda",
        address: "Rua Central, 100, Lavras, MG",
        phone: "35999990001",
        productId: "cp2-50-votoran",
        product: "Cimento CP II 50kg + Cimento CP III 50kg",
        qty: 150,
        price: 34,
        value: 5100,
        date: "2026-12-03",
        payment: "Boleto",
        paymentTerm: "21/28",
        salesperson: "Edmilson",
        freightType: "entrega",
        pickupOrder: false,
        status: "Parcial",
        deliveryStatus: "Entregue",
        stockPosted: true,
        stockLocation: "Divinopolis",
        directLoad: false,
        driver: "Carlos Silva",
        items: [
          {
            productId: "cp2-50-votoran",
            product: "Cimento CP II 50kg",
            qty: 100,
            price: 35,
            value: 3500,
            stockLocation: "Divinopolis",
          },
          {
            productId: "cp3-50-csn",
            product: "Cimento CP III 50kg",
            qty: 50,
            price: 32,
            value: 1600,
            stockLocation: "Divinopolis",
          },
        ],
      },
      {
        id: "PVN-01",
        customerDoc: "12345678000190",
        customer: "Deposito Lavras Ltda",
        address: "Rua Central, 100, Lavras, MG",
        productId: "cp2-50-votoran",
        product: "Cimento CP II 50kg",
        qty: 120,
        price: 33.5,
        value: 4020,
        date: "2026-12-04",
        payment: "Pix",
        paymentTerm: "7",
        salesperson: "Edmilson",
        freightType: "retorno",
        pickupOrder: false,
        status: "Recebido",
        deliveryStatus: "Entregue",
        stockPosted: true,
        stockLocation: "Divinopolis",
        directLoad: true,
        sourceEntryId: "ENT-1001-0",
        sourceInvoice: "1001",
        sourceFactoryOrder: "OV-5501",
        distributionComplete: true,
        directLoadItems: [
          {
            sourceEntryId: "ENT-1001-0",
            productId: "cp2-50-votoran",
            product: "Cimento CP II 50kg",
            qty: 120,
            price: 33.5,
            value: 4020,
            sourceInvoice: "1001",
            sourceFactoryOrder: "OV-5501",
          },
        ],
      },
      {
        id: "PV-02",
        customerDoc: "98765432000110",
        customer: "Construtora Divinopolis SA",
        address: "Av Brasil, 500, Divinopolis, MG",
        productId: "cp2-50-votoran",
        product: "Cimento CP II 50kg",
        qty: 40,
        price: 30,
        value: 1200,
        date: "2026-12-04",
        payment: "Pix",
        paymentTerm: "7",
        salesperson: "Edson",
        freightType: "entrega",
        pickupOrder: true,
        status: "Aberto",
        deliveryStatus: "Em carregamento",
        stockPosted: false,
        stockLocation: "Divinopolis",
        directLoad: false,
      },
    ],
    movements: [
      {
        date: "2026-12-03",
        op: "Entrega Divinopolis",
        product: "Cimento CP II 50kg",
        qty: -100,
      },
      {
        date: "2026-12-03",
        op: "Entrega Divinopolis",
        product: "Cimento CP III 50kg",
        qty: -50,
      },
    ],
    receivables: [
      {
        id: "PV-01-P1",
        due: "2026-12-24",
        customer: "Deposito Lavras Ltda",
        origin: "PV-01",
        installment: "1/2",
        value: 2550,
        paidValue: 2550,
        status: "Recebido",
        payment: "Boleto",
        salesperson: "Edmilson",
        billingStatus: "Faturado",
        accountId: "banco",
        paymentDate: "2026-12-05",
        receivedBy: "Admin",
      },
      {
        id: "PV-01-P2",
        due: "2026-12-31",
        customer: "Deposito Lavras Ltda",
        origin: "PV-01",
        installment: "2/2",
        value: 2550,
        paidValue: 500,
        status: "Parcial",
        payment: "Boleto",
        salesperson: "Edmilson",
        billingStatus: "Faturado",
        accountId: "caixa",
        paymentDate: "2026-12-06",
      },
      {
        id: "PVN-01-P1",
        due: "2026-12-11",
        customer: "Deposito Lavras Ltda",
        origin: "PVN-01",
        installment: "1/1",
        value: 4020,
        paidValue: 4025,
        status: "Recebido",
        payment: "Pix",
        salesperson: "Edmilson",
        billingStatus: "Faturado",
        accountId: "pix",
        paymentDate: "2026-12-05",
      },
    ],
  };
}

test(
  "Etapa 2 (2.1, 2.2, 2.3): schema relacional, índices, queries parametrizadas e migração idempotente em PostgreSQL 17",
  { timeout: 120000 },
  async (t) => {
    const app = await loadApplication();
    const richState = buildRichLegacyState(app.state);
    const db = await startPostgres(richState);
    t.after(() => db.stop());

    await t.test(
      "2.1: todas as tabelas em cimento_core têm PK, created_at/updated_at, trigger, RLS e zero FLOAT",
      async () => {
        const tables = await db.admin.query(`
          select c.relname as table_name, c.relrowsecurity as rls_enabled
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'cimento_core' and c.relkind = 'r'
          order by c.relname
        `);
        assert.ok(tables.rows.length >= 30, "deve haver >= 30 tabelas normalizadas");

        for (const row of tables.rows) {
          assert.equal(
            row.rls_enabled,
            true,
            `RLS deve estar ativa em cimento_core.${row.table_name}`,
          );
        }

        const missingPk = await db.admin.query(`
          select c.relname as table_name
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'cimento_core'
            and c.relkind = 'r'
            and not exists (
              select 1 from pg_constraint con
              where con.conrelid = c.oid and con.contype = 'p'
            )
        `);
        assert.deepEqual(missingPk.rows, []);

        const missingTimestamps = await db.admin.query(`
          select t.tablename
          from pg_tables t
          where t.schemaname = 'cimento_core'
            and (
              not exists (
                select 1 from information_schema.columns c
                where c.table_schema = 'cimento_core'
                  and c.table_name = t.tablename
                  and c.column_name = 'created_at'
              )
              or not exists (
                select 1 from information_schema.columns c
                where c.table_schema = 'cimento_core'
                  and c.table_name = t.tablename
                  and c.column_name = 'updated_at'
              )
            )
        `);
        assert.deepEqual(missingTimestamps.rows, []);

        const floatColumns = await db.admin.query(`
          select table_name, column_name, data_type
          from information_schema.columns
          where table_schema = 'cimento_core'
            and data_type in ('real', 'double precision')
        `);
        assert.deepEqual(
          floatColumns.rows,
          [],
          "nenhuma coluna monetária/amostral pode usar FLOAT/DOUBLE PRECISION",
        );

        const missingTriggers = await db.admin.query(`
          select t.tablename
          from pg_tables t
          where t.schemaname = 'cimento_core'
            and not exists (
              select 1 from pg_trigger tr
              join pg_class cl on cl.oid = tr.tgrelid
              join pg_namespace ns on ns.oid = cl.relnamespace
              where ns.nspname = 'cimento_core'
                and cl.relname = t.tablename
                and not tr.tgisinternal
                and tr.tgname like '%updated_at'
            )
        `);
        assert.deepEqual(missingTriggers.rows, []);

        // Confirma atualização automática de updated_at em UPDATE.
        const before = await db.admin.query(
          "select id, updated_at from cimento_core.unidades_estoque where codigo = 'Divinopolis'",
        );
        await new Promise((resolve) => setTimeout(resolve, 15));
        const after = await db.admin.query(
          "update cimento_core.unidades_estoque set nome = 'Divinópolis' where id = $1 returning updated_at",
          [before.rows[0].id],
        );
        assert.ok(
          after.rows[0].updated_at.getTime() >= before.rows[0].updated_at.getTime(),
        );
      },
    );

    await t.test(
      "2.1: integridade referencial (FK/ON DELETE) e constraints de domínio bloqueiam dados inválidos",
      async () => {
        // Cliente com pedidos não pode ser excluído (ON DELETE RESTRICT).
        const cliente = await db.admin.query(
          "select id from cimento_core.clientes where documento = '12345678000190'",
        );
        assert.equal(cliente.rows.length, 1);
        await assert.rejects(
          db.admin.query("delete from cimento_core.clientes where id = $1", [
            cliente.rows[0].id,
          ]),
          { code: "23503" },
        );

        // CHECK de recebível impede valor_pago > valor.
        await assert.rejects(
          db.admin.query(
            `insert into cimento_core.recebiveis (codigo_legado, valor, valor_pago)
             values ('REC-INV-1', 100.00, 150.00)`,
          ),
          { code: "23514" },
        );

        // CHECK de status_entrega inválido.
        await assert.rejects(
          db.admin.query(
            `insert into cimento_core.pedidos (codigo, data_pedido, status_entrega)
             values ('PV-INV', '2026-12-08', 'Invalido')`,
          ),
          { code: "23514" },
        );
      },
    );

    await t.test(
      "2.1 + E.3: trava antiduplicidade em pesquisas_preco bloqueia 5-tupla válida repetida e libera após invalidação",
      async () => {
        const cliente = (
          await db.admin.query(
            "select id, cidade_id, vendedor_id from cimento_core.clientes where documento = '12345678000190'",
          )
        ).rows[0];
        const marca = (
          await db.admin.query(
            "select id from cimento_core.marcas where nome_normalizado = 'votorantim'",
          )
        ).rows[0];
        const produto = (
          await db.admin.query(
            "select id from cimento_core.produtos where codigo_legado = 'cp2-50-votoran'",
          )
        ).rows[0];
        const concorrente = (
          await db.admin.query(
            `insert into cimento_core.concorrentes (nome, nome_normalizado)
             values ('Distribuidora Concorrente A', 'distribuidora concorrente a')
             returning id`,
          )
        ).rows[0];

        // Inserção de visita desacoplada (E.1) e pesquisas 1:N (E.2).
        const visita = (
          await db.admin.query(
            `insert into cimento_core.visitas_comerciais
               (cliente_id, vendedor_id, cidade_id, data_visita, tipo_contato, status, observacoes)
             values ($1, $2, $3, '2026-12-07', 'presencial', 'realizada', 'Visita de acompanhamento')
             returning id`,
            [cliente.id, cliente.vendedor_id, cliente.cidade_id],
          )
        ).rows[0];

        const firstQuote = (
          await db.admin.query(
            `insert into cimento_core.pesquisas_preco
               (visita_id, cliente_id, vendedor_id, cidade_id, produto_id, marca_id, concorrente_id,
                data_pesquisa, preco_coletado, volume_amostral, modalidade_compra)
             values ($1, $2, $3, $4, $5, $6, $7, '2026-12-07', 34.5000, 100.0000, 'CIF')
             returning id`,
            [
              visita.id,
              cliente.id,
              cliente.vendedor_id,
              cliente.cidade_id,
              produto.id,
              marca.id,
              concorrente.id,
            ],
          )
        ).rows[0];

        // Mesmo Cliente + Data + Marca + Preço + Concorrente deve ser barrado (23505).
        await assert.rejects(
          db.admin.query(
            `insert into cimento_core.pesquisas_preco
               (visita_id, cliente_id, vendedor_id, cidade_id, produto_id, marca_id, concorrente_id,
                data_pesquisa, preco_coletado, volume_amostral, modalidade_compra)
             values ($1, $2, $3, $4, $5, $6, $7, '2026-12-07', 34.5000, 50.0000, 'FOB')`,
            [
              visita.id,
              cliente.id,
              cliente.vendedor_id,
              cliente.cidade_id,
              produto.id,
              marca.id,
              concorrente.id,
            ],
          ),
          { code: "23505" },
        );

        // Preço diferente na mesma visita (1:N) deve ser aceito.
        await db.admin.query(
          `insert into cimento_core.pesquisas_preco
             (visita_id, cliente_id, vendedor_id, cidade_id, produto_id, marca_id, concorrente_id,
              data_pesquisa, preco_coletado, volume_amostral, modalidade_compra)
           values ($1, $2, $3, $4, $5, $6, $7, '2026-12-07', 35.2500, 200.0000, 'FOB')`,
          [
            visita.id,
            cliente.id,
            cliente.vendedor_id,
            cliente.cidade_id,
            produto.id,
            marca.id,
            concorrente.id,
          ],
        );

        // Preço <= 0 deve falhar na constraint CHECK.
        await assert.rejects(
          db.admin.query(
            `insert into cimento_core.pesquisas_preco
               (cliente_id, marca_id, concorrente_id, data_pesquisa, preco_coletado, volume_amostral)
             values ($1, $2, $3, '2026-12-08', 0, 10)`,
            [cliente.id, marca.id, concorrente.id],
          ),
          { code: "23514" },
        );

        // Invalidar a primeira cotação permite novo lançamento válido com a mesma 5-tupla.
        await db.admin.query(
          "update cimento_core.pesquisas_preco set status_validacao = 'invalidada' where id = $1",
          [firstQuote.id],
        );
        await db.admin.query(
          `insert into cimento_core.pesquisas_preco
             (visita_id, cliente_id, vendedor_id, cidade_id, produto_id, marca_id, concorrente_id,
              data_pesquisa, preco_coletado, volume_amostral, modalidade_compra)
           values ($1, $2, $3, $4, $5, $6, $7, '2026-12-07', 34.5000, 100.0000, 'CIF')`,
          [
            visita.id,
            cliente.id,
            cliente.vendedor_id,
            cliente.cidade_id,
            produto.id,
            marca.id,
            concorrente.id,
          ],
        );
      },
    );

    await t.test(
      "2.2: 100% das chaves estrangeiras em cimento_core possuem índice líder de cobertura",
      async () => {
        const unindexedFks = await db.admin.query(`
          with fks as (
            select
              con.conname,
              con.conrelid,
              cl.relname as table_name,
              con.conkey
            from pg_constraint con
            join pg_class cl on cl.oid = con.conrelid
            join pg_namespace ns on ns.oid = cl.relnamespace
            where ns.nspname = 'cimento_core'
              and con.contype = 'f'
          )
          select f.table_name, f.conname
          from fks f
          where not exists (
            select 1
            from pg_index idx
            where idx.indrelid = f.conrelid
              and idx.indisvalid
              and idx.indpred is null
              and (string_to_array(idx.indkey::text, ' ')::smallint[])[1:array_length(f.conkey, 1)] = f.conkey
          )
          order by f.table_name, f.conname
        `);
        assert.deepEqual(
          unindexedFks.rows,
          [],
          `FKs sem índice líder: ${JSON.stringify(unindexedFks.rows)}`,
        );
      },
    );

    await t.test(
      "2.2: consultas parametrizadas preservam paridade exata com relatorios/consultas.js e calculam média regional ponderada",
      async () => {
        const browser = await loadApplication();
        Object.assign(browser.state, structuredClone(richState));
        const consultas = await browser.load("relatorios/consultas.js");

        // 1) Paridade de consultar_pedidos_relatorio vs projectReportOrders
        const expectedReport = consultas.projectReportOrders(
          browser.state.orders,
          { product: "Cimento CP II 50kg", start: "2026-12-01", end: "2026-12-31" },
        );
        const sqlReport = await db.admin.query(
          `select codigo, report_qty::float8 as qty, report_value::float8 as value
           from cimento_core.consultar_pedidos_relatorio('Cimento CP II 50kg', '2026-12-01', '2026-12-31')
           order by codigo`,
        );
        const expectedByCode = new Map(
          expectedReport.map((o) => [o.id, { qty: o.reportQty, value: o.reportValue }]),
        );
        assert.equal(sqlReport.rows.length, expectedReport.length);
        for (const row of sqlReport.rows) {
          assert.deepEqual(
            { qty: row.qty, value: row.value },
            expectedByCode.get(row.codigo),
          );
        }

        // 2) Paridade de consultar_media_ponderada_vendas vs weightedAverageSummaryRows (exclui pickupOrder = true!)
        const expectedAvg = consultas.weightedAverageSummaryRows(
          consultas.weightedAverageRows(browser.state.orders, {
            start: "2026-12-01",
            end: "2026-12-31",
          }),
        );
        const sqlAvg = await db.admin.query(
          `select cidade, produto, quantidade_total::float8 as qty, valor_total::float8 as total,
                  media_ponderada::float8 as average, frete::float8 as freight
           from cimento_core.consultar_media_ponderada_vendas(null, null, '2026-12-01', '2026-12-31')`,
        );
        assert.equal(sqlAvg.rows.length, expectedAvg.length);
        for (let i = 0; i < expectedAvg.length; i++) {
          assert.equal(sqlAvg.rows[i].cidade, expectedAvg[i].city);
          assert.equal(sqlAvg.rows[i].produto, expectedAvg[i].product);
          assert.equal(sqlAvg.rows[i].qty, expectedAvg[i].qty);
          assert.equal(sqlAvg.rows[i].total, expectedAvg[i].total);
          assert.ok(
            Math.abs(sqlAvg.rows[i].average - expectedAvg[i].average) < 0.001,
          );
          assert.ok(sqlAvg.rows[i].freight > 0, "deve trazer frete via JOIN sem N+1");
        }

        // 3) Saldos e recebíveis parametrizados
        const saldos = await db.admin.query(
          "select * from cimento_core.consultar_saldos_estoque('Divinopolis', null)",
        );
        assert.equal(saldos.rows.length, 2);
        const cp3 = saldos.rows.find((r) => r.codigo_legado === "cp3-50-csn");
        // O razão desconta as 50 unidades entregues das 80 unidades de entrada.
        assert.equal(Number(cp3.quantidade), 30);
        assert.equal(cp3.abaixo_minimo, true);

        const recAberto = await db.admin.query(
          "select * from cimento_core.consultar_recebiveis_resumo('Parcial')",
        );
        assert.equal(recAberto.rows.length, 1);
        assert.equal(Number(recAberto.rows[0].saldo_aberto), 2050);

        // 4) Histórico unificado por cliente (E.1 + E.2)
        const clienteLavras = (
          await db.admin.query(
            "select id from cimento_core.clientes where documento = '12345678000190'",
          )
        ).rows[0];
        const historico = await db.admin.query(
          "select * from cimento_core.consultar_historico_comercial_cliente($1)",
          [clienteLavras.id],
        );
        assert.ok(
          historico.rows.some((r) => r.evento_tipo === "visita"),
          "histórico deve incluir visita comercial",
        );
        assert.ok(
          historico.rows.some((r) => r.evento_tipo === "pesquisa_preco"),
          "histórico deve incluir pesquisas de preço",
        );

        // 5) Inteligência territorial e média ponderada regional (E.3 + E.4 + anonimização E.5)
        const regiao = (
          await db.admin.query(
            `insert into cimento_core.regioes_preco (nome, nome_normalizado, uf)
             values ('Regiao Sul Lavras', 'regiao sul lavras', 'MG')
             returning id`,
          )
        ).rows[0];
        const cidadeDiv = (
          await db.admin.query(
            "select id from cimento_core.cidades where chave_normalizada = 'divinopolis|mg'",
          )
        ).rows[0];
        const cidadeLavras = (
          await db.admin.query(
            "select id from cimento_core.cidades where chave_normalizada = 'lavras|mg'",
          )
        ).rows[0];
        await db.admin.query(
          "update cimento_core.cidades set regiao_preco_id = $1 where id = any($2)",
          [regiao.id, [cidadeLavras.id, cidadeDiv.id]],
        );

        const clienteDiv = (
          await db.admin.query(
            "select id, vendedor_id from cimento_core.clientes where documento = '98765432000110'",
          )
        ).rows[0];
        const marca = (
          await db.admin.query(
            "select id from cimento_core.marcas where nome_normalizado = 'votorantim'",
          )
        ).rows[0];
        const produto = (
          await db.admin.query(
            "select id from cimento_core.produtos where codigo_legado = 'cp2-50-votoran'",
          )
        ).rows[0];
        const concorrente = (
          await db.admin.query(
            "select id from cimento_core.concorrentes where nome_normalizado = 'distribuidora concorrente a'",
          )
        ).rows[0];

        // Insere 1 cotação válida em Divinópolis (preço 30.00, volume 300) na mesma região.
        // Em Lavras já existem 2 válidas (34.50 vol 100 e 35.25 vol 200) + 1 invalidada (que deve ser ignorada).
        await db.admin.query(
          `insert into cimento_core.pesquisas_preco
             (cliente_id, vendedor_id, cidade_id, produto_id, marca_id, concorrente_id,
              data_pesquisa, preco_coletado, volume_amostral, modalidade_compra)
           values ($1, $2, $3, $4, $5, $6, '2026-12-08', 30.0000, 300.0000, 'CIF')`,
          [
            clienteDiv.id,
            clienteDiv.vendedor_id,
            cidadeDiv.id,
            produto.id,
            marca.id,
            concorrente.id,
          ],
        );

        const regional = await db.admin.query(
          `select * from cimento_core.consultar_medias_pesquisa_preco_regional(
             '2026-12-01', '2026-12-31', null, $1, null, $2, $3
           )`,
          [regiao.id, marca.id, produto.id],
        );
        assert.equal(regional.rows.length, 2);

        // Nenhuma coluna de PII de cliente na projeção regional (pronta para Exportação Fábrica E.5).
        const cols = regional.fields.map((f) => f.name);
        assert.equal(cols.includes("cliente_id"), false);
        assert.equal(cols.includes("cliente_nome"), false);
        assert.equal(cols.includes("documento"), false);

        const lavrasRow = regional.rows.find((r) => r.cidade_nome === "Lavras");
        const divRow = regional.rows.find((r) => r.cidade_nome === "Divinopolis");

        // Lavras: apenas 2 coletas válidas (invalidada ignorada): média simples = (34.5 + 35.25)/2 = 34.875,
        // ponderada cidade = (34.5*100 + 35.25*200)/300 = 10500/300 = 35.0000.
        assert.equal(Number(lavrasRow.total_coletas), 2);
        assert.equal(Number(lavrasRow.volume_amostral_cidade), 300);
        assert.equal(Number(lavrasRow.preco_medio_simples_cidade), 34.875);
        assert.equal(Number(lavrasRow.preco_medio_ponderado_cidade), 35);

        // Divinopolis: 1 coleta válida: preço 30.00, volume 300.
        assert.equal(Number(divRow.total_coletas), 1);
        assert.equal(Number(divRow.volume_amostral_cidade), 300);
        assert.equal(Number(divRow.preco_medio_simples_cidade), 30);

        // Regional ponderada: (10500 + 9000) / (300 + 300) = 19500 / 600 = 32.5000.
        assert.equal(Number(lavrasRow.volume_amostral_regional), 600);
        assert.equal(Number(lavrasRow.preco_medio_ponderado_regional), 32.5);
        assert.equal(Number(divRow.preco_medio_ponderado_regional), 32.5);

        // Confirma uso do índice parcial em plano de execução sem seqscan.
        const planClient = await db.connect("cimento-explain");
        try {
          await planClient.query("begin; set local enable_seqscan = off;");
          const explain = await planClient.query(
            `explain (format json)
             select * from cimento_core.pesquisas_preco
             where status_validacao = 'valida'
               and data_pesquisa between '2026-12-01' and '2026-12-31'
               and cidade_id = $1`,
            [cidadeLavras.id],
          );
          const planText = JSON.stringify(explain.rows[0]["QUERY PLAN"]);
          assert.match(planText, /Index (Only )?Scan/);
          await planClient.query("rollback");
        } finally {
          await planClient.end();
        }
      },
    );

    await t.test(
      "2.3: migração legado -> cimento_core é idempotente, saneia anomalias com relatório e valida integridade",
      async () => {
        // Confirma normalização legada de status ('Em carregamento' -> 'Pedido') na carga inicial.
        const pv02 = await db.admin.query(
          "select status_entrega, pedido_retira from cimento_core.pedidos where codigo = 'PV-02'",
        );
        assert.equal(pv02.rows[0].status_entrega, "Pedido");
        assert.equal(pv02.rows[0].pedido_retira, true);

        // Confirma migração de lastPrices -> cliente_ultimos_precos e linkedOrderIds -> nota_fiscal_pedidos.
        const lastPricesCount = Number(
          (await db.admin.query("select count(*) from cimento_core.cliente_ultimos_precos")).rows[0].count,
        );
        assert.equal(lastPricesCount, 3);

        const noteLinksCount = Number(
          (await db.admin.query("select count(*) from cimento_core.nota_fiscal_pedidos")).rows[0].count,
        );
        assert.equal(noteLinksCount, 1);

        // Simulação (--simular) via script CLI executa e faz rollback sem criar log.
        const logsBefore = Number(
          (await db.admin.query("select count(*) from cimento_core.migracoes_relacionais_log")).rows[0].count,
        );
        const simReport = await runRelationalMigration(db.admin, {
          mode: "simular",
          origem: "cimento_app",
          batchId: null,
        });
        assert.equal(simReport.revertido, true);
        assert.equal(simReport.integridade_ok, true);
        assert.equal(simReport.status, "parcial");
        assert.equal(
          simReport.rejeitados_total,
          2,
          "deve reportar cliente vazio rejeitado e paidValue > value saneado",
        );

        const logsAfterSim = Number(
          (await db.admin.query("select count(*) from cimento_core.migracoes_relacionais_log")).rows[0].count,
        );
        assert.equal(logsAfterSim, logsBefore);

        // Executa duas vezes em modo --aplicar para provar idempotência absoluta.
        const run1 = await runRelationalMigration(db.admin, {
          mode: "aplicar",
          origem: "cimento_app",
          batchId: null,
        });
        const run2 = await runRelationalMigration(db.admin, {
          mode: "aplicar",
          origem: "cimento_app",
          batchId: null,
        });
        assert.equal(run1.integridade_ok, true);
        assert.equal(run2.integridade_ok, true);
        assert.deepEqual(run1.contagens, run2.contagens);
        assert.deepEqual(run1.totais, run2.totais);

        // Valida também origem cimento_migration (snapshot bruto verificado).
        const snapRun = await runRelationalMigration(db.admin, {
          mode: "aplicar",
          origem: "cimento_migration",
          batchId: null,
        });
        assert.equal(snapRun.integridade_ok, true);
        assert.equal(snapRun.origem, "cimento_migration");
        assert.deepEqual(snapRun.totais, run2.totais);

        // Modo --verificar apenas lê e valida integridade.
        const verifyReport = await runRelationalMigration(db.admin, {
          mode: "verificar",
          origem: "cimento_app",
          batchId: null,
        });
        assert.equal(verifyReport.integridade_ok, true);
      },
    );

    await t.test(
      "2.3: parser CLI e configuração de ambiente não aceitam argumentos nem ausência de credenciais",
      () => {
        assert.deepEqual(parseCliArgs([]), {
          mode: "simular",
          origem: "cimento_app",
          batchId: null,
        });
        assert.deepEqual(
          parseCliArgs(["--aplicar", "--origem=cimento_migration", "--lote=42"]),
          {
            mode: "aplicar",
            origem: "cimento_migration",
            batchId: 42,
          },
        );
        assert.throws(() => parseCliArgs(["--invalido"]));
        assert.throws(() => parseCliArgs(["--origem=desconhecida"]));
        assert.throws(() => parseCliArgs(["--lote=abc"]));
        assert.throws(() => buildClientConfig({}));
        assert.deepEqual(
          buildClientConfig({
            PGHOST: "localhost",
            PGPORT: "5432",
            PGDATABASE: "postgres",
            PGUSER: "postgres",
            PGSSLMODE: "disable",
          }),
          {
            host: "localhost",
            port: 5432,
            database: "postgres",
            user: "postgres",
            password: undefined,
            ssl: false,
          },
        );
      },
    );
  },
);
