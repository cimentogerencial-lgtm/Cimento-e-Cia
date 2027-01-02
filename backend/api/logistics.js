import { isPlainObject, isValidIsoDate } from "../../supabase/functions/_shared/payload-validation.mjs";
import { InvalidInput, isIdentifier } from "./operations.js";

const commands = {
  deliveryStatus: (value) => ["Entregue", "Pedido"].includes(value),
  driver: (value) => value === value.trim() && value.length <= 150,
  deliveryForecast: (value) => value === "" || isValidIsoDate(value),
};

export function updateDelivery({ rpc, body, idempotencyKey }) {
  if (
    !isPlainObject(body) ||
    Object.keys(body).some((k) => !["expectedRevision", "id", "field", "value"].includes(k)) ||
    !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 0 ||
    typeof idempotencyKey !== "string" ||
    !/^[!-~]{1,128}$/.test(idempotencyKey) ||
    !isIdentifier(body.id) ||
    typeof body.field !== "string" ||
    !Object.hasOwn(commands, body.field) ||
    typeof body.value !== "string" ||
    !commands[body.field](body.value)
  ) {
    throw new InvalidInput({
      status: 400,
      code: "INVALID_OPERATION",
      message: "Confira o pedido, o campo e a chave da entrega.",
    });
  }
  return rpc("cimento_atualizar_entrega", {
    p_expected_revision: body.expectedRevision,
    p_idempotency_key: idempotencyKey,
    p_id: body.id,
    p_campo: body.field,
    p_valor: body.value,
  });
}

export async function deliveryPage({ rpc, body }) {
  const { filters = {}, offset = 0, mode = "page" } = body ?? {};
  const { inicio = null, fim = null, status = "" } = filters ?? {};
  if (
    !isPlainObject(body) ||
    !isPlainObject(filters) ||
    mode !== "page" ||
    Object.keys(body).some((k) => !["filters", "offset", "mode"].includes(k)) ||
    Object.keys(filters).some((k) => !["inicio", "fim", "status"].includes(k)) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 2147483647 ||
    offset % 50 !== 0 ||
    !["", "Entregue", "Nao entregue"].includes(status) ||
    ((inicio !== null || fim !== null) &&
      (!isValidIsoDate(inicio) || !isValidIsoDate(fim) || inicio > fim))
  ) {
    throw new InvalidInput({
      status: 400,
      code: "INVALID_PAGE",
      message: "Confira as datas e o filtro de entrega.",
    });
  }
  const result = await rpc("cimento_listar_entregas", {
    p_inicio: inicio,
    p_fim: fim,
    p_status: status,
    p_offset: offset,
  });
  if (result?.profile?.administrator !== true && result?.profile?.permissions?.logistica !== true)
    throw new InvalidInput({ status: 403, code: "FORBIDDEN", message: "Sem acesso à logística." });
  if (
    !Number.isSafeInteger(result.revision) ||
    !Array.isArray(result.state?.orders) ||
    result.state.orders.length > 50 ||
    result.logisticsPage?.offset !== offset ||
    !Number.isSafeInteger(result.logisticsPage.total)
  )
    throw new Error("Página de entregas incompleta.");
  // A interface oferece apenas a transição possível. O banco revalida o pedido sob bloqueio.
  result.logisticsPage.actions = Object.fromEntries(
    result.state.orders.map((order) => [
      order.id,
      order.directLoad ? null : order.deliveryStatus === "Entregue" ? "Pedido" : "Entregue",
    ]),
  );
  result.logisticsPage.pageNumber = offset / 50 + 1;
  return result;
}
