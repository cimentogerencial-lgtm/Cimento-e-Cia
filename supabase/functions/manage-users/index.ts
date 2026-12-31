import { readServerSupabaseConfig, redactSecrets } from "../_shared/security.mjs";

const allowedOrigin = Deno.env.get("ALLOWED_ORIGIN");
const headers = {
  "Cache-Control": "no-store",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  ...(allowedOrigin && allowedOrigin !== "*"
    ? { "Access-Control-Allow-Origin": allowedOrigin, Vary: "Origin" }
    : {}),
};

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  if (origin && (origin !== allowedOrigin || origin === "null"))
    return new Response(null, { status: 403, headers });
  if (request.method === "OPTIONS") return new Response(null, { headers });
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const authorization = request.headers.get("Authorization") || "";
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  let config;
  try {
    config = readServerSupabaseConfig((name: string) => Deno.env.get(name));
  } catch {
    return reply(
      {
        message: "Configuração do servidor indisponível. Contate o administrador.",
      },
      500,
    );
  }
  if (!/^Bearer\s+\S+$/i.test(authorization.trim())) {
    return reply({ message: "Token de autenticação ausente ou inválido." }, 401);
  }
  const { url, key } = config;
  let passwordToRedact = "";
  async function call(path: string, token: string, body?: unknown) {
    const response = await fetch(url + path, {
      redirect: "error",
      method: body === undefined ? "GET" : "POST",
      headers: {
        apikey: key,
        Authorization: token,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const data = text.trim() ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(data?.msg || data?.message || "Falha ao cadastrar acesso.");
    return data;
  }
  try {
    // Token validado pelo Auth e autorização consultada no banco em toda chamada.
    await call("/auth/v1/user", authorization);
    const administrator = await call("/rest/v1/rpc/cimento_is_administrator", authorization, {});
    if (administrator !== true)
      return reply({ message: "Somente administradores podem criar acessos." }, 403);
  } catch {
    return reply({ message: "Acesso administrador necessário." }, 403);
  }
  try {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ message: "Corpo da requisição JSON inválido." }, 400);
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return reply({ message: "Corpo da requisição JSON inválido." }, 400);
    }
    const { name, email, password, role } = payload as Record<string, unknown>;
    if (typeof password === "string") passwordToRedact = password;
    const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    const cleanName = typeof name === "string" ? name.trim() : "";
    const cleanRole = typeof role === "string" ? role.trim() : "";
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
      cleanEmail.length > 320 ||
      cleanName.length > 180 ||
      cleanRole.length > 80 ||
      !cleanName ||
      typeof password !== "string" ||
      !password.trim() ||
      password.length < 8 ||
      password.length > 128 ||
      typeof role !== "string"
    ) {
      return reply(
        {
          message: "Informe nome, e-mail válido, perfil e senha com 8 a 128 caracteres.",
        },
        400,
      );
    }
    const account = await call("/auth/v1/admin/users", "Bearer " + key, {
      email: cleanEmail,
      password,
      email_confirm: true,
    });
    const userId = account.id || account.user?.id;
    if (!userId) throw new Error("O Auth não confirmou o cadastro.");
    try {
      await call("/rest/v1/rpc/cimento_register_member", "Bearer " + key, {
        p_auth_id: userId,
        p_email: cleanEmail,
        p_name: cleanName,
        p_role: cleanRole || "Usuario",
        p_permissions: {},
      });
    } catch (error) {
      // Compensa a criação do Auth quando o vínculo do banco falha.
      const rollback = await fetch(url + "/auth/v1/admin/users/" + userId, {
        method: "DELETE",
        redirect: "error",
        headers: { apikey: key, Authorization: "Bearer " + key },
      });
      if (!rollback.ok) console.error("Cadastro de Auth requer revisão administrativa.", userId);
      throw error;
    }
    return reply({ created: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível cadastrar.";
    return reply(
      {
        message: redactSecrets(message, [
          key,
          authorization,
          authorization.replace(/^Bearer\s+/i, ""),
          passwordToRedact,
        ]),
      },
      400,
    );
  }
});
