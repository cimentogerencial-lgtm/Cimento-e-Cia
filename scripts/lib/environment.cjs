const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");
const {
  redactSecrets,
} = require("../../supabase/functions/_shared/security.mjs");

function loadServerEnvironment({
  file = resolve(__dirname, "../../.env"),
  env = process.env,
} = {}) {
  let source;
  try {
    source = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return env;
    throw new Error("Não foi possível ler o arquivo .env do servidor.");
  }
  let values;
  try {
    values = parseEnv(source);
  } catch {
    throw new Error(
      "O arquivo .env do servidor é inválido. Revise sua configuração.",
    );
  }
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(env, key)) {
      Object.defineProperty(env, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }
  return env;
}

function safeErrorMessage(error, env = process.env) {
  const secrets = Object.entries(env)
    .filter(([key]) =>
      /PASSWORD|SECRET|TOKEN|SERVICE_ROLE|DATABASE_URL|PGPASS/i.test(key),
    )
    .map(([, value]) => value);
  return redactSecrets(
    error?.message || "Falha na operação administrativa.",
    secrets,
  );
}

module.exports = { loadServerEnvironment, safeErrorMessage };
