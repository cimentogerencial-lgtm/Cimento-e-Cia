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

export function buildWritePayload(changes, baseline) {
  const payload = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!collectionKeys.has(key) || !Array.isArray(value)) {
      payload[key] = value;
      continue;
    }

    const previous = JSON.parse(baseline[key] || "[]");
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
