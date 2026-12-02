import { normalizeSearch, plainCustomerText } from "../shared/format.js";
import { state } from "../shared/store.js";

export function normalizeFreightRatesList(rates = []) {
  const unique = new Map();
  rates.forEach((rate, index) => {
    const type = ["entrega", "retorno", "galpao"].includes(rate?.type)
      ? rate.type
      : "entrega";
    const city = freightCityKey(rate?.city || "");
    if (!city) return;
    const key = `${type}|${normalizeSearch(city)}`;
    const previous = unique.get(key);
    unique.set(key, {
      id: previous?.id || rate.id || `frete-${Date.now()}-${index}`,
      type,
      city,
      value: Number(rate.value || 0),
    });
  });
  return Array.from(unique.values());
}

export function freightCityKey(city) {
  return plainCustomerText(
    String(city || "")
      .split("/")[0]
      .trim(),
  );
}

export function freightRateFor(type, city) {
  return state.freightRates.find(
    (rate) =>
      rate.type === type &&
      normalizeSearch(rate.city) === normalizeSearch(freightCityKey(city)),
  );
}
