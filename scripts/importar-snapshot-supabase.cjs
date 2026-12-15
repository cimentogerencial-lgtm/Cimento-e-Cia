const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  loadServerEnvironment,
  safeErrorMessage,
} = require("./lib/environment.cjs");

function readSnapshot(directory) {
  const stateBytes = readFileSync(join(directory, "state.json"));
  const manifestBytes = readFileSync(join(directory, "manifest.json"));
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let rawState;
  let state;
  let manifest;

  try {
    rawState = decoder.decode(stateBytes);
    state = JSON.parse(rawState);
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch {
    throw new Error(
      "O estado e o manifesto precisam ser arquivos JSON válidos em UTF-8.",
    );
  }

  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    !manifest ||
    manifest.schemaVersion !== 1
  ) {
    throw new Error("Formato de estado ou versão do manifesto inválida.");
  }

  if (
    typeof manifest.documentPath !== "string" ||
    !manifest.documentPath ||
    (manifest.revision !== null && typeof manifest.revision !== "string") ||
    !["inline", "chunks-v1"].includes(manifest.sourceFormat)
  ) {
    throw new Error("Identificação da origem inválida no manifesto.");
  }

  const sha256 = createHash("sha256").update(stateBytes).digest("hex");
  if (
    manifest.sha256 !== sha256 ||
    manifest.stateBytes !== stateBytes.length ||
    manifest.stateLength !== rawState.length
  ) {
    throw new Error("O SHA-256 ou o tamanho do estado diverge do manifesto.");
  }

  const counts = Object.fromEntries(
    Object.entries(state)
      .filter(([, value]) => Array.isArray(value))
      .map(([key, value]) => [key, value.length]),
  );
  if (!sameCounts(manifest.counts, counts)) {
    throw new Error("A contagem de registros diverge do manifesto.");
  }

  return { stateBytes, manifestBytes, sha256, counts };
}

function sameCounts(actual, expected) {
  return (
    Boolean(actual) &&
    typeof actual === "object" &&
    !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, count]) => Object.hasOwn(actual, key) && actual[key] === count,
    )
  );
}

function importSnapshot(snapshot) {
  if (!["PGHOST", "PGDATABASE", "PGUSER"].every((name) => process.env[name])) {
    throw new Error(
      "Configure PGHOST, PGDATABASE e PGUSER para identificar o Postgres de destino.",
    );
  }

  const state = snapshot.stateBytes.toString("base64");
  const manifest = snapshot.manifestBytes.toString("base64");
  const sql = [
    "\\set VERBOSITY terse",
    "SELECT cimento_migration.import_firestore_snapshot(",
    `  convert_from(decode('${state}', 'base64'), 'UTF8'),`,
    `  convert_from(decode('${manifest}', 'base64'), 'UTF8')::jsonb`,
    ");",
  ].join("\n");

  const result = spawnSync(
    "psql",
    ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"],
    {
      input: sql,
      encoding: "utf8",
      env: {
        ...process.env,
        PGCLIENTENCODING: "UTF8",
        PGCONNECT_TIMEOUT: process.env.PGCONNECT_TIMEOUT || "15",
        PGSSLMODE: process.env.PGSSLMODE || "require",
      },
      windowsHide: true,
    },
  );

  if (result.error?.code === "ENOENT") {
    throw new Error(
      "Instale o cliente PostgreSQL psql para aplicar a importação.",
    );
  }
  if (result.error || result.status !== 0) {
    throw new Error(
      "O Postgres não confirmou a importação. Confira a conexão e a migração SQL do destino.",
    );
  }

  let summary;
  try {
    summary = JSON.parse(result.stdout);
  } catch {
    throw new Error("O banco retornou uma resposta de verificação inválida.");
  }

  if (
    summary?.verified !== true ||
    summary.sha256 !== snapshot.sha256 ||
    !sameCounts(summary.counts, snapshot.counts)
  ) {
    throw new Error(
      "O banco não confirmou a mesma assinatura e contagem do estado de origem.",
    );
  }

  return { batchId: summary.batchId, imported: summary.imported === true };
}

function main() {
  loadServerEnvironment();
  const [directory, option, ...extra] = process.argv.slice(2);
  if (!directory || (option && option !== "--aplicar") || extra.length) {
    throw new Error(
      "Uso: node scripts/importar-snapshot-supabase.cjs <pasta-do-snapshot> [--aplicar]",
    );
  }

  const snapshot = readSnapshot(directory);
  const result = option === "--aplicar" ? importSnapshot(snapshot) : {};
  console.log(
    JSON.stringify(
      {
        verified: true,
        sha256: snapshot.sha256,
        counts: snapshot.counts,
        ...result,
      },
      null,
      2,
    ),
  );
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(safeErrorMessage(error));
    process.exitCode = 1;
  }
}

module.exports = { readSnapshot, importSnapshot };
