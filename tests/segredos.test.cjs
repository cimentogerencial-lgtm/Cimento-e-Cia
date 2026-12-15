const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");
const { execFileSync } = require("node:child_process");
const security = require("../supabase/functions/_shared/security.mjs");
const {
  loadServerEnvironment,
  safeErrorMessage,
} = require("../scripts/lib/environment.cjs");
const {
  writePublicConfig,
} = require("../scripts/gerar-configuracao-publica.cjs");
const { scanText, scanRepository } = require("../scripts/auditar-segredos.cjs");
const { createLocalServer } = require("../scripts/servidor-local.cjs");
const { loadApplication } = require("./helpers/modules.cjs");

const fakeSecret = ["sb", "secret", "synthetic".repeat(5)].join("_");
const fakePassword = ["senha", "sintetica", "31"].join("-");
const jwt = (role) =>
  [
    Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
    Buffer.from(JSON.stringify({ role })).toString("base64url"),
    Buffer.from("synthetic-signature").toString("base64url"),
  ].join(".");

async function temporaryDirectory(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "cimento-secrets-test-"),
  );
  assert.equal(
    path.dirname(path.resolve(directory)),
    path.resolve(os.tmpdir()),
  );
  assert.ok(path.basename(directory).startsWith("cimento-secrets-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test(".env do servidor carrega valores sem substituir o ambiente do processo", async (t) => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, ".env");
  await fs.writeFile(
    file,
    `PGHOST=db.example.test\nPGPASSWORD="${fakePassword}"\nSUPABASE_SERVICE_ROLE_KEY=${fakeSecret}\nCIMENTO_STAGE31_CHECK=loaded\n`,
  );
  const env = { PGHOST: "configured.example.test" };
  assert.equal(loadServerEnvironment({ file, env }), env);
  assert.equal(env.PGHOST, "configured.example.test");
  assert.equal(env.PGPASSWORD, fakePassword);
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, fakeSecret);
  assert.deepEqual(
    loadServerEnvironment({ file: path.join(directory, "missing"), env: {} }),
    {},
  );
  const child = execFileSync(
    process.execPath,
    [
      "-e",
      "require(process.argv[1]).loadServerEnvironment({file:process.argv[2]}); process.stdout.write(process.env.CIMENTO_STAGE31_CHECK)",
      require.resolve("../scripts/lib/environment.cjs"),
      file,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(child, "loaded");
});

test("geração da configuração publica somente URL e chave pública e mantém arquivo anterior em caso de erro", async (t) => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, "supabase-config.js");
  const env = {
    SUPABASE_URL: "https://database.example.test/",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    SUPABASE_SERVICE_ROLE_KEY: fakeSecret,
    PGPASSWORD: fakePassword,
  };
  writePublicConfig(env, file);
  const source = await fs.readFile(file, "utf8");
  assert.equal(source.includes(fakeSecret), false);
  assert.equal(source.includes(fakePassword), false);
  const context = { window: {} };
  vm.runInNewContext(source, context);
  assert.deepEqual(Object.keys(context.window.CIMENTO_SUPABASE).sort(), [
    "enabled",
    "publishableKey",
    "url",
  ]);
  for (const key of [
    fakeSecret,
    "sb_secret_" + jwt("anon"),
    jwt("service_role"),
    jwt("authenticated"),
    "sb_publishable_SUBSTITUA",
  ]) {
    assert.throws(
      () => writePublicConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: key }, file),
      /chave pública/,
    );
    assert.equal(await fs.readFile(file, "utf8"), source);
  }
  assert.equal(
    security.publicSupabaseConfig({
      ...env,
      SUPABASE_PUBLISHABLE_KEY: jwt("anon"),
    }).publishableKey,
    jwt("anon"),
  );
  assert.throws(
    () =>
      security.publicSupabaseConfig({
        ...env,
        SUPABASE_URL: `https://user:${fakePassword}@database.example.test`,
      }),
    /sem credenciais/,
  );
  assert.throws(
    () =>
      security.publicSupabaseConfig({
        ...env,
        SUPABASE_URL: "http://remote.example.test",
      }),
    /HTTPS/,
  );
});

test("cliente rejeita chaves administrativas antes de enviar uma requisição", async () => {
  for (const key of [
    fakeSecret,
    "sb_secret_" + jwt("anon"),
    jwt("service_role"),
    jwt("authenticated"),
  ]) {
    let calls = 0;
    const app = await loadApplication({
      atob,
      fetch: async () => {
        calls++;
        throw new Error("Não deveria consultar a rede");
      },
      window: {
        CIMENTO_SUPABASE: {
          enabled: true,
          url: "https://database.example.test",
          publishableKey: key,
        },
      },
    });
    const client = await app.load("shared/supabase-client.js");
    await assert.rejects(
      client.signIn("user@example.test", fakePassword),
      /Configuração pública inválida/,
    );
    assert.equal(calls, 0);
  }
});

