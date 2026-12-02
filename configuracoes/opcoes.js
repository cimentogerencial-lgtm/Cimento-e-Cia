import { escapeAttr } from "../shared/format.js";
import { state } from "../shared/store.js";

export function salespersonOptions(selected = "") {
  return state.salespeople
    .map(
      (seller) =>
        `<option value="${escapeAttr(seller)}" ${seller === selected ? "selected" : ""}>${seller}</option>`,
    )
    .join("");
}
