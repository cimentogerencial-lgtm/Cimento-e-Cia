const { once } = require("node:events");
const { createApp } = require("../../backend/app.mjs");

// HTTP real em porta efêmera. Somente o transporte até o Supabase é injetado.
async function startApi(t, env, upstream) {
  const server = createApp(env, upstream).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const base = "http://127.0.0.1:" + server.address().port;
  return async (request) => {
    const url = new URL(request.url);
    return fetch(base + "/api" + url.pathname + url.search, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined,
    });
  };
}
module.exports = { startApi };
