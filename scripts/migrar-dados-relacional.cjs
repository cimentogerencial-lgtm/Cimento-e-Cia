const { Client } = require("pg");
const {
  loadServerEnvironment,
  safeErrorMessage,
} = require("./lib/environment.cjs");

function parseCliArgs(argv = process.argv.slice(2)) {
  const options = {
    mode: "simular",
    origem: "cimento_app",
    batchId: null,
  };

  for (const arg of argv) {
    if (arg === "--aplicar") {
      options.mode = "aplicar";
    } else if (arg === "--verificar") {
      options.mode = "verificar";
    } else if (arg === "--simular" || arg === "--dry-run") {
      options.mode = "simular";
    } else if (arg.startsWith("--origem=")) {
      options.origem = arg.slice("--origem=".length).trim();
    } else if (arg.startsWith("--lote=")) {
      const raw = arg.slice("--lote=".length).trim();
      if (!/^\d+$/.test(raw)) {
        throw new Error(
          "O parâmetro --lote deve ser um número inteiro positivo.",
        );
      }
      options.batchId = Number(raw);
    } else {
      throw new Error(
        `Argumento inválido: ${arg}. Uso: node scripts/migrar-dados-relacional.cjs [--simular|--aplicar|--verificar] [--origem=cimento_app|cimento_migration] [--lote=<id>]`,
      );
    }
  }

  if (!["cimento_app", "cimento_migration"].includes(options.origem)) {
    throw new Error(
      "Origem inválida. Use --origem=cimento_app ou --origem=cimento_migration.",
    );
  }

  return options;
}

function buildClientConfig(env = process.env) {
  if (env.DATABASE_URL) {
    return {
      connectionString: env.DATABASE_URL,
      ssl:
        env.PGSSLMODE === "disable"
          ? false
          : { rejectUnauthorized: env.PGSSLMODE === "verify-full" },
    };
  }
  if (!["PGHOST", "PGDATABASE", "PGUSER"].every((key) => env[key])) {
    throw new Error(
      "Configure DATABASE_URL ou PGHOST, PGDATABASE e PGUSER no ambiente antes de executar a migração relacional.",
    );
  }
  return {
    host: env.PGHOST,
    port: env.PGPORT ? Number(env.PGPORT) : 5432,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
    ssl:
      env.PGSSLMODE === "disable"
        ? false
        : env.PGSSLMODE
          ? { rejectUnauthorized: env.PGSSLMODE === "verify-full" }
          : undefined,
  };
}

async function runRelationalMigration(client, { mode, origem, batchId }) {
  if (mode === "verificar") {
    const result = await client.query(
      "select cimento_core.validar_integridade_migracao($1, $2) as relatorio",
      [origem, batchId],
    );
    return { modo: mode, ...result.rows[0].relatorio };
  }

  await client.query("begin");
  try {
    const result = await client.query(
      "select cimento_core.migrar_legado_para_core($1, $2) as relatorio",
      [origem, batchId],
    );
    const report = result.rows[0].relatorio;
    if (mode === "simular") {
      await client.query("rollback");
      return { modo: mode, revertido: true, ...report };
    }
    if (report?.integridade_ok !== true) {
      await client.query("rollback");
      throw new Error(
        `Integridade pós-carga reprovada; transação revertida. Relatório: ${JSON.stringify(report)}`,
      );
    }
    await client.query("commit");
    return { modo: mode, revertido: false, ...report };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}

async function main() {
  loadServerEnvironment();
  const options = parseCliArgs();
  const client = new Client(buildClientConfig());
  await client.connect();
  try {
    const summary = await runRelationalMigration(client, options);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.integridade_ok !== true) {
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(safeErrorMessage(error));
    process.exitCode = 1;
  });
}

module.exports = {
  buildClientConfig,
  parseCliArgs,
  runRelationalMigration,
};
