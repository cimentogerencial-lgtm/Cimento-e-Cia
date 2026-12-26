const { writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const {
  publicSupabaseConfig,
} = require("../supabase/functions/_shared/security.mjs");
const {
  loadServerEnvironment,
  safeErrorMessage,
} = require("./lib/environment.cjs");

function writePublicConfig(
  env,
  file = resolve(__dirname, "../frontend/supabase-config.js"),
) {
  // A lista de campos é fixa: nenhuma outra variável do ambiente é serializada.
  const config = publicSupabaseConfig(env);
  writeFileSync(
    file,
    `window.CIMENTO_SUPABASE = ${JSON.stringify(config, null, 2)};\n`,
    "utf8",
  );
  return { configured: true };
}

if (require.main === module) {
  try {
    writePublicConfig(loadServerEnvironment());
    console.log(
      "supabase-config.js gerado somente com a configuração pública.",
    );
  } catch (error) {
    console.error(safeErrorMessage(error));
    process.exitCode = 1;
  }
}

module.exports = { writePublicConfig };
