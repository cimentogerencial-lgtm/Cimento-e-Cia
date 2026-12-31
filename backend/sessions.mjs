import express from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { publicSupabaseConfig } from "../supabase/functions/_shared/security.mjs";

const lifetime = 8 * 60 * 60 * 1000;
const idle = 60 * 60 * 1000;
const maxSessions = 2000;
const loginWindow = 60000;

function problem(res, status, code, message) {
  return res.status(status).json({ ok: false, error: { status, code, message } });
}

// Sessões opacas por processo. Reiniciar o servidor invalida os cookies existentes.
export function sessionRouter(env, upstream) {
  const router = express.Router({ caseSensitive: true });
  const secure = env.NODE_ENV === "production";
  const cookie = secure ? "__Host-cimento" : "cimento_sid";
  const options = { httpOnly: true, sameSite: "strict", secure, path: "/" };
  const sessions = new Map();
  const attempts = new Map();
  const parse = express.json({ limit: "8kb", inflate: false });
  let sweepAt = 0;

  function prune(now) {
    if (now < sweepAt) return;
    sweepAt = now + loginWindow;
    for (const [key, entry] of sessions)
      if (entry.end <= now || entry.active + idle <= now) sessions.delete(key);
    for (const [key, attempt] of attempts) if (attempt.end <= now) attempts.delete(key);
  }

  function current(req) {
    const prefix = cookie + "=";
    const key = req
      .get("Cookie")
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(prefix))
      ?.slice(prefix.length);
    const entry = sessions.get(key);
    if (!entry) return;
    const now = Date.now();
    if (entry.end <= now || entry.active + idle <= now) {
      sessions.delete(key);
      return;
    }
    return entry;
  }

  async function send(path, body, token) {
    const config = publicSupabaseConfig(env);
    const response = await upstream(config.url + path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        apikey: config.publishableKey,
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok)
      throw Object.assign(new Error("Falha no serviço de autenticação."), { status: response.status });
    if (response.status === 204) return {};
    return response.json();
  }

  async function tokens(grant, credentials) {
    const value = await send("/auth/v1/token?grant_type=" + grant, credentials);
    if (!value?.access_token || !value.refresh_token || !value.user?.id || !(value.expires_in > 0))
      throw new Error("Resposta de autenticação incompleta.");
    return {
      id: value.user.id,
      access: value.access_token,
      refresh: value.refresh_token,
      expires: Date.now() + value.expires_in * 1000,
    };
  }

  async function renew(entry) {
    // Uma única renovação para as requisições concorrentes da mesma sessão.
    if (!entry.renewing) {
      entry.renewing = tokens("refresh_token", { refresh_token: entry.refresh })
        .then((next) => {
          if (sessions.get(entry.key) !== entry || entry.id !== next.id)
            throw Object.assign(new Error(), { status: 401 });
          Object.assign(entry, next);
        })
        .finally(() => {
          entry.renewing = null;
        });
    }
    await entry.renewing;
  }

  const info = ({ id, tag }) => ({ id, tag });
  const expired = (res) => problem(res, 401, "SESSION_EXPIRED", "Entre novamente para continuar.");
  function sameSite(req, res, next) {
    const site = req.get("Sec-Fetch-Site");
    if (req.get("X-Cimento") !== "1" || (site && site !== "same-origin"))
      return problem(res, 403, "ORIGIN_DENIED", "Requisição não permitida.");
    next();
  }

  router.use((_req, _res, next) => {
    prune(Date.now());
    next();
  });
  router.post("/v1/auth/login", sameSite, parse, async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = req.body?.password;
    if (
      !email ||
      email.length > 320 ||
      !email.includes("@") ||
      !password ||
      typeof password !== "string" ||
      password.length > 1024
    )
      return problem(res, 400, "INVALID_LOGIN", "Informe e-mail e senha.");
    const now = Date.now();
    for (const [key, max] of [
      ["ip:" + req.ip, 60],
      ["email:" + email, 10],
    ]) {
      let counter = attempts.get(key);
      if (!counter || counter.end <= now) {
        if (attempts.size >= 10000)
          return problem(res, 429, "RATE_LIMIT", "Tente novamente em um minuto.");
        counter = { count: 0, end: now + loginWindow };
        attempts.set(key, counter);
      }
      if (++counter.count > max) {
        res.set("Retry-After", String(Math.ceil((counter.end - now) / 1000)));
        return problem(res, 429, "RATE_LIMIT", "Tente novamente em um minuto.");
      }
    }
    if (sessions.size >= maxSessions) return problem(res, 503, "BUSY", "Servidor ocupado.");
    let auth;
    try {
      auth = await tokens("password", { email, password });
    } catch (error) {
      if ([400, 401, 403].includes(error.status))
        return problem(res, 401, "invalid_credentials", "E-mail ou senha incorretos.");
      throw error;
    }
    if (sessions.size >= maxSessions) return problem(res, 503, "BUSY", "Servidor ocupado.");
    const old = current(req);
    if (old) sessions.delete(old.key);
    const entry = {
      ...auth,
      key: randomBytes(32).toString("base64url"),
      tag: randomUUID(),
      active: now,
      end: now + lifetime,
    };
    sessions.set(entry.key, entry);
    res.cookie(cookie, entry.key, { ...options, maxAge: lifetime });
    res.json(info(entry));
  });

  router.get("/v1/auth/session", sameSite, (req, res) => {
    const entry = current(req);
    return res.json(entry ? info(entry) : null);
  });

  router.post("/v1/auth/logout", sameSite, async (req, res) => {
    const entry = current(req);
    if (entry && entry.tag !== req.get("X-Session-Tag")) return expired(res);
    res.clearCookie(cookie, options);
    if (entry) {
      sessions.delete(entry.key);
      try {
        await send("/auth/v1/logout?scope=local", null, entry.access);
      } catch {
        return res.json({ revoked: false });
      }
    }
    res.json({ revoked: true });
  });

  router.use(async (req, res, next) => {
    if (req.method === "OPTIONS" || req.get("authorization")) return next();
    const entry = current(req);
    if (!entry && !req.get("X-Session-Tag")) return next();
    if (!entry || req.get("X-Session-Tag") !== entry.tag) return expired(res);
    if (
      req.get("X-Cimento") !== "1" ||
      (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")
    )
      return problem(res, 403, "ORIGIN_DENIED", "Requisição não permitida.");
    try {
      if (entry.expires <= Date.now() + 60000) await renew(entry);
    } catch (error) {
      if (![400, 401, 403].includes(error.status)) throw error;
      sessions.delete(entry.key);
      return expired(res);
    }
    if (current(req) !== entry) return expired(res);
    // Consultas automáticas não representam atividade do operador.
    if (req.get("X-Cimento-Poll") !== "1") entry.active = Date.now();
    res.locals.isActive = () => current(req) === entry;
    res.locals.session = entry;
    res.locals.renew = async (previous) => {
      if (entry.access === previous) await renew(entry);
      return entry.access;
    };
    res.locals.revoke = () => sessions.delete(entry.key);
    next();
  });

  router.post("/v1/usuarios", parse, async (req, res) => {
    const session = res.locals.session;
    if (!session) return expired(res);
    const { email, password, name, role } = req.body || {};
    try {
      const result = await send(
        "/functions/v1/manage-users",
        { email, password, name, role },
        session.access,
      );
      if (!result?.created) throw new Error();
      res.status(201).json({ created: true });
    } catch (error) {
      if ([400, 401, 403].includes(error.status))
        return problem(
          res,
          error.status,
          "CREATE_DENIED",
          "Confira as permissões e os dados de cadastro.",
        );
      throw error;
    }
  });
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large")
      return problem(res, 413, "PAYLOAD_TOO_LARGE", "Corpo da requisição acima do limite.");
    if (error.type === "entity.parse.failed") return problem(res, 400, "INVALID_JSON", "JSON inválido.");
    if (error.status === 429) return problem(res, 429, "RATE_LIMIT", "Tente novamente mais tarde.");
    return problem(res, 503, "AUTH_UNAVAILABLE", "Serviço de autenticação indisponível.");
  });
  return router;
}
