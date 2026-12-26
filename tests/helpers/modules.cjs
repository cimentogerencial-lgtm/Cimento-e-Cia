const { readFile } = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");

async function loadApplication(overrides = {}) {
  const storage = () => {
    const values = new Map();
    return {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    };
  };
  const context = vm.createContext({
    console,
    structuredClone,
    AbortController,
    localStorage: storage(),
    sessionStorage: storage(),
    crypto: { randomUUID },
    window: { addEventListener() {}, dispatchEvent() {} },
    CustomEvent: class {
      constructor(type, data) {
        this.type = type;
        this.detail = data?.detail;
      }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    ...overrides,
  });
  const cache = new Map();
  const root = path.resolve(__dirname, "../../frontend");
  async function get(file) {
    if (!cache.has(file))
      cache.set(
        file,
        readFile(file, "utf8").then(
          (source) =>
            new vm.SourceTextModule(source, {
              context,
              identifier: file,
              initializeImportMeta(meta) {
                meta.url = pathToFileURL(file).href;
              },
            }),
        ),
      );
    return cache.get(file);
  }
  async function load(file) {
    const module = await get(path.resolve(root, file));
    if (module.status === "unlinked")
      await module.link((specifier, parent) =>
        get(path.resolve(path.dirname(parent.identifier), specifier)),
      );
    if (module.status === "linked") await module.evaluate();
    return module.namespace;
  }
  const { state, emptyStateTemplate } = await load("shared/store.js");
  function reset() {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, structuredClone(emptyStateTemplate));
  }
  return { state, load, reset, context };
}

module.exports = { loadApplication };
