import express from "express";
import { fileURLToPath } from "node:url";
import { sessionRouter } from "./sessions.mjs";
import { createApiRouter } from "./api/router.mjs";

const frontend = fileURLToPath(new URL("../frontend/", import.meta.url));

export function createApp(env, upstream = fetch) {
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.use((_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://brasilapi.com.br; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  app.use("/api", sessionRouter(env, upstream), createApiRouter(express, env, upstream));
  // Mantenha scripts administrativos, mapas de código e configurações fora das rotas estáticas.
  app.use((req, res, next) => {
    if (req.path !== "/" && !/^\/(?:[a-z]+\/)?[a-z0-9-]+\.(?:html|css|js|jpeg)$/.test(req.path))
      return res.sendStatus(404);
    next();
  });
  app.use(
    express.static(frontend, {
      dotfiles: "ignore",
      redirect: false,
      cacheControl: false,
      etag: false,
    }),
  );
  app.use((_req, res) => res.sendStatus(404));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.sendStatus(500);
  });
  return app;
}
