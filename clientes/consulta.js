import {
  cleanDocument,
  normalizeSearch,
  plainCustomerText,
} from "../shared/format.js";
import { state } from "../shared/store.js";

export function customerCityText(customer) {
  const directCity = String(customer?.city || "").trim();
  if (directCity) return directCity;
  const address = normalizeSearch(customer?.address || "");
  const rule = state.sellerCities.find((item) =>
    address.includes(normalizeSearch(item.city)),
  );
  if (rule) return rule.city;
  return "";
}

export const customerLegalNameWords = new Set([
  "ltda",
  "limitada",
  "me",
  "mei",
  "eireli",
  "sa",
  "epp",
]);

export function customerSearchWords(value) {
  const words = normalizeSearch(value).split(" ").filter(Boolean);
  const meaningfulWords = words.filter(
    (word) => !customerLegalNameWords.has(word),
  );
  return meaningfulWords.length ? meaningfulWords : words;
}

export function compactCustomerSearch(value) {
  return customerSearchWords(value)
    .join("")
    .replace(/[^a-z0-9]/g, "");
}

export function isCustomerDocumentSearch(value) {
  const text = String(value || "").trim();
  return Boolean(text && /\d/.test(text) && /^[\d\s./()-]+$/.test(text));
}

export function customerMatchesSearch(customer, searchValue) {
  const search = normalizeSearch(searchValue);
  const searchDoc = isCustomerDocumentSearch(searchValue)
    ? cleanDocument(searchValue)
    : "";
  if (!search && !searchDoc) return true;

  const nameValues = [
    customer.name,
    customer.fantasy,
    customer.razaoSocial,
    customer.nomeFantasia,
  ];
  const searchableNames = nameValues.map(normalizeSearch).filter(Boolean);
  const compactSearch = compactCustomerSearch(searchValue);
  const compactNames = nameValues.map(compactCustomerSearch).filter(Boolean);
  const searchWords = customerSearchWords(searchValue);

  const wordMatches = searchableNames.some((name) => {
    const nameWords = name.split(/\s+/).filter(Boolean);
    return searchWords.every((word) =>
      word.length === 1 ? nameWords.includes(word) : name.includes(word),
    );
  });
  const compactMatches =
    compactSearch.length >= 2 &&
    compactNames.some((value) => value.includes(compactSearch));
  return (
    wordMatches ||
    compactMatches ||
    (searchDoc && String(customer.document || "").includes(searchDoc))
  );
}

export function customerSearchScore(customer, searchValue) {
  const search = compactCustomerSearch(searchValue);
  const name = compactCustomerSearch(customer.name || "");
  const fantasy = compactCustomerSearch(
    customer.fantasy || customer.nomeFantasia || "",
  );
  const documentValue = cleanDocument(customer.document || "");
  const searchDocument = isCustomerDocumentSearch(searchValue)
    ? cleanDocument(searchValue)
    : "";
  if (searchDocument && documentValue === searchDocument) return 1000;
  if (name === search || fantasy === search) return 900;
  if (name.startsWith(search) || fantasy.startsWith(search)) return 700;
  if (name.includes(search) || fantasy.includes(search)) return 500;
  return 100;
}

export function customerSearchOptions(searchValue = "") {
  const options = state.customers;
  const unique = new Map(
    options.map((customer) => [customer.document, customer]),
  );
  return Array.from(unique.values())
    .filter((customer) => customerMatchesSearch(customer, searchValue))
    .map((customer) => ({
      customer,
      score: customerSearchScore(customer, searchValue),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        String(a.customer.name || "").localeCompare(
          String(b.customer.name || ""),
          "pt-BR",
        ),
    )
    .map(({ customer }) => customer);
}

export function knownCityFromAddress(address = "") {
  const normalizedAddress = normalizeSearch(address);
  if (!normalizedAddress) return "";
  const knownCities = Array.from(
    new Map(
      [
        ...(state.freightRates || []).map((rate) => rate.city),
        ...(state.sellerCities || []).map((rule) => rule.city),
        ...(state.customers || []).map((customer) => customer.city),
      ]
        .map((city) => plainCustomerText(city || ""))
        .filter((city) => validAddressCityCandidate(city))
        .map((city) => [normalizeSearch(city), city]),
    ).values(),
  ).sort((a, b) => b.length - a.length);
  return (
    knownCities.find((city) => {
      const cityText = normalizeSearch(city);
      const index = normalizedAddress.indexOf(cityText);
      if (index < 0) return false;
      const before = normalizedAddress[index - 1] || " ";
      const after = normalizedAddress[index + cityText.length] || " ";
      return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
    }) || ""
  );
}

export function validAddressCityCandidate(value = "") {
  const candidate = plainCustomerText(value)
    .replace(/^CIDADE\s*[:\-]?\s*/, "")
    .trim();
  if (!candidate || !/[A-Z]/.test(candidate)) return "";
  if (/^\d+$/.test(candidate) || /\bCEP\b/.test(candidate)) return "";
  if (/^(BAIRRO|JD\.?|JARDIM|CENTRO|DISTRITO)\b/.test(candidate)) return "";
  return candidate;
}

export function destinationCity(customer, address = "") {
  const city = String(customer?.city || "").trim();
  const uf = String(customer?.uf || "").trim();
  if (city) return uf ? `${city} / ${uf}` : city;

  const knownCity = knownCityFromAddress(address);
  if (knownCity) return knownCity;

  const cleanAddress = String(address || "").replace(
    /\bCEP\s*[:\-]?\s*\d{5}-?\d{3}\b/gi,
    "",
  );
  const cityUfMatch =
    cleanAddress.match(
      /(?:^|[,;-])\s*([^,;/-]+?)\s*\/\s*([A-Z]{2})(?:\b|$)/i,
    ) ||
    cleanAddress.match(/(?:^|[,;])\s*([^,;/-]+?)\s*-\s*([A-Z]{2})(?:\b|$)/i);
  if (cityUfMatch) {
    const matchedCity = validAddressCityCandidate(cityUfMatch[1]);
    if (matchedCity) return `${matchedCity} / ${cityUfMatch[2].toUpperCase()}`;
  }

  const addressParts = cleanAddress
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const ufIndex = addressParts.findIndex((part) => /^[A-Z]{2}$/i.test(part));
  if (ufIndex > 0) {
    const matchedCity = validAddressCityCandidate(addressParts[ufIndex - 1]);
    if (matchedCity)
      return `${matchedCity} / ${addressParts[ufIndex].toUpperCase()}`;
  }
  return "-";
}

export function findCustomer(documentValue) {
  const doc = cleanDocument(documentValue);
  return state.customers.find((customer) => customer.document === doc);
}

export function findCustomerByTerm(termValue) {
  const term = normalizeSearch(termValue);
  const doc = cleanDocument(termValue);
  if (!term && !doc) return null;

  const saved = state.customers
    .filter(
      (customer) =>
        customer.document === doc || customerMatchesSearch(customer, term),
    )
    .sort(
      (a, b) =>
        customerSearchScore(b, termValue) - customerSearchScore(a, termValue) ||
        String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"),
    )[0];
  if (saved) return saved;

  return null;
}
