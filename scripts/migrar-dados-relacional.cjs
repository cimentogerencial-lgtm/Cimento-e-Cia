const { Client } = require("pg");
const {
  loadServerEnvironment,
  safeErrorMessage,
} = require("./lib/environment.cjs");

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");

function parseCliArgs(argv = process.argv.slice(2)) {
  const [directory, mode = "--simular"] = argv;
  if (
    !directory ||
    directory.startsWith("-") ||
    argv.length > 2 ||
    !["--simular", "--aplicar", "--verificar"].includes(mode)
  ) {
    throw new Error(
      "Uso: npm run migrate:relational -- <diretório preparado> [--simular|--aplicar|--verificar]",
    );
  }
  return { directory, mode: mode.slice(2) };
}

function loadSnapshot(directory) {
  const raw = readFileSync(join(directory, "state.json"), "utf8");
  const m = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (
    m.documentPath !== "empresas/cimento-e-cia" ||
    m.schemaVersion !== 1 ||
    m.stateLength !== raw.length ||
    m.stateBytes !== Buffer.byteLength(raw) ||
    m.sha256 !== createHash("sha256").update(raw).digest("hex")
  ) {
    throw new Error("O arquivo não confere com o manifesto do Cimento e Cia.");
  }
  return raw;
}

function buildClientConfig(env = process.env) {
  if (env.DATABASE_URL) {
    return {
      connectionString: env.DATABASE_URL,
      ssl: env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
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
    ssl: env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
  };
}

async function runRelationalMigration(client, { mode, raw }) {
  if (!["aplicar", "simular", "verificar"].includes(mode))
    throw new Error("Modo inválido");
  const digest = createHash("sha256").update(raw).digest("hex");
  await client.query("begin");
  try {
    const result =
      mode === "verificar"
        ? await client.query(
            "select cimento_core.validar_integridade_migracao($1::jsonb) as report",
            [raw],
          )
        : await client.query(
            "select cimento_core.importar_firestore($1,$2) as report",
            [raw, digest],
          );
    const report = result.rows[0].report;
    if (mode === "aplicar" && report.integridade_ok !== true)
      throw new Error("Carga recusada");
    await client.query(mode === "aplicar" ? "commit" : "rollback");
    return { modo: mode, revertido: mode !== "aplicar", ...report };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}

async function main() {
  loadServerEnvironment();
  const options = parseCliArgs();
  options.raw = loadSnapshot(options.directory);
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
  loadSnapshot,
  buildClientConfig,
  parseCliArgs,
  runRelationalMigration,
};
