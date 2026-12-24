const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const defaultDocumentPath = "empresas/cimento-e-cia";
const usage =
  "Uso: node scripts/preparar-exportacao-firestore.cjs <entrada.json|entrada.zip> <novo-diretorio-de-saida> [caminho-documento]";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJson(text, message) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(message);
  }
}

function readDocuments(input) {
  if (/\.overall_export_metadata$/i.test(input)) {
    throw new Error(
      "O arquivo .overall_export_metadata é o índice da exportação. Obtenha os documentos do Firestore em JSON antes de preparar a migração.",
    );
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      fs.readFileSync(input),
    );
  } catch (error) {
    if (error.code)
      throw new Error(
        `Não foi possível ler o arquivo de entrada (${error.code}).`,
      );
    throw new Error("O arquivo de entrada precisa estar codificado em UTF-8.");
  }

  const inputJson = parseJson(
    text,
    "A entrada não é um JSON de documentos do Firestore válido.",
  );
  if (isObject(inputJson) && inputJson.nextPageToken) {
    throw new Error(
      "A entrada ainda tem uma próxima página. Reúna todas as páginas do Firestore em um único array de documentos.",
    );
  }
  const documents = Array.isArray(inputJson) ? inputJson : inputJson?.documents;
  if (!Array.isArray(documents)) {
    throw new Error(
      "Esperado um array de documentos ou um objeto com a propriedade documents.",
    );
  }
  return documents;
}

function validDocumentPath(documentPath) {
  if (typeof documentPath !== "string") return false;
  const segments = documentPath.split("/");
  return (
    segments.length >= 2 &&
    segments.length % 2 === 0 &&
    segments.every(
      (segment) =>
        segment &&
        segment !== "." &&
        segment !== ".." &&
        !/[\\\u0000-\u001F\u007F]/.test(segment),
    )
  );
}

function indexDocuments(documents) {
  const byPath = new Map();
  let database = null;

  for (const document of documents) {
    if (!isObject(document))
      throw new Error("A exportação contém um documento inválido.");
    const name = document.name ?? document.path;
    const resource =
      typeof name === "string" &&
      /^(projects\/[^/]+\/databases\/[^/]+)\/documents\/(.*)$/.exec(name);
    if (
      !resource &&
      typeof name === "string" &&
      /^projects\/[^/]+\/databases\//.test(name)
    ) {
      throw new Error(
        "A exportação contém um nome de recurso Firestore inválido.",
      );
    }
    const documentPath = resource ? resource[2] : name;
    if (!validDocumentPath(documentPath))
      throw new Error("A exportação contém um caminho de documento inválido.");

    if (resource) {
      if (database && database !== resource[1]) {
        throw new Error(
          "A entrada mistura documentos de bancos Firestore diferentes.",
        );
      }
      database = resource[1];
    }
    if (byPath.has(documentPath))
      throw new Error("A exportação contém caminhos de documento duplicados.");

    const hasFields = Object.hasOwn(document, "fields");
    const hasData = Object.hasOwn(document, "data");
    if (
      hasFields === hasData ||
      !isObject(hasFields ? document.fields : document.data)
    ) {
      throw new Error(
        "Cada documento deve conter fields no formato REST do Firestore ou data em JSON simples.",
      );
    }
    byPath.set(documentPath, document);
  }

  return byPath;
}

function getInteger(value) {
  if (typeof value === "string" && /^-?\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) ? value : null;
}

function decodeFirestoreValue(encoded) {
  if (!isObject(encoded) || Object.keys(encoded).length !== 1) {
    throw new Error("A exportação contém um valor Firestore inválido.");
  }

  const [[type, value]] = Object.entries(encoded);
  switch (type) {
    case "nullValue":
      if (value === null) return null;
      break;
    case "booleanValue":
      if (typeof value === "boolean") return value;
      break;
    case "stringValue":
      if (typeof value === "string") return value;
      break;
    case "integerValue": {
      const integer = getInteger(value);
      if (integer !== null) return integer;
      throw new Error(
        "Há um inteiro Firestore fora da faixa segura de JSON para o sistema.",
      );
    }
    case "doubleValue":
      if (
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value))
      )
        return value;
      break;
    case "arrayValue":
      if (isObject(value) && Array.isArray(value.values ?? [])) {
        return (value.values ?? []).map(decodeFirestoreValue);
      }
      break;
    case "mapValue":
      if (isObject(value) && isObject(value.fields ?? {})) {
        return Object.fromEntries(
          Object.entries(value.fields ?? {}).map(([key, item]) => [
            key,
            decodeFirestoreValue(item),
          ]),
        );
      }
      break;
  }
  throw new Error(
    "A exportação contém um tipo ou valor Firestore que requer conversão explícita para o JSON do sistema.",
  );
}

