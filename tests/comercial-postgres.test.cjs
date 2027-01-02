const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

test(
  "E.1: visitas desacopladas, histórico unificado, territórios e isolamento comercial em PostgreSQL 17",
  { timeout: 180000 },
  async (t) => {
    const app = await loadApplication();
    const initial = {
      ...structuredClone(app.state),
      salespeople: ["Vendedor Sul", "Vendedor Norte"],
      sellerCities: [
        { id: "sc-1", city: "Lavras", uf: "MG", salesperson: "Vendedor Sul" },
        { id: "sc-2", city: "Formiga", uf: "MG", salesperson: "Vendedor Sul" },
      ],
      customers: [
        {
          document: "11222333000181",
          name: "Deposito Lavras Ltda",
          city: "Lavras",
          uf: "MG",
          salesperson: "Vendedor Sul",
        },
        {
          document: "22333444000155",
          name: "Deposito Formiga Ltda",
          city: "Formiga",
          uf: "MG",
          salesperson: "Vendedor Sul",
        },
      ],
      stock: [
        {
          id: "cp2-50",
          product: "Cimento CP II 50kg",
          factory: "Votorantim",
          qty: 50,
          min: 10,
          locations: { Divinopolis: 50, Arcos: 0 },
        },
        {
          id: "cp3-50",
          product: "Cimento CP III 50kg",
          factory: "CSN",
          qty: 40,
          min: 10,
          locations: { Divinopolis: 40, Arcos: 0 },
        },
      ],
    };

    const db = await startPostgres(initial);
    t.after(() => db.stop());

    const ids = {
      admin: "00000000-0000-0000-0000-000000000e10",
      comercial: "00000000-0000-0000-0000-000000000e11",
      pedidos: "00000000-0000-0000-0000-000000000e12",
    };

    await db.admin.query("insert into auth.users values ($1, $2), ($3, $4), ($5, $6)", [
      ids.admin,
      "admin-e1@example.test",
      ids.comercial,
      "comercial-e1@example.test",
      ids.pedidos,
      "pedidos-e1@example.test",
    ]);
    await db.admin.query("select public.cimento_register_member($1, $2, $3, $4, $5)", [
      ids.admin,
      "admin-e1@example.test",
      "Admin Comercial",
      "Administrador",
      {},
    ]);
    await db.admin.query("select public.cimento_register_member($1, $2, $3, $4, $5)", [
      ids.comercial,
      "comercial-e1@example.test",
      "Consultor Campo",
      "Usuario",
      { comercial: true },
    ]);
    await db.admin.query("select public.cimento_register_member($1, $2, $3, $4, $5)", [
      ids.pedidos,
      "pedidos-e1@example.test",
      "Operador Pedidos",
      "Usuario",
      { pedidos: true },
    ]);

    async function asUser(userId, fn) {
      const client = await db.connect("cimento-e1-pg");
      try {
        await client.query("begin");
        await client.query("set local role authenticated");
        await client.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
        const result = await fn(client);
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        await client.end();
      }
    }

    // Inicializa workspace como admin e verifica que usuário somente comercial acessa
    // cimento_api_load (sem dados operacionais) e catalogo, sendo bloqueado em orders.
    await asUser(ids.admin, (client) => client.query("select public.cimento_load()"));

    const catalog = await asUser(ids.comercial, async (client) => {
      const apiLoad = (await client.query("select public.cimento_api_load() as res")).rows[0].res;
      assert.equal(apiLoad.revision, 0);
      assert.equal(apiLoad.state.orders, undefined);
      return (await client.query("select public.cimento_comercial('catalogo', '{}'::jsonb) as res"))
        .rows[0].res;
    });
    await assert.rejects(
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_ler_modulo($1,$2,$3,$4,$5)", [
          ["orders"],
          0,
          50,
          null,
          null,
        ]),
      ),
      (error) => error.code === "42501" || error.code === "P0002",
    );
    await assert.rejects(
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_api_query('pedidos_relatorio', '{}'::jsonb)"),
      ),
      { code: "42501" },
    );

    assert.equal(catalog.clientes.length, 2);
    assert.equal(catalog.cidades.length, 2);
    assert.equal(catalog.vendedores.length, 2);
    assert.equal(catalog.perfil.authId, ids.comercial);
    assert.equal(catalog.revisao, 0);

    const clienteId = catalog.clientes.find((c) => c.documento === "11222333000181").id;
    const clienteFormigaId = catalog.clientes.find((c) => c.documento === "22333444000155").id;
    const cidadeId = catalog.cidades.find((c) => c.nome.startsWith("Lavras")).id;
    const cidadeFormigaId = catalog.cidades.find((c) => c.nome.startsWith("Formiga")).id;
    const vendedorId = catalog.vendedores[0].id;

    // 2) Usuário de pedidos sem permissão comercial é bloqueado em cimento_comercial
    await assert.rejects(
      asUser(ids.pedidos, (client) =>
        client.query("select public.cimento_comercial('catalogo', '{}'::jsonb)"),
      ),
      { code: "42501" },
    );

    // 3) Admin vincula cidade à região de preço e vendedor à carteira; comercial não pode alterar território
    await assert.rejects(
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_comercial('territorios', $1::jsonb)", [
          JSON.stringify({ cidade: cidadeId, nome: "Regiao Lavras", vendedor: vendedorId }),
        ]),
      ),
      { code: "42501" },
    );

    const territory = await asUser(
      ids.admin,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('territorios', $1::jsonb) as res", [
            JSON.stringify({ cidade: cidadeId, nome: "Regiao Lavras", vendedor: vendedorId }),
          ])
        ).rows[0].res,
    );
    assert.ok(territory.id);

    // 4) Visita desacoplada (0 pesquisas) + repetição idêntica pelo protocolo UUID
    const visitId = "550e8400-e29b-41d4-a716-446655440001";
    const payload = {
      id: visitId,
      cliente: clienteId,
      vendedor: vendedorId,
      cidade: cidadeId,
      data: "2027-01-02",
      tipo: "presencial",
      obs: "Visita de acompanhamento sem cotacao",
      itens: [],
    };
    const firstVisit = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('visitas', $1::jsonb) as res", [
            JSON.stringify(payload),
          ])
        ).rows[0].res,
    );
    assert.equal(firstVisit.id, visitId);
    assert.equal(firstVisit.repetida, false);

    const replayVisit = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('visitas', $1::jsonb) as res", [
            JSON.stringify(payload),
          ])
        ).rows[0].res,
    );
    assert.equal(replayVisit.id, visitId);
    assert.equal(replayVisit.repetida, true);

    // 5) Consulta comercial consolida a visita sem cotação com a região e vendedor vinculados
    const consulta = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('consulta', $1::jsonb) as res", [
            JSON.stringify({ cliente: clienteId }),
          ])
        ).rows[0].res,
    );
    assert.equal(consulta.historico.length, 1);
    assert.equal(consulta.historico[0].id, visitId);
    assert.equal(consulta.historico[0].pesquisa, null);
    assert.equal(consulta.historico[0].regiao, "Regiao Lavras");
    assert.equal(consulta.historico[0].nota, "Visita de acompanhamento sem cotacao");

    // 6) E.2: cadastro dinâmico de concorrente evita duplicação por caixa/espaço e visita 1:N
    const conc1 = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('concorrentes', $1::jsonb) as res", [
            JSON.stringify({ nome: "  Distribuidora   Sul  " }),
          ])
        ).rows[0].res,
    );
    assert.equal(conc1.nome, "Distribuidora Sul");
    assert.equal(conc1.existente, false);

    const concDup = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('concorrentes', $1::jsonb) as res", [
            JSON.stringify({ nome: "DISTRIBUIDORA SUL" }),
          ])
        ).rows[0].res,
    );
    assert.equal(concDup.id, conc1.id);
    assert.equal(concDup.existente, true);

    const visit1NId = "550e8400-e29b-41d4-a716-446655440002";
    const produtosCatalogo = (
      await asUser(
        ids.comercial,
        async (client) =>
          (await client.query("select public.cimento_comercial('catalogo', '{}'::jsonb) as res")).rows[0]
            .res,
      )
    ).produtos;
    const prodCp2 = produtosCatalogo.find((p) => p.codigo === "cp2-50");
    const prodCp3 = produtosCatalogo.find((p) => p.codigo === "cp3-50");

    const visit1N = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('visitas', $1::jsonb) as res", [
            JSON.stringify({
              id: visit1NId,
              cliente: clienteId,
              vendedor: vendedorId,
              cidade: cidadeId,
              data: "2027-01-02",
              tipo: "telefone",
              obs: "Levantamento 1:N",
              itens: [
                {
                  produto: prodCp2.id,
                  marca: "Votoran",
                  concorrente: "Distribuidora Sul",
                  preco: 35.1,
                  modalidade: "CIF",
                  frete: "Granel",
                  obs: "Item 1",
                },
                {
                  produto: prodCp3.id,
                  marca: "CSN",
                  concorrente: "Atacado Centro",
                  preco: 33.4,
                  modalidade: "FOB",
                  frete: "Retira",
                  obs: "Item 2",
                },
              ],
            }),
          ])
        ).rows[0].res,
    );
    assert.equal(visit1N.id, visit1NId);

    const consulta1N = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('consulta', $1::jsonb) as res", [
            JSON.stringify({ cliente: clienteId }),
          ])
        ).rows[0].res,
    );
    const itensVisita1N = consulta1N.historico.filter((row) => row.id === visit1NId);
    assert.equal(itensVisita1N.length, 2);

    // 7) E.3: Trava antiduplicidade estrita (Cliente + Data + Marca + Preço + Concorrente)
    // Mesmo em outra visita/produto/modalidade, a 5-tupla idêntica é rejeitada com 23505
    // e não grava a visita nem distorce médias.
    const dupVisitId = "550e8400-e29b-41d4-a716-446655440003";
    await assert.rejects(
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_comercial('visitas', $1::jsonb)", [
          JSON.stringify({
            id: dupVisitId,
            cliente: clienteId,
            vendedor: vendedorId,
            cidade: cidadeId,
            data: "2027-01-02",
            tipo: "whatsapp",
            obs: "Tentativa duplicada",
            itens: [
              {
                produto: prodCp3.id,
                marca: "  votoran  ",
                concorrente: "DISTRIBUIDORA SUL",
                preco: 35.1,
                modalidade: "FOB",
                frete: "Retira",
              },
            ],
          }),
        ]),
      ),
      { code: "23505" },
    );

    // Concorrência simultânea na mesma 5-tupla: exatamente 1 vence e 1 recebe 23505
    const raceA = "550e8400-e29b-41d4-a716-446655440004";
    const raceB = "550e8400-e29b-41d4-a716-446655440005";
    const raceResults = await Promise.allSettled([
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_comercial('visitas', $1::jsonb)", [
          JSON.stringify({
            id: raceA,
            cliente: clienteId,
            vendedor: vendedorId,
            cidade: cidadeId,
            data: "2027-01-03",
            tipo: "presencial",
            itens: [
              {
                produto: prodCp2.id,
                marca: "Votoran",
                concorrente: "Atacado Centro",
                preco: 36.0,
                modalidade: "CIF",
                frete: "Granel",
              },
            ],
          }),
        ]),
      ),
      asUser(ids.comercial, (client) =>
        client.query("select public.cimento_comercial('visitas', $1::jsonb)", [
          JSON.stringify({
            id: raceB,
            cliente: clienteId,
            vendedor: vendedorId,
            cidade: cidadeId,
            data: "2027-01-03",
            tipo: "presencial",
            itens: [
              {
                produto: prodCp2.id,
                marca: "Votoran",
                concorrente: "Atacado Centro",
                preco: 36.0,
                modalidade: "CIF",
                frete: "Granel",
              },
            ],
          }),
        ]),
      ),
    ]);
    assert.equal(raceResults.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(raceResults.filter((r) => r.status === "rejected").length, 1);

    // Invalidação auditável exclui a cotação das contagens/médias e libera reinserção
    const pesquisaId = itensVisita1N.find((row) => row.marca === "Votoran").pesquisa;
    const inv = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('invalidar', $1::jsonb) as res", [
            JSON.stringify({ id: pesquisaId }),
          ])
        ).rows[0].res,
    );
    assert.equal(inv.status, "invalidada");

    const aposInvalidar = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('consulta', $1::jsonb) as res", [
            JSON.stringify({ cliente: clienteId }),
          ])
        ).rows[0].res,
    );
    assert.equal(
      aposInvalidar.historico.some((row) => row.pesquisa === pesquisaId),
      false,
    );

    // 8) E.4: Inteligência territorial (Lavras + Formiga na mesma região) e médias ponderadas
    await asUser(ids.admin, (client) =>
      client.query("select public.cimento_comercial('territorios', $1::jsonb)", [
        JSON.stringify({ cidade: cidadeFormigaId, nome: "Regiao Lavras", vendedor: vendedorId }),
      ]),
    );

    const visitLavrasId = "550e8400-e29b-41d4-a716-446655440006";
    const visitFormigaId = "550e8400-e29b-41d4-a716-446655440007";

    await asUser(ids.comercial, (client) =>
      client.query("select public.cimento_comercial('visitas', $1::jsonb)", [
        JSON.stringify({
          id: visitLavrasId,
          cliente: clienteId,
          vendedor: vendedorId,
          cidade: cidadeId,
          data: "2027-01-05",
          tipo: "presencial",
          itens: [
            {
              produto: prodCp2.id,
              marca: "Votoran",
              concorrente: "Concorrente L1",
              preco: 34.0,
              modalidade: "CIF",
              frete: "Granel",
            },
            {
              produto: prodCp2.id,
              marca: "Votoran",
              concorrente: "Concorrente L2",
              preco: 36.0,
              modalidade: "CIF",
              frete: "Granel",
            },
          ],
        }),
      ]),
    );

    await asUser(ids.comercial, (client) =>
      client.query("select public.cimento_comercial('visitas', $1::jsonb)", [
        JSON.stringify({
          id: visitFormigaId,
          cliente: clienteFormigaId,
          vendedor: vendedorId,
          cidade: cidadeFormigaId,
          data: "2027-01-05",
          tipo: "presencial",
          itens: [
            {
              produto: prodCp2.id,
              marca: "Votoran",
              concorrente: "Concorrente F1",
              preco: 32.0,
              modalidade: "CIF",
              frete: "Granel",
            },
          ],
        }),
      ]),
    );

    const catalogoAtualizado = await asUser(
      ids.comercial,
      async (client) =>
        (await client.query("select public.cimento_comercial('catalogo', '{}'::jsonb) as res")).rows[0]
          .res,
    );
    const marcaVotoran = catalogoAtualizado.marcas.find((m) => m.nome === "Votoran");
    const regiaoLavras = catalogoAtualizado.regioes.find((r) => r.nome === "Regiao Lavras");

    const analise = await asUser(
      ids.comercial,
      async (client) =>
        (
          await client.query("select public.cimento_comercial('consulta', $1::jsonb) as res", [
            JSON.stringify({
              inicio: "2027-01-05",
              fim: "2027-01-05",
              regiao: regiaoLavras.id,
              vendedor: vendedorId,
              produto: prodCp2.id,
              marca: marcaVotoran.id,
            }),
          ])
        ).rows[0].res,
    );

    const lavrasMedia = analise.medias.find((m) => m.nivel === "Cidade" && m.cidade === "Lavras");
    const formigaMedia = analise.medias.find((m) => m.nivel === "Cidade" && m.cidade === "Formiga");
    const regionalMedia = analise.medias.find((m) => m.nivel === "Região");

    assert.equal(Number(lavrasMedia.quantidade), 2);
    assert.equal(Number(lavrasMedia.media), 35);
    assert.equal(Number(formigaMedia.quantidade), 1);
    assert.equal(Number(formigaMedia.media), 32);
    // Média ponderada regional: (34 + 36 + 32) / 3 = 34.0000
    assert.equal(Number(regionalMedia.quantidade), 3);
    assert.equal(Number(regionalMedia.volume), 3);
    assert.equal(Number(regionalMedia.media), 34);

    // 9) E.5: Auditoria de anonimização sobre dados reais do PostgreSQL (Fábrica vs Interna)
    const fabBundle = await asUser(ids.comercial, async (client) => {
      const res = (
        await client.query("select public.cimento_comercial('consulta', $1::jsonb) as res", [
          JSON.stringify({ regiao: regiaoLavras.id }),
        ])
      ).rows[0].res;
      return res;
    });
    const exportMod = await app.load("comercial/regras.js");
    const fabExport = exportMod.buildCommercialFactoryExport(fabBundle);
    const intExport = exportMod.buildCommercialInternalExport(fabBundle);

    assert.ok(intExport.csv.includes("Deposito Lavras Ltda"));
    assert.ok(intExport.csv.includes("11222333000181"));
    assert.equal(fabExport.csv.includes("Deposito Lavras Ltda"), false);
    assert.equal(fabExport.csv.includes("11222333000181"), false);
    assert.equal(fabExport.csv.includes("Deposito Formiga Ltda"), false);
    assert.equal(fabExport.csv.includes("22333444000155"), false);
    const fabSerialized = JSON.stringify(fabExport.sheets);
    assert.equal(fabSerialized.includes("Deposito Lavras Ltda"), false);
    assert.equal(fabSerialized.includes("11222333000181"), false);
    assert.ok(fabSerialized.includes("Regiao Lavras"));
  },
);
