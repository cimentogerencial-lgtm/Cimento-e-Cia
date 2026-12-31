// Utilitários de servidor: este diretório não é servido pelo frontend.
export function redactSecrets(message, secrets = []) {
  let text = String(message || "Falha na operação.");
  const values = new Set();
  for (const secret of secrets) {
    if (typeof secret !== "string" || !secret) continue;
    values.add(secret);
    try {
      values.add(encodeURIComponent(secret));
    } catch {
      /* UTF-16 inválido continua oculto pelo valor original. */
    }
  }
  for (const value of [...values].sort((a, b) => b.length - a.length)) {
    text = text.split(value).join("[REDACTED]");
  }
  return text
    .replace(/\bsb_secret_[A-Za-z0-9_-]+\b/g, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]")
    .replace(
      /(\b(?:password|senha|PGPASSWORD|access_token|refresh_token)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED_DATABASE_URL]");
}

export function jwtRole(key) {
  if (typeof key !== "string" || key.split(".").length !== 3) return null;
  try {
    const part = key.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    return JSON.parse(atob(part)).role || null;
  } catch {
    return null;
  }
}

export function publicSupabaseConfig(env) {
  const url = String(env.SUPABASE_URL || "").trim();
  const key = String(env.SUPABASE_PUBLISHABLE_KEY || "").trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Configure SUPABASE_URL com a URL pública do projeto.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (
    (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !["", "/"].includes(parsed.pathname)
  ) {
    throw new Error(
      "SUPABASE_URL deve ser uma origem HTTPS sem credenciais ou parâmetros; HTTP é permitido somente em localhost.",
    );
  }
  if (
    key.startsWith("sb_secret_") ||
    ((!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) || /substitua|placeholder/i.test(key)) &&
      jwtRole(key) !== "anon")
  ) {
    throw new Error(
      "Configure SUPABASE_PUBLISHABLE_KEY com uma chave pública; credenciais administrativas são proibidas no frontend.",
    );
  }
  return { enabled: true, url: parsed.origin, publishableKey: key };
}

export function readServerSupabaseConfig(get) {
  const url = String(get("SUPABASE_URL") || "").trim();
  const key = String(get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  try {
    const parsed = new URL(url);
    if (
      (parsed.protocol !== "https:" &&
        !(
          parsed.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]", "kong", "supabase_kong"].includes(parsed.hostname)
        )) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      !["", "/"].includes(parsed.pathname) ||
      (!key.startsWith("sb_secret_") && jwtRole(key) !== "service_role")
    ) {
      throw new Error();
    }
    return { url: parsed.origin, key };
  } catch {
    throw new Error(
      "Configuração do servidor inválida. Confira SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente da função.",
    );
  }
}