test("erros administrativos ocultam senhas, tokens e conexões sem perder o diagnóstico", () => {
  const env = {
    PGPASSWORD: fakePassword,
    SUPABASE_SERVICE_ROLE_KEY: fakeSecret,
  };
  const message = safeErrorMessage(
    new Error(
      `Conexão recusada ${fakePassword} ${encodeURIComponent(fakePassword)} ${fakeSecret}`,
    ),
    env,
  );
  assert.ok(message.startsWith("Conexão recusada"));
  assert.equal(message.includes(fakePassword), false);
  assert.equal(message.includes(fakeSecret), false);
  assert.equal(
    security
      .redactSecrets(`postgresql://user:${fakePassword}@db.example.test/app`)
      .includes(fakePassword),
    false,
  );
  assert.doesNotThrow(() =>
    security.redactSecrets("invalid", [String.fromCharCode(0xd800)]),
  );
  const inline = safeErrorMessage(
    new Error(
      `Argumento inválido: --password=${fakePassword} ${jwt("authenticated")}`,
    ),
    {},
  );
  assert.equal(inline.includes(fakePassword), false);
  assert.equal(inline.includes(jwt("authenticated")), false);
});

test("auditoria detecta credenciais e produz somente localizações redigidas", () => {
  const source = [
    fakeSecret,
    jwt("service_role"),
    `const password = ${JSON.stringify(fakePassword)};`,
    `postgresql://user:${fakePassword}@db.example.test/app`,
  ].join("\n");
  const findings = scanText(source);
  assert.ok(findings.some((f) => f.rule === "secret-api-key"));
  assert.ok(findings.some((f) => f.rule === "service-role-jwt"));
  assert.ok(findings.some((f) => f.rule === "literal-password"));
  assert.ok(findings.some((f) => f.rule === "database-password"));
  assert.equal(JSON.stringify(findings).includes(fakePassword), false);
  assert.equal(JSON.stringify(findings).includes(fakeSecret), false);
  assert.deepEqual(
    scanText(
      `const key = ${JSON.stringify(jwt("anon"))}; const publicKey = "sb_publishable_synthetic";`,
    ),
    [],
  );
  assert.equal(
    scanRepository(path.resolve(__dirname, "..")).findings.length,
    0,
  );
});

test("servidor público mantém arquivos de ambiente e código administrativo inacessíveis", async (t) => {
  const server = createLocalServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const file of [
    "/.env",
    "/.env.example",
    "/.git/config",
    "/scripts/lib/environment.cjs",
    "/supabase/functions/_shared/security.mjs",
    "/shared/../.env",
  ]) {
    const response = await fetch(base + file);
    assert.equal(response.status, 404, file);
  }
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
});

async function edgeFunction(values, fetcher) {
  let handler;
  const source = await fs.readFile(
    path.join(__dirname, "../supabase/functions/manage-users/index.ts"),
    "utf8",
  );
  const context = vm.createContext({
    Deno: {
      env: { get: (name) => values[name] },
      serve: (fn) => {
        handler = fn;
      },
    },
    fetch: fetcher,
    Response,
    Request,
    URL,
    Error,
    console,
  });
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source), {
    context,
  });
  await module.link(
    () =>
      new vm.SyntheticModule(
        Object.keys(security),
        function () {
          for (const key of Object.keys(security))
            this.setExport(key, security[key]);
        },
        { context },
      ),
  );
  await module.evaluate();
  return handler;
}

test("Edge Function preserva autorização e cadastro sem divulgar credenciais nos erros", async () => {
  let calls = 0;
  const unavailable = await edgeFunction({}, async () => {
    calls++;
  });
  assert.equal(
    (
      await unavailable(
        new Request("https://function.example.test", { method: "POST" }),
      )
    ).status,
    500,
  );
  assert.equal(calls, 0);
  let administrator = true;
  let failCreation = true;
  const requests = [];
  const handler = await edgeFunction(
    {
      SUPABASE_URL: "https://database.example.test",
      SUPABASE_SERVICE_ROLE_KEY: fakeSecret,
    },
    async (url, options) => {
      const route = new URL(url).pathname;
      requests.push({ route, ...options });
      if (route === "/auth/v1/user") return Response.json({ id: "synthetic" });
      if (route === "/rest/v1/rpc/cimento_is_administrator")
        return Response.json(administrator);
      if (failCreation)
        return Response.json(
          { message: `Falha ${fakeSecret} ${fakePassword} synthetic-token` },
          { status: 400 },
        );
      if (route === "/auth/v1/admin/users")
        return Response.json({ id: "created-user" });
      if (route === "/rest/v1/rpc/cimento_register_member")
        return Response.json(null);
      throw new Error("Rota inesperada");
    },
  );
  const request = () =>
    new Request("https://function.example.test", {
      method: "POST",
      headers: {
        Authorization: "Bearer synthetic-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Usuário fictício",
        email: " User@Example.test ",
        password: fakePassword,
        role: "Usuario",
      }),
    });
  const response = await handler(request());
  assert.equal(response.status, 400);
  const result = await response.text();
  assert.equal(result.includes(fakeSecret), false);
  assert.equal(result.includes(fakePassword), false);
  assert.equal(result.includes("synthetic-token"), false);
  assert.ok(result.includes("REDACTED"));

  failCreation = false;
  const created = await handler(request());
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), { created: true });
  const registration = requests.find(
    (entry) => entry.route === "/rest/v1/rpc/cimento_register_member",
  );
  assert.deepEqual(JSON.parse(registration.body), {
    p_auth_id: "created-user",
    p_email: "user@example.test",
    p_name: "Usuário fictício",
    p_role: "Usuario",
    p_permissions: {},
  });

  administrator = false;
  const before = requests.length;
  const denied = await handler(request());
  assert.equal(denied.status, 403);
  assert.equal(requests.length - before, 2);
  assert.ok(
    requests.slice(before).every((entry) => !entry.route.includes("/admin/")),
  );
});
