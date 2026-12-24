const assert = require("node:assert/strict");
const { test } = require("node:test");
const { startPostgres } = require("./helpers/postgres.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

test(
  "Etapa 3.3: autenticação, normalização de perfis e RBAC em PostgreSQL 17 isolado",
  { timeout: 180000 },
  async (t) => {
    const app = await loadApplication();
    const usersMod = await app.load("shared/users.js");
    const initial = {
      ...structuredClone(app.state),
      receivables: [
        {
          id: "REC-33",
          origin: "PV-33",
          value: 250,
          paidValue: 0,
          status: "Aberto",
          accountId: app.state.financialAccounts[0].id,
        },
      ],
    };
    const db = await startPostgres(initial);
    t.after(() => db.stop());

    // Mantém o cenário do Auth hospedado sem grants em auth.uid() para cimento_api.
    await db.admin.query(
      "revoke all on function auth.uid() from public, cimento_api",
    );

    const ids = {
      adminGestao: "00000000-0000-0000-0000-000000000101",
      adminGerencia: "00000000-0000-0000-0000-000000000102",
      financeiro: "00000000-0000-0000-0000-000000000103",
      estoque: "00000000-0000-0000-0000-000000000104",
      configuracoes: "00000000-0000-0000-0000-000000000105",
    };

    const seedProfiles = [
      [ids.adminGestao, "gestao@example.test", "Gestora", "  Gestão  ", {}],
      [
        ids.adminGerencia,
        "gerencia@example.test",
        "Gerente",
        "Gerência",
        { pedidos: true, extra_invalida: true, financeiro: "true" },
      ],
      [
        ids.financeiro,
        "financeiro@example.test",
        "Analista Financeiro",
        "Financeiro",
        { financeiro: true },
      ],
      [
        ids.estoque,
        "estoque@example.test",
        "Operador Estoque",
        "Estoque",
        { estoque: true },
      ],
      [
        ids.configuracoes,
        "config@example.test",
        "Operador Config",
        "Operacional",
        { configuracoes: true },
      ],
    ];

    for (const [id, email, name, role, perms] of seedProfiles) {
      await db.admin.query("insert into auth.users values ($1, $2)", [
        id,
        email,
      ]);
      await db.admin.query(
        "select public.cimento_register_member($1, $2, $3, $4, $5)",
        [id, email, name, role, perms],
      );
    }

    async function runAs(
      identity,
      callback,
      { role = "authenticated", probeRls = false, commit = false } = {},
    ) {
      const client = await db.connect("cimento-auth-rbac");
      try {
        await client.query("begin");
        if (probeRls) {
          await client.query(
            `grant usage on schema cimento_app, cimento_core to ${role}`,
          );
          await client.query(
            `grant select, insert, update, delete on cimento_core.contas_financeiras to ${role}`,
          );
        }
        await client.query(`set local role ${role}`);
        await client.query(
          "select set_config('request.jwt.claim.sub', $1, true)",
          [identity],
        );
        const result = await callback(client);
        await client.query(commit ? "commit" : "rollback");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        await client.end();
      }
    }

    async function rpc(client, name, args = []) {
      const result = await client.query(
        `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) as result`,
        args.map((value) =>
          Array.isArray(value) ? JSON.stringify(value) : value,
        ),
      );
      return result.rows[0].result;
    }

    await t.test(
      "is_admin_role em SQL coincide com shared/users.js para acentos, caixa e espaços",
      async () => {
        const samples = [
          "Gestão",
          "  Gestão  ",
          "Gerência",
          "GERÊNCIA",
          "Administrador",
          "admin",
          "Usuario",
          "Financeiro",
          "Vendas",
          "",
        ];
        for (const sample of samples) {
          const sqlResult = (
            await db.admin.query(
              "select cimento_app.is_admin_role($1) as is_admin",
              [sample],
            )
          ).rows[0].is_admin;
          assert.equal(
            sqlResult,
            usersMod.isAdministratorRole(sample),
            `Divergência para perfil ${JSON.stringify(sample)}`,
          );
        }

        const rows = (
          await db.admin.query(
            "select auth_id, role, administrator, permissions from cimento_app.members where auth_id in ($1, $2)",
            [ids.adminGestao, ids.adminGerencia],
          )
        ).rows;
        assert.equal(rows.length, 2);
        for (const row of rows) {
          assert.equal(row.administrator, true, row.role);
        }
        // Sanitização no registro remove chave desconhecida e valor não booleano ("true").
        const gerencia = rows.find((r) => r.auth_id === ids.adminGerencia);
        assert.deepEqual(gerencia.permissions, { pedidos: true });
      },
    );

    await t.test(
      "cimento_save_profiles sanitiza permissões, suporta acentos e protege ciclo de vida de admins",
      async () => {
        // Rejeita mapa de permissões não-objeto
        await runAs(ids.adminGestao, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save_profiles", [
              [
                {
                  user: ids.financeiro,
                  role: "Financeiro",
                  permissions: "all",
                },
              ],
              loaded.revision,
            ]),
            /Mapa de permissões inválido/,
          );
        });

        // Sanitiza chaves desconhecidas/valores não-booleanos e promove perfil "Gestão"
        await runAs(ids.adminGestao, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await rpc(client, "cimento_save_profiles", [
            [
              {
                user: ids.financeiro,
                name: "Analista Fin",
                role: "Gestão",
                permissions: {
                  financeiro: true,
                  chave_falsa: true,
                  estoque: "true",
                },
              },
            ],
            loaded.revision,
          ]);
          const reloaded = await rpc(client, "cimento_load");
          const finProfile = reloaded.state.usersConfig.find(
            (u) => u.authId === ids.financeiro,
          );
          assert.equal(finProfile.administrator, true);
          assert.deepEqual(finProfile.permissions, { financeiro: true });
        });

        // Bloqueia autodesativação
        await runAs(ids.adminGestao, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save_profiles", [
              [
                {
                  user: ids.adminGestao,
                  role: "Gestão",
                  active: false,
                  permissions: {},
                },
              ],
              loaded.revision,
            ]),
            /Mantenha seu acesso ativo/,
          );
        });

        // Bloqueia autorebaixamento
        await runAs(ids.adminGestao, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save_profiles", [
              [
                {
                  user: ids.adminGestao,
                  role: "Usuario",
                  permissions: { pedidos: true },
                },
              ],
              loaded.revision,
            ]),
            /Mantenha seu acesso administrador/,
          );
        });

        // Desativa usuário comum -> some de cimento_load e é bloqueado imediatamente
        await runAs(
          ids.adminGestao,
          async (client) => {
            const loaded = await rpc(client, "cimento_load");
            await rpc(client, "cimento_save_profiles", [
              [
                {
                  user: ids.estoque,
                  role: "Estoque",
                  active: false,
                  permissions: { estoque: true },
                },
              ],
              loaded.revision,
            ]);
          },
          { commit: true },
        );

        await assert.rejects(
          runAs(ids.estoque, (client) => rpc(client, "cimento_load")),
          { code: "42501" },
        );

        // Lista de ativos não inclui o desativado; reativação restaura acesso
        await runAs(
          ids.adminGestao,
          async (client) => {
            const loaded = await rpc(client, "cimento_load");
            assert.equal(
              loaded.state.usersConfig.some((u) => u.authId === ids.estoque),
              false,
            );
            await rpc(client, "cimento_save_profiles", [
              [
                {
                  user: ids.estoque,
                  role: "Estoque",
                  active: true,
                  permissions: { estoque: true },
                },
              ],
              loaded.revision,
            ]);
          },
          { commit: true },
        );

        await runAs(ids.estoque, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          assert.equal(loaded.profile.authId, ids.estoque);
        });
      },
    );

    await t.test(
      "RBAC e RLS permitem financeiro atualizar financialAccounts mas mantêm stockLockDate em configuracoes",
      async () => {
        // Fluxo real de baixa financeira com perfil financeiro (sem configuracoes)
        await runAs(ids.financeiro, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          const browser = await loadApplication();
          Object.assign(browser.state, loaded.state);
          const financeRules = await browser.load("financeiro/regras.js");
          assert.equal(
            financeRules.receiveReceivableValue(
              browser.state.receivables[0],
              250,
            ),
            true,
          );
          const nextRev = await rpc(client, "cimento_save", [
            loaded.revision,
            {
              receivables: browser.state.receivables,
              financialAccounts: browser.state.financialAccounts,
            },
          ]);
          assert.equal(Number(nextRev), Number(loaded.revision) + 1);

          // Mesmo perfil financeiro NÃO pode alterar stockLockDate nem drivers
          await assert.rejects(
            rpc(client, "cimento_save", [
              nextRev,
              { stockLockDate: "2026-12-15" },
            ]),
            { code: "42501" },
          );
        });

        await runAs(ids.financeiro, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save", [loaded.revision, { drivers: [] }]),
            { code: "42501" },
          );
        });

        // Perfil estoque continua bloqueado em stockLockDate e financialAccounts
        await runAs(ids.estoque, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save", [
              loaded.revision,
              { stockLockDate: "2026-12-15" },
            ]),
            { code: "42501" },
          );
        });

        await runAs(ids.estoque, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          await assert.rejects(
            rpc(client, "cimento_save", [
              loaded.revision,
              { financialAccounts: loaded.state.financialAccounts },
            ]),
            { code: "42501" },
          );
        });

        // Perfil configuracoes altera ambos
        await runAs(ids.configuracoes, async (client) => {
          const loaded = await rpc(client, "cimento_load");
          const rev = await rpc(client, "cimento_save", [
            loaded.revision,
            {
              stockLockDate: "2026-12-15",
              financialAccounts: loaded.state.financialAccounts,
            },
          ]);
          assert.equal(Number(rev), Number(loaded.revision) + 1);
        });

        // RLS direto sob cimento_api em contas_financeiras (cimento_core)
        for (const [identity, allowed] of [
          [ids.financeiro, true],
          [ids.configuracoes, true],
          [ids.estoque, false],
        ]) {
          const op = runAs(
            identity,
            async (client) => {
              const inserted = await client.query(
                "insert into cimento_core.contas_financeiras(codigo_legado, nome, saldo) values ('cf-33', 'Conta 33', 10) returning id",
              );
              assert.equal(inserted.rowCount, 1);
              const deleted = await client.query(
                "delete from cimento_core.contas_financeiras where id = $1",
                [inserted.rows[0].id],
              );
              assert.equal(deleted.rowCount, 1);
            },
            { role: "cimento_api", probeRls: true },
          );
          if (allowed) await op;
          else await assert.rejects(op, { code: "42501" });
        }
      },
    );

    await t.test(
      "helpers privados e ownership de cimento_api permanecem íntegros após migration 3.3",
      async () => {
        const owners = (
          await db.admin.query(`
            select p.proname, pg_get_userbyid(p.proowner) as owner
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'cimento_app'
              and p.proname in ('cimento_api_load','cimento_api_save','cimento_save_profiles','cimento_is_administrator')
            order by p.proname
          `)
        ).rows;
        assert.equal(owners.length, 4);
        for (const row of owners) {
          assert.equal(row.owner, "cimento_api", row.proname);
        }

        for (const fn of [
          "cimento_app.is_admin_role(text)",
          "cimento_app.sanitize_permissions(jsonb)",
        ]) {
          for (const role of ["anon", "authenticated", "service_role"]) {
            const allowed = (
              await db.admin.query(
                "select has_function_privilege($1, $2, 'EXECUTE') as allowed",
                [role, fn],
              )
            ).rows[0].allowed;
            assert.equal(allowed, false, `${role} não deve executar ${fn}`);
          }
          const apiAllowed = (
            await db.admin.query(
              "select has_function_privilege('cimento_api', $1, 'EXECUTE') as allowed",
              [fn],
            )
          ).rows[0].allowed;
          assert.equal(apiAllowed, true, `cimento_api deve executar ${fn}`);
        }
      },
    );
  },
);
