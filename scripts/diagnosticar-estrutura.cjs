// Uso: node --experimental-vm-modules scripts/diagnosticar-estrutura.cjs
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");

async function main() {
  const root = path.resolve(__dirname, "../frontend");
  const files = (await fs.readdir(root, { recursive: true }))
    .filter((file) => file.endsWith(".js"))
    .map((file) => file.split(path.sep).join("/"))
    .sort();
  const modules = new Map();
  const records = [];
  for (const file of files) {
    const absolute = path.join(root, file);
    const source = await fs
      .readFile(absolute, "utf8")
      .then((text) => text.replace(/\r\n/g, "\n"));
    const module = new vm.SourceTextModule(source, { identifier: absolute });
    modules.set(absolute, module);
    records.push({
      file: file.replaceAll("\\", "/"),
      bytes: Buffer.byteLength(source),
      lines: source.split(/\r?\n/).length,
      imports: module.dependencySpecifiers.map((specifier) =>
        path
          .relative(root, path.resolve(path.dirname(absolute), specifier))
          .replaceAll("\\", "/"),
      ),
      stateKeys: [
        ...new Set(
          [...source.matchAll(/\bstate\.(\w+)/g)].map((match) => match[1]),
        ),
      ].sort(),
    });
  }
  await modules.get(path.join(root, "app.js")).link((specifier, parent) => {
    const target = path.resolve(path.dirname(parent.identifier), specifier);
    if (!modules.has(target)) throw new Error(`Import ausente: ${target}`);
    return modules.get(target);
  });

  // Componentes fortemente conexos revelam módulos que dependem uns dos outros.
  const graph = new Map(records.map((record) => [record.file, record.imports]));
  const indexes = new Map(),
    low = new Map(),
    stack = [],
    active = new Set(),
    cycles = [];
  let index = 0;
  function visit(file) {
    indexes.set(file, index);
    low.set(file, index++);
    stack.push(file);
    active.add(file);
    for (const target of graph.get(file) || []) {
      if (!indexes.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (active.has(target))
        low.set(file, Math.min(low.get(file), indexes.get(target)));
    }
    if (low.get(file) !== indexes.get(file)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1) cycles.push(component.sort());
  }
  for (const file of graph.keys()) if (!indexes.has(file)) visit(file);
  const report = {
    moduleCount: records.length,
    applicationModuleCount: [...modules.values()].filter(
      (module) => module.status === "linked",
    ).length,
    importCount: records.reduce(
      (total, record) => total + record.imports.length,
      0,
    ),
    cyclicGroups: cycles,
    modules: records,
  };
  await fs.mkdir(path.join(root, "../docs"), { recursive: true });
  await fs.writeFile(
    path.join(root, "../docs", "estrutura-modulos.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    `${report.moduleCount} módulos válidos; ${report.applicationModuleCount} conectados ao app; ${report.importCount} importações; ${cycles.length} grupo(s) com ciclos.`,
  );
  console.log(
    "Mapa de dependências e referências ao estado: docs/estrutura-modulos.json",
  );
  if (cycles.length)
    throw new Error(
      "Dependência circular detectada. Consulte cyclicGroups no mapa.",
    );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
