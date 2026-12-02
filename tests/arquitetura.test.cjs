const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile, readdir } = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");

test("módulos de negócio não importam telas e o aplicativo permanece sem ciclos", async () => {
  const root = path.resolve(__dirname, "..");
  const files = (await readdir(root, { recursive: true })).filter(
    (file) =>
      file.endsWith(".js") &&
      !file.startsWith("node_modules") &&
      !file.startsWith(".git"),
  );
  const graph = new Map();
  for (const file of files) {
    const module = new vm.SourceTextModule(
      await readFile(path.join(root, file), "utf8"),
    );
    graph.set(
      file.replaceAll("\\", "/"),
      module.dependencySpecifiers.map((specifier) =>
        path
          .relative(root, path.resolve(root, path.dirname(file), specifier))
          .replaceAll("\\", "/"),
      ),
    );
  }
  const services = new Set(
    [...graph.keys()].filter(
      (file) =>
        /\/regras\.js$/.test(file) ||
        [
          "clientes/cadastro.js",
          "clientes/consulta.js",
          "estoque/alocacoes.js",
          "estoque/quantidades.js",
          "estoque/saldos.js",
          "estoque/razao.js",
          "pedidos/emissao.js",
          "pedidos/edicao.js",
          "relatorios/consultas.js",
          "dashboard/cargas.js",
        ].includes(file),
    ),
  );
  const base = new Set([
    "shared/store.js",
    "shared/format.js",
    "shared/session.js",
  ]);
  for (const file of services) {
    for (const target of graph.get(file))
      assert.ok(
        services.has(target) || base.has(target),
        `${file} importa camada de interface/infraestrutura: ${target}`,
      );
    const source = await readFile(path.join(root, file), "utf8");
    assert.doesNotMatch(
      source,
      /\b(?:document|window)\s*\./,
      `${file} acessa interface diretamente`,
    );
  }
  assert.deepEqual(graph.get("shared/store.js"), []);
  const active = new Set(),
    complete = new Set();
  function visit(file, route = []) {
    assert.ok(!active.has(file), `Ciclo: ${[...route, file].join(" -> ")}`);
    if (complete.has(file)) return;
    active.add(file);
    for (const target of graph.get(file)) {
      assert.ok(graph.has(target), `${file}: import ausente ${target}`);
      visit(target, [...route, file]);
    }
    active.delete(file);
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file);
});
