const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

test(
  "Etapa 3.2: RLS e privilégios em PostgreSQL isolado",
  { timeout: 180000 },
  async (t) => {
    const app = await loadApplication();
    const initial = {
      ...structuredClone(app.state),
      customers: [{ document: "111", name: "Cliente RLS" }],
      orders: [
        {
          id: "PV-RLS",
          customerDoc: "111",
          date: "2026-12-14",
          qty: 1,
          value: 10,
        },
      ],
      freightRates: [
        { id: "FR-RLS", city: "Lavras", type: "entrega", value: 1 },
      ],
    };
    const db = await startPostgres(initial);
    t.after(() => db.stop());
    // Reproduz o Auth hospedado: o executor das RPCs não recebe acesso ao schema/função.
    await db.admin.query(
      "revoke all on function auth.uid() from public, cimento_api",
    );
    const identities = {};
    const profiles = [
      ["admin", {}, true],
      ["pedidos", { pedidos: true }],
      ["clientes", { clientes: true }],
      ["fretes", { fretes: true }],
      ["configuracoes", { configuracoes: true }],
      ["leitor", { dashboard: true }],
      ["inativo", { pedidos: true }],
      ["sem_permissao", {}],
      ["sem_vinculo", null],
    ];
    for (const [
      index,
      [key, permissions, administrator],
    ] of profiles.entries()) {
      const id = `00000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`;
      identities[key] = id;
      await db.admin.query("insert into auth.users values ($1, $2)", [
        id,
        `${key}@example.test`,
      ]);
      if (permissions) {
        await db.admin.query(
          "select public.cimento_register_member($1,$2,$3,$4,$5)",
          [
            id,
            `${key}@example.test`,
            `Teste ${key}`,
            administrator ? "Administrador" : "Usuario",
            permissions,
          ],
        );
      }
    }
    await db.admin.query(
      "update cimento_app.members set active = false where auth_id = $1",
      [identities.inativo],
    );
    await db.admin.query(`
    insert into cimento_core.clientes(id,chave_legado,nome,nome_normalizado)
      values ('10000000-0000-0000-0000-000000000001','rls','Cliente RLS','cliente rls');
    insert into cimento_core.pedidos(codigo,data_pedido) values ('PV-CORE-RLS','2026-12-14');
    insert into cimento_core.tabelas_frete(tipo,cidade_nome,cidade_normalizada,valor)
      values ('entrega','Cidade RLS','cidade rls',1);
    insert into cimento_core.motoristas(nome,nome_normalizado) values ('Motorista RLS','motorista rls');
    insert into cimento_core.regioes_preco(id,nome,nome_normalizado)
      values ('20000000-0000-0000-0000-000000000001','Região RLS','regiao rls');
    insert into cimento_core.vendedores(id,nome,nome_normalizado)
      values ('30000000-0000-0000-0000-000000000001','Vendedor RLS','vendedor rls');
    insert into cimento_core.vendedor_regioes(vendedor_id,regiao_preco_id)
      values ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001');
    insert into cimento_core.concorrentes(id,nome,nome_normalizado)
      values ('40000000-0000-0000-0000-000000000001','Concorrente RLS','concorrente rls');
    insert into cimento_core.marcas(id,nome,nome_normalizado)
      values ('50000000-0000-0000-0000-000000000001','Marca RLS','marca rls');
    insert into cimento_core.visitas_comerciais(cliente_id,data_visita)
      values ('10000000-0000-0000-0000-000000000001','2026-12-14');
    insert into cimento_core.pesquisas_preco(cliente_id,marca_id,concorrente_id,data_pesquisa,preco_coletado)
      values ('10000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001',
      '40000000-0000-0000-0000-000000000001','2026-12-14',10);
    insert into cimento_core.migracoes_relacionais_log(origem,status,resumo)
      values ('cimento_app','sucesso','{}');
  `);
    const coreClients = Number(
      (await db.admin.query("select count(*) from cimento_core.clientes"))
        .rows[0].count,
    );

    // Os grants de laboratório vivem na transação e são revertidos ao final.
    // Assim os testes distinguem bloqueio por ACL de filtragem real por RLS.
    async function actor(
      identity,
      callback,
      { role = "authenticated", probeRls = false } = {},
    ) {
      assert.ok(
        ["anon", "authenticated", "service_role", "cimento_api"].includes(role),
      );
      const client = await db.connect("cimento-rls");
      try {
        await client.query("begin");
        if (probeRls) {
          await client.query(
            `grant usage on schema cimento_app, cimento_core, cimento_migration to ${role}`,
          );
          await client.query(
            `grant select, insert, update, delete on all tables in schema cimento_app, cimento_core, cimento_migration to ${role}`,
          );
        }
        await client.query(`set local role ${role}`);
        await client.query(
          "select set_config('request.jwt.claim.sub', $1, true)",
          [identities[identity] || ""],
        );
        return await callback(client);
      } finally {
        await client.query("rollback");
        await client.end();
      }
    }
    const denied = (operation, message) =>
      assert.rejects(operation, {
        code: "42501",
        ...(message ? { message } : {}),
      });
    async function rpc(client, name, values = []) {
      assert.ok(
        ["cimento_load", "cimento_save", "cimento_save_profiles"].includes(
          name,
        ),
      );
      const result = await client.query(
        `select public.${name}(${values.map((_, i) => `$${i + 1}`).join(",")}) as result`,
        values.map((value) =>
          Array.isArray(value) ? JSON.stringify(value) : value,
        ),
      );
      return result.rows[0].result;
    }

    await t.test(
      "todas as 50 tabelas têm RLS e políticas separadas por operação",
      async () => {
        const result = await db.admin
          .query(`select n.nspname as schema, c.relname as table, c.relrowsecurity,
      array_agg(p.polcmd::text order by p.polcmd::text) filter (where p.oid is not null) as commands
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      left join pg_policy p on p.polrelid=c.oid
      where n.nspname in ('cimento_app','cimento_core','cimento_migration') and c.relkind='r'
      group by n.nspname,c.relname,c.relrowsecurity order by n.nspname,c.relname`);
        assert.equal(result.rows.length, 50);
        for (const row of result.rows) {
          assert.equal(row.relrowsecurity, true, `${row.schema}.${row.table}`);
          assert.deepEqual(
            [...new Set(row.commands)],
            ["a", "d", "r", "w"],
            `${row.schema}.${row.table}`,
          );
        }
        const role = (
          await db.admin.query(
            "select rolsuper,rolbypassrls,rolcanlogin,rolinherit from pg_roles where rolname='cimento_api'",
          )
        ).rows[0];
        assert.deepEqual(role, {
          rolsuper: false,
          rolbypassrls: false,
          rolcanlogin: false,
          rolinherit: false,
        });
        const executors = await db.admin.query(`
          select p.proname, pg_get_userbyid(p.proowner) as owner, p.prosecdef
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='cimento_app' and p.proname in
            ('cimento_load','cimento_save','cimento_save_profiles','cimento_is_administrator')
        `);
        assert.equal(executors.rows.length, 4);
        for (const fn of executors.rows) {
          assert.equal(fn.owner, "cimento_api", fn.proname);
          assert.equal(fn.prosecdef, true, fn.proname);
        }
        const authAccess = (
          await db.admin.query(
            "select has_schema_privilege('cimento_api','auth','USAGE') as schema_access, has_function_privilege('cimento_api','auth.uid()','EXECUTE') as function_access",
          )
        ).rows[0];
        assert.deepEqual(authAccess, {
          schema_access: false,
          function_access: false,
        });
        assert.equal(
          (
            await db.admin.query(
              "select pg_has_role('authenticated','cimento_api','MEMBER') as member",
            )
          ).rows[0].member,
          false,
        );
      },
    );

    await t.test(
      "novas funções privadas não herdam EXECUTE público",
      async () => {
        for (const creator of ["postgres", "cimento_api"]) {
          const client = await db.connect("cimento-default-acl");
          try {
            await client.query("begin");
            if (creator === "cimento_api") {
              await client.query(
                "grant create on schema cimento_app to cimento_api",
              );
              await client.query("set local role cimento_api");
            }
            await client.query(
              "create function cimento_app.rls_default_probe() returns boolean language sql as $$select true$$",
            );
            await client.query("reset role");
            for (const role of ["anon", "authenticated"]) {
              const check = await client.query(
                "select has_function_privilege($1, 'cimento_app.rls_default_probe()', 'EXECUTE') as allowed",
                [role],
              );
              assert.equal(check.rows[0].allowed, false, `${creator}/${role}`);
            }
          } finally {
            await client.query("rollback");
            await client.end();
          }
        }
      },
    );

    await t.test(
      "implantação recusa papel da API contaminado por associação, ownership ou herança",
      async () => {
        const migration = await readFile(
          path.join(
            __dirname,
            "../supabase/migrations/20261215004930_aplicar_rls_granular.sql",
          ),
          "utf8",
        );
        for (const setup of [
          "grant cimento_api to authenticated",
          "create table cimento_app.rls_owned_probe(id integer); alter table cimento_app.rls_owned_probe owner to cimento_api",
          "alter role cimento_api inherit",
        ]) {
          const client = await db.connect("cimento-role-isolation");
          try {
            await client.query("begin");
            await client.query(setup);
            await assert.rejects(
              client.query(migration),
              (error) =>
                error.code === "P0001" &&
                /vínculos ou objetos incompatíveis|contrato de segurança/.test(
                  error.message,
                ),
            );
          } finally {
            await client.query("rollback");
            await client.end();
          }
        }
        assert.equal(
          (
            await db.admin.query(
              "select pg_has_role('authenticated','cimento_api','MEMBER') as member",
            )
          ).rows[0].member,
          false,
        );
      },
    );

    await t.test(
      "ACL mantém tabelas privadas inclusive para administradores da aplicação",
      async () => {
        const result = await db.admin
          .query(`select n.nspname as schema, c.relname as table,
      has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as anon_access,
      has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as authenticated_access
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('cimento_app','cimento_core','cimento_migration') and c.relkind='r'`);
        assert.equal(result.rows.length, 50);
        for (const row of result.rows) {
          assert.equal(row.anon_access, false, `${row.schema}.${row.table}`);
          assert.equal(
            row.authenticated_access,
            false,
            `${row.schema}.${row.table}`,
          );
        }
        await denied(
          actor("admin", (client) =>
            client.query("update cimento_app.members set administrator = true"),
          ),
        );
        await denied(
          actor("admin", (client) =>
            client.query("select * from cimento_core.clientes"),
          ),
        );
      },
    );

    await t.test(
      "RPC bloqueia anônimo, token sem identidade, vínculo ausente, inativo e sem permissões",
      async () => {
        await denied(
          actor(null, (client) => rpc(client, "cimento_load"), {
            role: "anon",
          }),
        );
        for (const identity of [
          null,
          "sem_vinculo",
          "inativo",
          "sem_permissao",
        ]) {
          await denied(
            actor(identity, (client) => rpc(client, "cimento_load")),
            identity === "sem_permissao"
              ? "Aguarde a liberação das permissões pelo administrador."
              : undefined,
          );
        }
      },
    );

    await t.test(
      "RLS filtra dados mesmo se um grant de leitura for concedido por engano",
      async () => {
        for (const role of ["authenticated", "cimento_api"]) {
          for (const identity of [
            null,
            "sem_vinculo",
            "inativo",
            "sem_permissao",
          ]) {
            await actor(
              identity,
              async (client) => {
                assert.equal(
                  (await client.query("select * from cimento_app.clientes"))
                    .rowCount,
                  0,
                );
                assert.equal(
                  (await client.query("select * from cimento_core.clientes"))
                    .rowCount,
                  0,
                );
              },
              { role, probeRls: true },
            );
          }
          await actor(
            "leitor",
            async (client) => {
              assert.equal(
                (await client.query("select * from cimento_app.clientes"))
                  .rowCount,
                1,
              );
              assert.equal(
                (await client.query("select * from cimento_core.clientes"))
                  .rowCount,
                coreClients,
              );
            },
            { role, probeRls: true },
          );
        }
        await actor(
          null,
          async (client) => {
            assert.equal(
              (await client.query("select * from cimento_app.clientes"))
                .rowCount,
              0,
            );
            assert.equal(
              (await client.query("select * from cimento_core.clientes"))
                .rowCount,
              0,
            );
          },
          { role: "anon", probeRls: true },
        );
      },
    );

    await t.test(
      "RLS recusa mutações do cliente mesmo com grants temporários e perfil administrador",
      async () => {
        for (const identity of ["pedidos", "admin"]) {
          await denied(
            actor(
              identity,
              (client) =>
                client.query(
                  "insert into cimento_app.clientes values (1000,'{}')",
                ),
              { probeRls: true },
            ),
          );
          await actor(
            identity,
            async (client) => {
              assert.equal(
                (
                  await client.query(
                    "update cimento_app.clientes set payload='{}'",
                  )
                ).rowCount,
                0,
              );
              assert.equal(
                (await client.query("delete from cimento_app.clientes"))
                  .rowCount,
                0,
              );
              assert.equal(
                (
                  await client.query(
                    "update cimento_app.members set administrator = true",
                  )
                ).rowCount,
                0,
              );
              assert.equal(
                (
                  await client.query(
                    "update cimento_app.workspace set revision=0",
                  )
                ).rowCount,
                0,
              );
              assert.equal(
                (
                  await client.query(
                    "update cimento_core.clientes set nome='Inválido'",
                  )
                ).rowCount,
                0,
              );
            },
            { probeRls: true },
          );
        }
      },
    );

    await t.test(
      "RLS da API verifica INSERT, UPDATE e DELETE por domínio nas tabelas operacionais",
      async () => {
        for (const [identity, table, permitted] of [
          ["pedidos", "clientes", true],
          ["clientes", "clientes", true],
          ["pedidos", "pedidos", true],
          ["fretes", "fretes", true],
          ["configuracoes", "motoristas", true],
          ["admin", "fretes", true],
          ["clientes", "pedidos", false],
          ["pedidos", "fretes", false],
          ["fretes", "clientes", false],
          ["leitor", "clientes", false],
        ]) {
          const options = { role: "cimento_api" };
          if (permitted) {
            await actor(
              identity,
              async (client) => {
                assert.equal(
                  (
                    await client.query(
                      `insert into cimento_app.${table} values (1000,'{}')`,
                    )
                  ).rowCount,
                  1,
                );
                assert.equal(
                  (
                    await client.query(
                      `update cimento_app.${table} set payload='{"rls":true}' where ordinal=1000`,
                    )
                  ).rowCount,
                  1,
                );
                assert.equal(
                  (
                    await client.query(
                      `delete from cimento_app.${table} where ordinal=1000`,
                    )
                  ).rowCount,
                  1,
                );
              },
              options,
            );
          } else {
            await denied(
              actor(
                identity,
                (client) =>
                  client.query(
                    `insert into cimento_app.${table} values (1000,'{}')`,
                  ),
                options,
              ),
            );
            await actor(
              identity,
              async (client) => {
                assert.equal(
                  (
                    await client.query(
                      `update cimento_app.${table} set payload='{}'`,
                    )
                  ).rowCount,
                  0,
                );
                assert.equal(
                  (await client.query(`delete from cimento_app.${table}`))
                    .rowCount,
                  0,
                );
              },
              options,
            );
          }
        }
      },
    );

    await t.test(
      "RLS relacional replica os grupos legados antes da abertura da futura API",
      async () => {
        for (const [identity, table, permitted, insert] of [
          [
            "pedidos",
            "clientes",
            true,
            "(chave_legado,nome,nome_normalizado) values ('novo','Novo','novo')",
          ],
          [
            "clientes",
            "clientes",
            true,
            "(chave_legado,nome,nome_normalizado) values ('novo','Novo','novo')",
          ],
          [
            "pedidos",
            "pedidos",
            true,
            "(codigo,data_pedido) values ('PV-NOVO','2026-12-14')",
          ],
          [
            "fretes",
            "tabelas_frete",
            true,
            "(tipo,cidade_nome,cidade_normalizada,valor) values ('entrega','Nova','nova',1)",
          ],
          [
            "configuracoes",
            "motoristas",
            true,
            "(nome,nome_normalizado) values ('Novo','novo')",
          ],
          [
            "clientes",
            "pedidos",
            false,
            "(codigo,data_pedido) values ('PV-NOVO','2026-12-14')",
          ],
          [
            "pedidos",
            "tabelas_frete",
            false,
            "(tipo,cidade_nome,cidade_normalizada,valor) values ('entrega','Nova','nova',1)",
          ],
        ]) {
          const options = { role: "cimento_api", probeRls: true };
          if (permitted) {
            await actor(
              identity,
              async (client) => {
                const inserted = await client.query(
                  `insert into cimento_core.${table} ${insert} returning id`,
                );
                assert.equal(inserted.rowCount, 1);
                assert.equal(
                  (
                    await client.query(
                      `update cimento_core.${table} set updated_at=now() where id=$1`,
                      [inserted.rows[0].id],
                    )
                  ).rowCount,
                  1,
                );
                assert.equal(
                  (
                    await client.query(
                      `delete from cimento_core.${table} where id=$1`,
                      [inserted.rows[0].id],
                    )
                  ).rowCount,
                  1,
                );
              },
              options,
            );
          } else {
            await denied(
              actor(
                identity,
                (client) =>
                  client.query(`insert into cimento_core.${table} ${insert}`),
                options,
              ),
            );
            await actor(
              identity,
              async (client) => {
                assert.equal(
                  (
                    await client.query(
                      `update cimento_core.${table} set updated_at=now()`,
                    )
                  ).rowCount,
                  0,
                );
                assert.equal(
                  (await client.query(`delete from cimento_core.${table}`))
                    .rowCount,
                  0,
                );
              },
              options,
            );
          }
        }
      },
    );

    await t.test(
      "dados de migração e logs permanecem fechados inclusive ao papel da API",
      async () => {
        const tables = [
          "cimento_migration.lotes",
          "cimento_core.migracoes_relacionais_log",
        ];
        for (const table of tables) {
          assert.ok(
            (await db.admin.query(`select * from ${table}`)).rowCount > 0,
            table,
          );
          for (const identity of ["admin", "pedidos"]) {
            await actor(
              identity,
              async (client) => {
                assert.equal(
                  (await client.query(`select * from ${table}`)).rowCount,
                  0,
                  table,
                );
                assert.equal(
                  (await client.query(`delete from ${table}`)).rowCount,
                  0,
                  table,
                );
              },
              { role: "cimento_api", probeRls: true },
            );
          }
        }
      },
    );

    await t.test(
      "aditivo exige administrador e não usa permissões operacionais como autorização comercial",
      async () => {
        for (const table of [
          "regioes_preco",
          "vendedor_regioes",
          "concorrentes",
          "visitas_comerciais",
          "pesquisas_preco",
        ]) {
          assert.ok(
            (await db.admin.query(`select * from cimento_core.${table}`))
              .rowCount > 0,
            table,
          );
          await actor(
            "admin",
            async (client) => {
              assert.ok(
                (await client.query(`select * from cimento_core.${table}`))
                  .rowCount > 0,
                table,
              );
            },
            { role: "cimento_api", probeRls: true },
          );
          await actor(
            "pedidos",
            async (client) => {
              assert.equal(
                (await client.query(`select * from cimento_core.${table}`))
                  .rowCount,
                0,
                table,
              );
              assert.equal(
                (await client.query(`delete from cimento_core.${table}`))
                  .rowCount,
                0,
                table,
              );
            },
            { role: "cimento_api", probeRls: true },
          );
        }
      },
    );

    await t.test(
      "RLS de membros permite leitura própria e reserva alterações de perfil à gestão",
      async () => {
        await actor(
          "pedidos",
          async (client) => {
            const members = await client.query(
              "select auth_id from cimento_app.members",
            );
            assert.deepEqual(members.rows, [{ auth_id: identities.pedidos }]);
            assert.equal(
              (
                await client.query(
                  "update cimento_app.members set administrator=true where auth_id=$1",
                  [identities.pedidos],
                )
              ).rowCount,
              0,
            );
          },
          { role: "cimento_api" },
        );
        await actor(
          "admin",
          async (client) => {
            assert.equal(
              (
                await client.query(
                  "update cimento_app.members set name='Nome administrativo' where auth_id=$1",
                  [identities.inativo],
                )
              ).rowCount,
              1,
            );
          },
          { role: "cimento_api" },
        );
        await actor(
          "admin",
          async (client) => {
            assert.equal(
              (await client.query("select * from cimento_app.members"))
                .rowCount,
              7,
            );
          },
          { probeRls: true },
        );
      },
    );

    await t.test(
      "tombstones relacionais respeitam a autorização de cada categoria",
      async () => {
        for (const [identity, category, permitted] of [
          ["clientes", "customer", true],
          ["pedidos", "customer", true],
          ["pedidos", "product", true],
          ["configuracoes", "seller_city", true],
          ["configuracoes", "payment_rule", true],
          ["clientes", "product", false],
          ["pedidos", "payment_rule", false],
          ["fretes", "customer", false],
        ]) {
          const operation = actor(
            identity,
            (client) =>
              client.query(
                "insert into cimento_core.chaves_excluidas(categoria,chave) values ($1,'tombstone-rls')",
                [category],
              ),
            { role: "cimento_api", probeRls: true },
          );
          if (permitted) assert.equal((await operation).rowCount, 1);
          else await denied(operation);
        }
        await actor(
          "clientes",
          async (client) => {
            await client.query(
              "insert into cimento_core.chaves_excluidas(categoria,chave) values ('customer','tombstone-check')",
            );
            await denied(
              client.query(
                "update cimento_core.chaves_excluidas set categoria='product' where chave='tombstone-check'",
              ),
            );
          },
          { role: "cimento_api", probeRls: true },
        );
      },
    );

    await t.test(
      "leitura legada permanece global a membros liberados e perfis ficam restritos ao próprio usuário",
      async () => {
        for (const identity of [
          "pedidos",
          "clientes",
          "fretes",
          "configuracoes",
          "leitor",
        ]) {
          await actor(identity, async (client) => {
            const loaded = await rpc(client, "cimento_load");
            assert.equal(loaded.state.customers[0].name, "Cliente RLS");
            assert.equal(loaded.state.orders[0].id, "PV-RLS");
            assert.equal(loaded.state.freightRates[0].id, "FR-RLS");
            assert.equal(loaded.state.usersConfig.length, 1);
            assert.equal(
              loaded.state.usersConfig[0].authId,
              identities[identity],
            );
          });
        }
        await actor("admin", async (client) => {
          const loaded = await rpc(client, "cimento_load");
          assert.equal(loaded.state.usersConfig.length, 7);
        });
      },
    );

    await t.test(
      "RPC preserva permissões cruzadas de escrita e recusa domínios não liberados",
      async () => {
        for (const [identity, key, permitted] of [
          ["pedidos", "customers", true],
          ["clientes", "customers", true],
          ["pedidos", "orders", true],
          ["fretes", "freightRates", true],
          ["configuracoes", "drivers", true],
          ["admin", "freightRates", true],
          ["clientes", "orders", false],
          ["pedidos", "freightRates", false],
          ["fretes", "customers", false],
          ["leitor", "customers", false],
        ]) {
          const operation = actor(identity, async (client) => {
            const loaded = await rpc(client, "cimento_load");
            const revision = await rpc(client, "cimento_save", [
              loaded.revision,
              { [key]: [] },
            ]);
            assert.equal(Number(revision), Number(loaded.revision) + 1);
          });
          if (permitted) await operation;
          else await denied(operation);
        }
      },
    );

    await t.test(
      "membro comum não promove perfil nem chama registro administrativo",
      async () => {
        await denied(
          actor("pedidos", async (client) => {
            const loaded = await rpc(client, "cimento_load");
            return rpc(client, "cimento_save_profiles", [
              [{ user: identities.pedidos, role: "Administrador" }],
              loaded.revision,
            ]);
          }),
        );
        await denied(
          actor("pedidos", (client) =>
            client.query(
              "select public.cimento_register_member($1,'rls@example.test','Teste','Administrador','{}')",
              [identities.pedidos],
            ),
          ),
        );
      },
    );
  },
);
