import { readFileSync } from "node:fs";
import { publicSupabaseConfig } from "../supabase/functions/_shared/security.mjs";

export function readConfig(env) {
  const production = env.NODE_ENV === "production";
  const local =
    !production && !env.SUPABASE_URL && !env.SUPABASE_PUBLISHABLE_KEY
      ? JSON.parse(
          readFileSync(new URL("./local.json", import.meta.url), "utf8"),
        )
      : {};
  const config = {
    SUPABASE_URL: env.SUPABASE_URL || local.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY:
      env.SUPABASE_PUBLISHABLE_KEY || local.SUPABASE_PUBLISHABLE_KEY,
  };
  publicSupabaseConfig(config);
  const port = Number(env.PORT || 8780);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("PORT inválida.");
  return { config, port, host: production ? "0.0.0.0" : "127.0.0.1" };
}
