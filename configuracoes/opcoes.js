import { escapeAttr, escapeHtml } from "../shared/format.js";
import { state } from "../shared/store.js";

export function salespersonOptions(selected = "") {
  return state.salespeople
    .map(
      (seller) =>
        `<option value="${escapeAttr(seller)}" ${seller === selected ? "selected" : ""}>${escapeHtml(seller)}</option>`,
    )
    .join("");
}
