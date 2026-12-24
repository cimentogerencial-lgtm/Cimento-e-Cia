const fs = require("node:fs");
const { inflateRawSync, crc32 } = require("node:zlib");
const decoder = new TextDecoder("utf8", { fatal: true });
function check(ok, message = "Exportação Firestore inválida ou incompleta.") {
  if (!ok) throw new Error(message);
}

// ZIP clássico. Nenhum nome do arquivo é usado como caminho de saída.
function* files(zip) {
  const end = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
  check(end >= 0 && end + 22 + zip.readUInt16LE(end + 20) === zip.length);
  let offset = zip.readUInt32LE(end + 16);
  const files = new Map();
  let metadata;
  for (let n = 0; n < zip.readUInt16LE(end + 10); n++) {
    const h = zip.subarray(offset);
    check(h.readUInt32LE() === 0x02014b50);
    const size = h.readUInt16LE(28);
    const name = h.toString("utf8", 46, 46 + size);
    offset += 46 + size + h.readUInt16LE(30) + h.readUInt16LE(32);
    if (name.endsWith("/") || name.endsWith(".overall_export_metadata"))
      continue;
    const key = /(?:^|_)output-(\d+)$/.exec(name);
    check(
      key || name.endsWith(".export_metadata"),
      "Arquivo inesperado no ZIP.",
    );
    const read = () => {
      const start = h.readUInt32LE(42);
      check(zip.readUInt32LE(start) === 0x04034b50 && !(h.readUInt16LE(8) & 1));
      const pos =
        start +
        30 +
        zip.readUInt16LE(start + 26) +
        zip.readUInt16LE(start + 28);
      const raw = zip.subarray(pos, pos + h.readUInt32LE(20));
      const method = h.readUInt16LE(10);
      check(method === 0 || method === 8);
      const data =
        method === 0
          ? raw
          : inflateRawSync(raw, { maxOutputLength: 256 * 1024 * 1024 });
      check(
        data.length === h.readUInt32LE(24) &&
          crc32(data) === h.readUInt32LE(16),
        "Falha de CRC no ZIP.",
      );
      return data;
    };
    if (key) {
      check(!files.has(key[1]));
      files.set(key[1], read);
    } else {
      check(!metadata);
      metadata = read();
    }
  }
  check(metadata && files.size);
  const listed = [...metadata.toString("latin1").matchAll(/output-(\d+)/g)].map(
    (m) => m[1],
  );
  check(
    listed.length === files.size &&
      new Set(listed).size === listed.length &&
      listed.every((k) => files.has(k)),
    "Partes do ZIP não conferem com export_metadata.",
  );
  for (const id of listed) yield files.get(id)();
}

// Registros físicos de 32 KiB, com fragmentos FULL, FIRST, MIDDLE e LAST.
function* records(data) {
  let parts = [];
  for (let block = 0; block < data.length; block += 32768) {
    const end = Math.min(block + 32768, data.length);
    for (let p = block; p + 7 <= end; ) {
      const size = data.readUInt16LE(p + 4);
      const type = data[p + 6];
      if (!type && !size) break;
      check(
        type >= 1 &&
          type <= 4 &&
          p + 7 + size <= end &&
          type <= 2 === !parts.length,
      );
      parts.push(data.subarray(p + 7, p + 7 + size));
      p += 7 + size;
      if (type === 1 || type === 4) {
        yield parts;
        parts = [];
      }
    }
  }
  check(!parts.length);
}

function fields(b) {
  let p = 0;
  function number() {
    let v = 0;
    for (let scale = 1; p < b.length && scale <= 2 ** 63; scale *= 128) {
      const c = b[p++];
      v += (c & 127) * scale;
      if (c < 128) return v;
    }
    throw new Error("Varint inválido.");
  }
  const result = {};
  while (p < b.length) {
    const tag = number(),
      wire = tag & 7;
    let value;
    if (wire === 0) value = number();
    else if (wire === 3 || wire === 4) continue;
    else {
      check([1, 2, 5].includes(wire), "Tipo protobuf desconhecido.");
      const len = wire === 2 ? number() : wire === 1 ? 8 : 4;
      check(p + len <= b.length);
      value = b.subarray(p, p + len);
      p += len;
    }
    (result[tag >>> 3] ??= []).push(value);
  }
  return result;
}

function readExport(file, documentPath) {
  const docs = [];
  let db, main;
  const [collection, id, nested] = documentPath.split("/");
  check(!nested);
  for (const data of files(fs.readFileSync(file))) {
    for (const parts of records(data)) {
      const entity = fields(Buffer.concat(parts));
      const key = fields(entity[13][0]);
      const database = decoder.decode(key[13][0]);
      db ??= database;
      check(database === db);
      const path = fields(key[14][0]);
      check(
        path[2].length === 1 && path[4]?.length === 1,
        "Documento aninhado ou sem nome.",
      );
      const name = decoder.decode(path[4][0]);
      const parent = decoder.decode(path[2][0]);
      const doc = { path: parent + "/" + name, data: {} };
      docs.push(doc);
      if (!main && doc.path === documentPath) main = doc;
      if (parent !== collection || !(name === id || name.startsWith(id + "-")))
        continue;
      for (const prop of [...(entity[15] || []), ...(entity[16] || [])]) {
        const field = fields(prop);
        if (!field[3] || !field[5]) continue;
        const k = decoder.decode(field[3][0]);
        if (
          ![
            "revision",
            "chunkCount",
            "chunkPrefix",
            "stateFormat",
            "stateSize",
            "index",
            "text",
          ].includes(k)
        )
          continue;
        const value = fields(field[5][0]);
        doc.data[k] = value[1]?.[0] ?? decoder.decode(value[3]?.[0]);
      }
      // Manter somente os textos da revisão ativa. Os IDs históricos incluem a revisão.
      if (name !== id && name.includes("-revision-")) {
        if (main && doc.data.revision !== main.data.revision)
          delete doc.data.text;
      }
    }
  }
  return docs;
}
module.exports = { readExport };
