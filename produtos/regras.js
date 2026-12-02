import { normalizeSearch } from "../shared/format.js";
import { state } from "../shared/store.js";

export function makeProductId(productName, factory) {
  const base = `${productName}-${factory}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  let id = base.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  let suffix = 2;
  while (state.stock.some((item) => item.id === id)) {
    id = `${base.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${suffix}`;
    suffix += 1;
  }
  return id;
}

export function productDeleteKeys(product) {
  if (!product) return [];
  return [
    product.id,
    `${normalizeSearch(product.product)}|${normalizeSearch(product.factory)}`,
  ].filter(Boolean);
}

export function isDeletedProduct(product, keys = state.deletedProductKeys) {
  const deletedKeys = new Set(Array.isArray(keys) ? keys : []);
  return productDeleteKeys(product).some((key) => deletedKeys.has(key));
}

export function rememberDeletedProduct(product) {
  state.deletedProductKeys = Array.isArray(state.deletedProductKeys)
    ? state.deletedProductKeys
    : [];
  const keys = new Set(state.deletedProductKeys);
  productDeleteKeys(product).forEach((key) => keys.add(key));
  state.deletedProductKeys = [...keys];
}

export function forgetDeletedProduct(product) {
  if (!Array.isArray(state.deletedProductKeys)) return;
  const keys = new Set(productDeleteKeys(product));
  state.deletedProductKeys = state.deletedProductKeys.filter(
    (key) => !keys.has(key),
  );
}
