import { isPlainObject, isValidIsoDate } from "../../supabase/functions/_shared/payload-validation.mjs";
import { InvalidInput, isIdentifier } from "./operations.mjs";

function invalid() {
  throw new InvalidInput({
    status: 400,
    code: "INVALID_OPERATION",
    message: "Confira os itens, a data, a posição e a chave da movimentação.",
  });
}

export function moveCard({ body, idempotencyKey, rpc }) {
  if (
    !isPlainObject(body) ||
    !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 0 ||
    typeof idempotencyKey !== "string" ||
    !/^[!-~]{1,128}$/.test(idempotencyKey) ||
    Object.keys(body).some((key) => !["moves", "expectedRevision"].includes(key)) ||
    !Array.isArray(body.moves) ||
    body.moves.length < 1 ||
    body.moves.length > 500
  )
    invalid();
  const seen = new Set();
  const first = body.moves[0];
  for (const item of body.moves) {
    if (
      !isPlainObject(item) ||
      Object.keys(item).some((key) => !["id", "kind", "slot", "day"].includes(key)) ||
      !["entry", "order"].includes(item.kind) ||
      !isIdentifier(item.id) ||
      !isValidIsoDate(item.day) ||
      !(item.slot === null || (Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 24)) ||
      item.kind !== first.kind ||
      item.day !== first.day ||
      item.slot !== first.slot ||
      seen.has(item.id)
    )
      invalid();
    seen.add(item.id);
  }
  return rpc("cimento_mover_carga", {
    p_expected_revision: body.expectedRevision,
    p_idempotency_key: idempotencyKey,
    p_movimentos: body.moves,
  });
}