function getField(document, name) {
  if (!document.fields)
    return Object.hasOwn(document.data, name) ? document.data[name] : undefined;
  return Object.hasOwn(document.fields, name)
    ? decodeFirestoreValue(document.fields[name])
    : undefined;
}

function requireSafeInlineNumbers(value) {
  if (
    typeof value === "number" &&
    (!Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)))
  ) {
    throw new Error(
      "O estado inline contém um número fora da faixa segura de JSON para o sistema.",
    );
  }
  if (Array.isArray(value) || isObject(value))
    Object.values(value).forEach(requireSafeInlineNumbers);
}

function readState(byPath, documentPath) {
  const main = byPath.get(documentPath);
  if (!main)
    throw new Error("O documento principal do sistema não está na exportação.");

  const revision = getField(main, "revision") ?? "";
  if (typeof revision !== "string")
    throw new Error("A revisão do documento principal é inválida.");

  const inlineState = getField(main, "state");
  const format = getField(main, "stateFormat");
  const activeChunks = new Set();
  if (inlineState !== undefined && inlineState !== null) {
    if (!isObject(inlineState))
      throw new Error(
        "O estado inline do documento principal precisa ser um objeto JSON.",
      );
    if (format === "chunks-v1") {
      throw new Error(
        "O documento principal indica estado inline e em blocos ao mesmo tempo. Extraia uma revisão consistente antes de continuar.",
      );
    }
    requireSafeInlineNumbers(inlineState);
    return {
      text: JSON.stringify(inlineState),
      state: inlineState,
      revision,
      sourceFormat: "inline",
      activeChunks,
    };
  }

  if (format !== "chunks-v1")
    throw new Error(
      "O documento principal não contém estado inline nem um manifesto chunks-v1.",
    );
  const count = getInteger(getField(main, "chunkCount"));
  const size = getInteger(getField(main, "stateSize"));
  if (!revision || count === null || count < 1 || size === null || size < 1) {
    throw new Error(
      "O manifesto chunks-v1 precisa conter revisão, quantidade de blocos e tamanho do estado válidos.",
    );
  }
  if (count >= byPath.size)
    throw new Error(
      "A exportação não contém todos os blocos indicados pelo manifesto.",
    );

  const separator = documentPath.lastIndexOf("/");
  const collection = documentPath.slice(0, separator);
  const documentId = documentPath.slice(separator + 1);
  const specifiedPrefix = getField(main, "chunkPrefix") ?? "";
  const prefix =
    specifiedPrefix === "" ? `${documentId}-chunk` : specifiedPrefix;
  if (
    typeof prefix !== "string" ||
    prefix.includes("/") ||
    !validDocumentPath(`${collection}/${prefix}`)
  ) {
    throw new Error("O prefixo dos blocos no manifesto é inválido.");
  }

  const chunks = [];
  for (let index = 0; index < count; index += 1) {
    const chunkPath = `${collection}/${prefix}-${String(index).padStart(4, "0")}`;
    const document = byPath.get(chunkPath);
    if (!document)
      throw new Error(
        `O bloco de índice ${index} indicado pelo manifesto não foi encontrado.`,
      );

    const text = getField(document, "text");
    if (
      getInteger(getField(document, "index")) !== index ||
      getField(document, "revision") !== revision ||
      typeof text !== "string"
    ) {
      throw new Error(
        `O bloco de índice ${index} tem índice, revisão ou conteúdo incompatível com o manifesto.`,
      );
    }
    activeChunks.add(chunkPath);
    chunks.push(text);
  }

  const text = chunks.join("");
  // stateSize foi gravado pelo aplicativo com String.length, em unidades UTF-16.
  if (text.length !== size)
    throw new Error(
      "O tamanho do estado recomposto difere do tamanho informado pelo manifesto.",
    );
  const state = parseJson(
    text,
    "Os blocos da revisão ativa não recompõem um JSON válido.",
  );
  if (!isObject(state))
    throw new Error("O estado recomposto precisa ser um objeto JSON.");
  return { text, state, revision, sourceFormat: format, activeChunks, prefix };
}

