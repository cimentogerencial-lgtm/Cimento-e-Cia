const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");

test("Painel de cargas com revisão global e troca de cartão atômica", { timeout: 120000 }, async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  async function perfil(numero, permissao) {
    const id = "00000000-0000-0000-0000-00000000090" + numero;
    const email = "painel" + numero + "@example.test";
    await db.admin.query("insert into auth.users values ($1,$2)", [id, email]);
    await db.admin.query("select public.cimento_register_member($1,$2,$3,$4,$5)", [
      id,
      email,
      "Teste " + numero,
      permissao ? "Usuario" : "Administrador",
      permissao ? { [permissao]: true } : {},
    ]);
    const client = await db.connect();
    await client.query("set role authenticated");
    await client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    return client;
  }
  const admin = await perfil(1);
  const painel = await perfil(2, "dashboard");
  const estoque = await perfil(3, "estoque");
  const config = await perfil(4, "configuracoes");
  const dia = "2026-12-01";
  const outro = "2026-12-02";
  const travas = { [dia]: false, [outro]: false };
  async function ler() {
    return (await admin.query("select public.cimento_api_load(null) as r")).rows[0].r;
  }
  async function salvar(changes, client = admin) {
    return client.query("select public.cimento_api_save($1,$2,null)", [(await ler()).revision, changes]);
  }
  let seq = 0;
  async function mover(moves, client = painel, revision, key = "painel-" + ++seq) {
    return (
      await client.query("select public.cimento_mover_carga($1,$2,$3) as r", [
        revision ?? (await ler()).revision,
        key,
        JSON.stringify(moves),
      ])
    ).rows[0].r;
  }
  const nota = (slot, day = dia) => ["E1", "E2"].map((id) => ({ kind: "entry", id, slot, day }));
  const pedido = (slot, day = dia) => [{ kind: "order", id: "PV-01", slot, day }];

  await t.test("Dois dias úteis, feriado fixo, Sexta-feira da Paixão e liberação manual", async () => {
    const {
      rows: [r],
    } = await db.admin.query(`select
      cimento_core.painel_travado('2026-04-02','{}','2026-04-06') as segunda,
      cimento_core.painel_travado('2026-04-02','{}','2026-04-07') as terca,
      cimento_core.painel_travado('2026-12-24','{}','2026-12-28') as natal,
      cimento_core.painel_travado('2026-04-02','{"2026-04-02":false}','2026-04-07') as livre,
      cimento_core.painel_travado('2026-04-02','{"2026-04-02":true}','2026-04-01') as manual`);
    assert.deepEqual(r, { segunda: false, terca: true, natal: false, livre: false, manual: true });
  });

  await db.admin.query(`
    insert into cimento_core.produtos(codigo_legado,nome,nome_normalizado) values ('P1','Cimento','cimento');
    insert into cimento_core.clientes(chave_legado,documento,nome,nome_normalizado)
      values ('doc:12345678901','12345678901','Exemplo','exemplo');
    insert into cimento_core.entradas_estoque(codigo_legado,produto_id,produto_nome,numero_nota,fornecedor,pedido_fabrica,motorista_nome,data_entrada,quantidade)
      select e.codigo,p.id,p.nome,'055',e.fornecedor,e.ov,e.motorista,'2026-12-01',2
      from cimento_core.produtos p cross join (values
        ('E1','Fábrica','OV 123','Motorista: João'),
        ('E2','fabrica','123','joao 01/12'),
        ('E3','Outra','123','João'),('E4','Outra','345','José')
      ) e(codigo,fornecedor,ov,motorista) where p.codigo_legado='P1';
    update cimento_core.entradas_estoque set numero_nota='MAN-11' where codigo_legado='E4';
  `);
  await salvar({
    orders: {
      upserts: [
        {
          id: "PV-01",
          date: dia,
          customer: "Exemplo",
          customerDoc: "12345678901",
          payment: "Boleto",
          paymentTerm: "0/15/30",
          salesperson: "Vendas",
          driver: "José",
          stockPosted: false,
          deliveryStatus: "Pedido",
          stockLocation: "Divinopolis",
          items: [{ productId: "P1", product: "Cimento", qty: 2, price: 50 }],
        },
      ],
    },
  });

  await t.test("Perfis, mapa de travas e bloqueio tanto na origem quanto no destino", async () => {
    await assert.rejects(mover(nota(0), estoque), { code: "42501" });
    await assert.rejects(salvar({ dashboardLockOverrides: travas }, painel), { code: "42501" });
    await assert.rejects(salvar({ dashboardLockOverrides: [] }, config), /mapa de travas/);
    await assert.rejects(
      salvar({ dashboardLockOverrides: { "2026-02-30": true } }, config),
      /trava do painel/,
    );
    await assert.rejects(
      salvar({ dashboardLockOverrides: { [dia]: "false" } }, config),
      /trava do painel/,
    );
    await salvar({ dashboardLockOverrides: { [dia]: true, [outro]: false } }, config);
    await assert.rejects(mover(nota(null, outro)), /Painel travado/);
    await salvar({ dashboardLockOverrides: { [dia]: false, [outro]: true } }, config);
    await assert.rejects(mover(pedido(null, outro)), /Painel travado/);
    await assert.rejects(mover(nota(null, "2001-01-01")), /Painel travado/);
    await salvar({ dashboardLockOverrides: travas }, config);
  });

  await t.test("Uma única carga inteira com destino válido, sem escrita parcial", async () => {
    const antes = await ler();
    for (const slot of [-1, 24, 0.1, "1", false]) await assert.rejects(mover(nota(slot)), /posição/);
    await assert.rejects(mover(nota(null, "2026-12-45")), /data válida/);
    await assert.rejects(mover(nota(1, outro)), /mudança de dia/);
    await assert.rejects(mover([nota(0)[0]]), /itens e posições/);
    await assert.rejects(mover([nota(0)[0], nota(0)[0]]), /itens e posições/);
    await assert.rejects(mover([...nota(0), { ...nota(0)[0], id: "E3" }]), /itens e posições/);
    await assert.rejects(mover([{ ...nota(0)[0], id: "E4" }]), /indisponível/);
    await assert.rejects(mover([{ ...pedido(0)[0], value: 200 }]), /Movimento/);
    assert.deepEqual(await ler(), antes);
  });

  await t.test(
    "Slot zero, repetição, revisão antiga, troca entre pedido e nota e mudança de dia",
    async () => {
      const { revision } = await ler();
      const salvo = await mover(nota(0), painel, revision, "primeiro");
      assert.deepEqual(salvo, { revision: revision + 1, idempotentReplay: false });
      assert.deepEqual(await mover(nota(0), painel, revision, "primeiro"), {
        ...salvo,
        idempotentReplay: true,
      });
      await assert.rejects(mover(nota(1), painel, revision, "primeiro"), { code: "23505" });
      await assert.rejects(mover(pedido(1), painel, revision), { code: "40001" });
      await mover(pedido(23));
      await mover(nota(23));
      const { state } = await ler();
      assert.equal(state.orders[0].dailyLoadSlot, "0");
      assert.deepEqual(
        state.stockEntries.filter((e) => ["E1", "E2"].includes(e.id)).map((e) => e.dailyLoadSlot),
        [23, 23],
      );
      await mover(pedido(23));
      await mover(nota(null, outro));
      const depois = (await ler()).state;
      assert.equal(depois.orders[0].dailyLoadSlot, "23");
      assert.ok(
        depois.stockEntries
          .filter((e) => ["E1", "E2"].includes(e.id))
          .every((e) => e.panelDate === outro && e.dailyLoadSlot === ""),
      );
      assert.equal(depois.stockEntries.find((e) => e.id === "E3").panelDate ?? "", "");
    },
  );

  await t.test("Gravação genérica não burla as posições em upserts ou coleções completas", async () => {
    const antes = await ler();
    const { orders, stockEntries } = antes.state;
    await assert.rejects(
      salvar({ orders: { upserts: [{ ...orders[0], dailyLoadSlot: 2 }] } }),
      /painel de cargas/,
    );
    await assert.rejects(salvar({ orders: [{ ...orders[0], panelDate: outro }] }), /painel de cargas/);
    const fraude = stockEntries.map((e) => (e.id === "E1" ? { ...e, dailyLoadSlot: 25 } : e));
    await assert.rejects(
      salvar({ stockEntries: { upserts: fraude.filter((e) => e.id === "E1") } }),
      /painel de cargas/,
    );
    await assert.rejects(salvar({ stockEntries: fraude }), /painel de cargas/);
    await assert.rejects(salvar({ orders }, painel), { code: "42501" });
    assert.deepEqual(await ler(), antes);
  });
});
