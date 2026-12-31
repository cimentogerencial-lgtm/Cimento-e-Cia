const { once } = require("node:events");
const http = require("node:http");
const { duplexPair } = require("node:stream");
const { createApp } = require("../../backend/app.mjs");

// Usa o próprio parser HTTP do Node em ambientes sem sockets TCP.
function memoryRequest(server, url, options = {}) {
  const [client, peer] = duplexPair();
  server.emit("connection", peer);
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      createConnection: () => client,
      method: options.method,
      headers: { ...Object.fromEntries(new Headers(options.headers)), connection: "close" },
    });
    request.on("error", reject);
    request.on("response", async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(
          new Response(chunks.length ? Buffer.concat(chunks) : null, {
            status: response.statusCode,
            headers: response.headers,
          }),
        );
      } catch (error) {
        reject(error);
      } finally {
        client.destroy();
        peer.destroy();
      }
    });
    request.end(options.body == null ? undefined : Buffer.from(options.body));
  });
}

async function startHttp(t, app) {
  const server = http.createServer(app);
  if (process.env.CIMENTO_TEST_HTTP === "memory") {
    return { base: "http://localhost", fetch: (url, options) => memoryRequest(server, url, options) };
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return { base: "http://127.0.0.1:" + server.address().port, fetch: globalThis.fetch };
}

async function startApi(t, env, upstream) {
  const { base, fetch } = await startHttp(t, createApp(env, upstream));
  return async (request) => {
    const url = new URL(request.url);
    return fetch(base + "/api" + url.pathname + url.search, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined,
    });
  };
}
module.exports = { startApi, startHttp };
