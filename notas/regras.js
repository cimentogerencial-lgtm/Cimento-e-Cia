import { cleanDriverName } from "../configuracoes/regras.js";

export function cleanOvNumber(value) {
  const digits = String(value || "").match(/\d{3,}/);
  return digits ? digits[0] : "";
}

export function extractDriverName(value) {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  const match = text.match(
    /(?:nome\s+do\s+motorista|motorista|condutor)\s*[:\-]?\s+(.+?)(?=\s+ref\.?\s*cliente|\s+cliente|\s+cpf|\s+cnpj|\s+placa|\s+incide|\s+regulamento|\s+decreto|\s*$)/i,
  );
  return cleanDriverName(match?.[1] || "");
}
