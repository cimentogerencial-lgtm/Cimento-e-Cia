const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createHash } = require("node:crypto");
const { Client } = require("pg");
const exec = promisify(execFile);

async function startPostgres(initialState) {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const binaries = await import(
    `@embedded-postgres/${platform}-${process.arch}`
  );
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "cimento-postgres-test-"),
  );
  const safeDirectory = path.resolve(directory);
  if (
    path.dirname(safeDirectory) !== path.resolve(os.tmpdir()) ||
    !path.basename(safeDirectory).startsWith("cimento-postgres-test-")
  )
    throw new Error("Diretório de testes fora da área temporária esperada.");
  const data = path.join(safeDirectory, "data");
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const options = { windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 };
  let started = false,
    child;
  const clients = new Set();
  async function stop() {
    await Promise.all([...clients].map((client) => client.end()));
    if (started) {
      await exec(
        binaries.pg_ctl,
        ["-D", data, "-m", "fast", "-w", "stop"],
        options,
      );
      started = false;
    }
    // O destino absoluto foi conferido antes de criar o cluster; não recebe entrada externa.
    await fs.rm(safeDirectory, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 200,
    });
  }
  async function connect(application_name = "cimento-test") {
    const client = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "postgres",
      application_name,
    });
    await client.connect();
    clients.add(client);
    const end = client.end.bind(client);
    client.end = async () => {
      clients.delete(client);
      await end();
    };
    return client;
  }
  try {
    await exec(
      binaries.initdb,
      [
        "-D",
        data,
        "-U",
        "postgres",
        "--auth=trust",
        "--encoding=UTF8",
        "--locale=C",
        "--no-sync",
      ],
      options,
    );
    if (platform === "windows") {
      child = require("node:child_process").spawn(
        binaries.postgres,
        ["-D", data, "-h", "127.0.0.1", "-p", String(port), "-F"],
        { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
      );
      child.stderr.resume();
      started = true;
      for (let i = 0; i < 150; i++) {
        if (child.exitCode !== null)
          throw new Error("PostgreSQL local encerrou.");
        try {
          await (await connect()).end();
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    } else
      await exec(
        binaries.pg_ctl,
        [
          "-D",
          data,
          "-l",
          path.join(safeDirectory, "server.log"),
          "-o",
          `-h 127.0.0.1 -p ${port} -F`,
          "-w",
          "start",
        ],
        options,
      );
    started = true;
    const admin = await connect();
    // Apenas os contratos do Auth usados pelo SQL da aplicação são simulados.
    await admin.query(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`);
    const root = path.resolve(__dirname, "../..");
    const migrations = path.join(root, "supabase/migrations");
    for (const file of (await fs.readdir(migrations))
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      try {
        await admin.query(
          await fs.readFile(path.join(migrations, file), "utf8"),
        );
      } catch (e) {
        console.error(file, e.position);
        throw e;
      }
    }
    if (initialState) {
      const raw = JSON.stringify(initialState);
      await admin.query("select cimento_core.importar_firestore($1,$2)", [
        raw,
        createHash("sha256").update(raw).digest("hex"),
      ]);
    }
    return { connect, admin, stop, port };
  } catch (error) {
    await stop().catch((cleanup) => {
      error.message += `; limpeza: ${cleanup.message}`;
    });
    throw error;
  }
}

module.exports = { startPostgres };
