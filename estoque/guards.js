import { isStockDateLocked } from "./regras.js";
import { state } from "../shared/store.js";
import { formatDateBR } from "../shared/format.js";
import { showToast } from "../shared/dom.js";

export function assertStockDateUnlocked(
  dateValue,
  actionText = "alterar o estoque",
) {
  if (!isStockDateLocked(dateValue)) return true;
  showToast(
    `Estoque travado ate ${formatDateBR(state.stockLockDate)}. Nao e possivel ${actionText} nessa data.`,
  );
  return false;
}
