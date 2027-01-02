const { once } = require("node:events");
const { createApp } = require("../backend/app.js");
const { testConfig } = require("../backend/config.js");

// O teste entra pelo próprio Express, em uma porta local temporária.
async function checkLogistics({ email, password }, upstream = fetch) {
  if (!email || !password)
    throw new Error("Configure TESTE_EMAIL e TESTE_SENHA de um operador de logística de testes.");
  const server = createApp(testConfig().config, upstream).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { "X-Cimento": "1", "Content-Type": "application/json" };
  async function request(path, body) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(45000),
    });
    if (!res.ok)
      throw new Error(
        "Falha em " +
          path +
          " (HTTP " +
          res.status +
          "). Confira o perfil e a versão do banco de testes.",
      );
    return res;
  }
  try {
    await request("/logistica");
    const login = await request("/api/v1/auth/login", { email, password });
    const cookie = login.headers.get("set-cookie");
    const { tag } = await login.json();
    if (!cookie?.startsWith("__Host-cimento=") || !tag) throw new Error("Sessão de teste inválida.");
    headers.Cookie = cookie.split(";")[0];
    headers["X-Session-Tag"] = tag;
    try {
      const profile = await (await request("/api/v1/modulo")).json();
      if (
        !profile.ok ||
        profile.data?.profile?.administrator !== false ||
        profile.data?.profile?.permissions?.logistica !== true
      )
        throw new Error("Use um operador de teste de logística sem administração.");
      const result = await (
        await request("/api/v1/logistica/consulta", { mode: "page", offset: 0 })
      ).json();
      if (
        !result.ok ||
        !Array.isArray(result.data?.state?.orders) ||
        result.data.logisticsPage?.offset !== 0
      )
        throw new Error("Página de logística inválida.");
    } finally {
      const logout = await (await request("/api/v1/auth/logout", {})).json();
      if (!logout.revoked) throw new Error("Falha ao encerrar a sessão de teste.");
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
module.exports = { checkLogistics };
if (require.main === module) {
  checkLogistics({ email: process.env.TESTE_EMAIL, password: process.env.TESTE_SENHA })
    .then(() => console.log("Autenticação e consulta de logística confirmadas no Supabase de testes."))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
