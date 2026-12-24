// Apenas estas listas correspondem às tabelas operacionais da aplicação.
const collectionKeys = new Set([
  "customers",
  "stock",
  "orders",
  "stockEntries",
  "movements",
  "notes",
  "receivables",
  "financialAccounts",
  "freightRates",
  "drivers",
  "salespeople",
  "sellerCities",
  "paymentMethods",
  "paymentTerms",
  "paymentRules",
]);

export function captureChanges(state, baseline) {
  const changes = {};
  const serialized = {};
  for (const [key, value] of Object.entries(state)) {
    if (key === "usersConfig") continue;
    serialized[key] = JSON.stringify(value);
    if (serialized[key] !== baseline[key]) changes[key] = value;
  }
  return { changes, serialized };
}

export function buildWritePayload(
  changes,
  baseline,
  { keyed = false, partial = false } = {},
) {
  const payload = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!collectionKeys.has(key) || !Array.isArray(value)) {
      payload[key] = value;
      continue;
    }

    const previous = JSON.parse(baseline[key] || "[]");
    if (keyed) {
      const delta = upsertsFor(key, value, previous);
      if (delta) {
        payload[key] = delta;
        continue;
      }
      if (
        (Array.isArray(partial) ? partial.includes(key) : partial) &&
        ["customers", "orders", "stockEntries", "receivables"].includes(key)
      ) {
        throw new Error(
          "Não é possível substituir uma lista a partir de uma página parcial.",
        );
      }
      if (
        ["customers", "orders", "receivables", "stockEntries"].includes(key)
      ) {
        payload[key] = value;
        continue;
      }
    }
    const items = [];
    value.forEach((record, ordinal) => {
      if (JSON.stringify(record) !== JSON.stringify(previous[ordinal])) {
        items.push({ ordinal, payload: record });
      }
    });

    const patch = { length: value.length, items };
    // Reordenações extensas podem ser menores na representação completa.
    payload[key] =
      JSON.stringify(patch).length < JSON.stringify(value).length
        ? patch
        : value;
  }
  return payload;
}

// O endereço de uma linha é sua chave estável. Uma edição não depende
// da posição de uma página local dentro da coleção inteira.
function upsertsFor(key, records, previous) {
  if (!["orders", "customers", "stockEntries", "receivables"].includes(key))
    return null;
  const identity =
    key === "customers"
      ? (row) =>
          String(row.document ?? "").replace(/\D/g, "") ||
          (row.name ? "nome:" + String(row.name).trim().toLowerCase() : "")
      : (row) => row.id;
  const before = new Map(previous.map((row) => [identity(row), row]));
  if (before.size !== previous.length || [...before.keys()].some((id) => !id))
    return null;
  const seen = new Set();
  const upserts = [];
  for (const row of records) {
    const id = identity(row);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    if (JSON.stringify(row) !== JSON.stringify(before.get(id)))
      upserts.push(row);
  }
  if ([...before.keys()].some((id) => !seen.has(id))) return null;
  return upserts.length > 0 && upserts.length <= 500 ? { upserts } : null;
}
