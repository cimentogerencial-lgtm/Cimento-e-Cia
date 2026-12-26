const { execFile } = require("node:child_process");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");

const host = "127.0.0.1";
const port = 8780;
const address = `http://${host}:${port}/`;
const projectRoot = join(__dirname, "../frontend");

const rootFiles = new Set([
  "index.html",
  "startup.js",
  "app.js",
  "styles.css",
  "logo-nova.jpeg",
  "supabase-config.js",
]);

const appFolders = new Set([
  "clientes",
  "configuracoes",
  "dashboard",
  "estoque",
  "financeiro",
  "fretes",
  "login",
  "logistica",
  "notas",
  "pedidos",
  "produtos",
  "relatorios",
  "shared",
]);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpeg": "image/jpeg",
};

function resolveAsset(url) {
  const pathname = url.split("?")[0];
  if (pathname === "/") return join(projectRoot, "index.html");

  const match =
    /^\/(?:(?<folder>[a-z]+)\/)?(?<file>[a-z0-9-]+\.(?:html|css|js|jpeg))$/.exec(
      pathname,
    );
  if (!match) return null;

  const { folder, file } = match.groups;
  if (folder && appFolders.has(folder)) return join(projectRoot, folder, file);
  if (!folder && rootFiles.has(file)) return join(projectRoot, file);
  return null;
}

function createLocalServer() {
  return createServer(async (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }

    const filePath = resolveAsset(request.url);
    if (!filePath) {
      response.writeHead(404).end();
      return;
    }

    try {
      const content = await readFile(filePath);
      response.writeHead(200, {
        "Content-Type": contentTypes[extname(filePath)],
        "Content-Length": content.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      if (error.code === "ENOENT") {
        response.writeHead(404).end();
        return;
      }
      console.error(error);
      response.writeHead(500).end();
    }
  });
}

function startLocalServer() {
  const server = createLocalServer();

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `A porta ${port} já está em uso. Se o Cimento & Cia já estiver aberto, acesse ${address}`,
      );
    } else {
      console.error(
        "Não foi possível iniciar o servidor local.",
        error.message,
      );
    }
    process.exitCode = 1;
  });

  server.listen(port, host, () => {
    console.log(`Cimento & Cia disponível em ${address}`);
    console.log(
      "Mantenha esta janela aberta enquanto estiver usando o sistema.",
    );

    if (process.platform === "win32" && process.argv.includes("--abrir")) {
      execFile(
        "cmd.exe",
        ["/d", "/c", "start", "", address],
        { windowsHide: true },
        (error) => {
          if (error) console.error(`Abra ${address} no navegador.`);
        },
      );
    }
  });
  return server;
}

if (require.main === module) startLocalServer();

module.exports = { createLocalServer, resolveAsset };