function summarizeSource(byPath, documentPath, snapshot) {
  const mainParent = documentPath.slice(0, documentPath.lastIndexOf("/"));
  let previousChunks = 0;
  let otherDocuments = 0;

  for (const [documentPathInExport, document] of byPath) {
    if (
      documentPathInExport === documentPath ||
      snapshot.activeChunks.has(documentPathInExport)
    )
      continue;

    const parent = documentPathInExport.slice(
      0,
      documentPathInExport.lastIndexOf("/"),
    );
    const isManifestChunk =
      snapshot.prefix &&
      documentPathInExport.startsWith(`${parent}/${snapshot.prefix}-`) &&
      /^\d{4,}$/.test(
        documentPathInExport.slice(parent.length + snapshot.prefix.length + 2),
      );
    const isSiblingChunk =
      parent === mainParent &&
      (isManifestChunk ||
        ((documentPathInExport.startsWith(`${documentPath}-chunk-`) ||
          documentPathInExport.startsWith(`${documentPath}-revision-`)) &&
          /-chunk-\d{4,}$/.test(documentPathInExport)));

    if (isSiblingChunk) {
      if (
        snapshot.sourceFormat === "chunks-v1" &&
        getField(document, "revision") === snapshot.revision
      ) {
        throw new Error(
          "A exportação contém blocos adicionais da revisão ativa que não constam do manifesto.",
        );
      }
      previousChunks += 1;
    } else {
      otherDocuments += 1;
    }
  }

  return { sourceDocumentCount: byPath.size, previousChunks, otherDocuments };
}

function writeOutput(output, state, manifest) {
  const filesCreated = [];
  try {
    fs.mkdirSync(output, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        "Informe um diretório de saída novo. O caminho escolhido já existe.",
      );
    throw new Error(
      `Não foi possível criar o diretório de saída (${error.code}).`,
    );
  }

  try {
    const files = [
      ["state.json", state],
      ["manifest.json", `${JSON.stringify(manifest, null, 2)}\n`],
    ];
    for (const [name, data] of files) {
      const destination = path.join(output, name);
      const descriptor = fs.openSync(destination, "wx", 0o600);
      filesCreated.push(destination);
      try {
        fs.writeFileSync(descriptor, data);
      } finally {
        fs.closeSync(descriptor);
      }
    }
  } catch (error) {
    for (const destination of filesCreated)
      fs.rmSync(destination, { force: true });
    fs.rmdirSync(output);
    throw new Error(`Não foi possível salvar a preparação (${error.code}).`);
  }
}

function main(args) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
    console.log(usage);
    return;
  }
  if (args.length < 2 || args.length > 3) throw new Error(usage);

  const [input, output, documentPath = defaultDocumentPath] = args;
  if (!validDocumentPath(documentPath))
    throw new Error(
      "Informe um caminho de documento Firestore válido, como empresas/cimento-e-cia.",
    );
  const byPath = indexDocuments(
    input.toLowerCase().endsWith(".zip")
      ? require("./lib/firestore-zip.cjs").readExport(input, documentPath)
      : readDocuments(input),
  );
  const snapshot = readState(byPath, documentPath);
  const data = Buffer.from(snapshot.text, "utf8");
  if (data.toString("utf8") !== snapshot.text) {
    throw new Error(
      "O estado recomposto contém caracteres que seriam alterados ao salvar em UTF-8.",
    );
  }

  const counts = Object.fromEntries(
    Object.entries(snapshot.state)
      .filter(([_key, value]) => Array.isArray(value))
      .map(([key, value]) => [key, value.length]),
  );
  const manifest = {
    schemaVersion: 1,
    documentPath,
    revision: snapshot.revision,
    sourceFormat: snapshot.sourceFormat,
    sha256: createHash("sha256").update(data).digest("hex"),
    stateBytes: data.length,
    stateLength: snapshot.text.length,
    counts,
    ...summarizeSource(byPath, documentPath, snapshot),
  };
  writeOutput(output, data, manifest);
  console.log(
    `Estado preparado: ${manifest.stateBytes} bytes em ${Object.keys(counts).length} listas de dados.`,
  );
  console.log(
    `Documentos de outras revisões: ${manifest.previousChunks}. Outros documentos fora do estado: ${manifest.otherDocuments}.`,
  );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
