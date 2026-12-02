import { saleForm } from "./workflow.js";
import {
  beginEntryDistribution,
  updateInvoiceDistributionStatus,
} from "../estoque/alocacoes.js";
import {
  entryAllocations,
  entryRemainingQuantity,
  entryAllocatedQuantity,
} from "../estoque/quantidades.js";
import { cleanDriverName } from "../configuracoes/regras.js";
import {
  changeProductLocationQty,
  ensureStockProduct,
  findStockProductByName,
  findStockProductForEntry,
  isStockDateLocked,
  normalizeLocation,
  stockLocations,
} from "../estoque/regras.js";
import { qs, showToast } from "../shared/dom.js";
import { saveState } from "../shared/sync.js";
import {
  cleanDocument,
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

export function setSaleProductLocked(locked = false) {
  const productInput = qs("#sale-product");
  if (!productInput) return;
  productInput.disabled = Boolean(locked);
  productInput.title = locked
    ? "Produto bloqueado porque este pedido esta vinculado a nota fiscal."
    : "";
}

export function saleCustomerHasDestination() {
  const documentValue = cleanDocument(qs("#customer-document")?.value || "");
  const customerName = String(qs("#customer-name")?.value || "").trim();
  // Para distribuicao de carga, o campo de busca pode ficar com texto antigo.
  // O destino deve ser considerado cliente somente quando CPF/CNPJ ou nome estiverem preenchidos.
  return Boolean(documentValue || customerName);
}

export function directLoadStockDestination() {
  const hasDirectLoad = !qs("#direct-load-info")?.hidden;
  const distributionActive = Boolean(
    saleForm.distributionDraft.enabled ||
    currentDirectLoadEntries().some((entry) => entry.distributionStarted),
  );
  if (!hasDirectLoad || !distributionActive) return "";
  if (saleCustomerHasDestination()) return "";
  const location = normalizeLocation(
    qs("#sale-stock-location")?.value || "Divinopolis",
  );
  return stockLocations.includes(location) ? location : "Divinopolis";
}

export function currentDirectLoadEntries(entry = null) {
  const grouped = saleForm.distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((item) => item.id === entryId))
    .filter(Boolean);
  if (grouped.length) return grouped;
  if (entry) return [entry];
  if (saleForm.distributionDraft.entryId) {
    const sourceEntry = state.stockEntries.find(
      (item) => item.id === saleForm.distributionDraft.entryId,
    );
    return sourceEntry ? [sourceEntry] : [];
  }
  return [];
}

export function renderDirectLoadDistributionLedger(entries = []) {
  const container = qs("#direct-load-distribution-ledger");
  if (!container) return;
  const validEntries = entries.filter(Boolean);
  if (!validEntries.length) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }
  const rows = [];
  validEntries.forEach((entry) => {
    entryAllocations(entry).forEach((allocation) => {
      if (allocation.type === "stock") {
        rows.push({
          product: entry.product,
          destination: `Estoque ${allocation.location || "-"}`,
          qty: allocation.qty,
        });
        return;
      }
      const order = state.orders.find((item) => item.id === allocation.orderId);
      rows.push({
        product: entry.product,
        destination: `${allocation.orderId || "Pedido"} - ${order?.customer || allocation.customer || "Cliente"}`,
        qty: allocation.qty,
      });
    });
  });
  const totalQty = validEntries.reduce(
    (sum, entry) => sum + Number(entry.quantity || 0),
    0,
  );
  const allocatedQty = validEntries.reduce(
    (sum, entry) => sum + entryAllocatedQuantity(entry),
    0,
  );
  const remainingQty = validEntries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );
  const productSummaryHtml = validEntries
    .map(
      (entry) => `
    <div>
      <strong>${escapeHtml(entry.product || "-")}:</strong>
      total ${formatQty(entry.quantity)} |
      salvo ${formatQty(entryAllocatedQuantity(entry))} |
      saldo ${formatQty(entryRemainingQuantity(entry))}
    </div>
  `,
    )
    .join("");
  const rowsHtml = rows.length
    ? rows
        .map(
          (row) => `
        <tr>
          <td>${escapeHtml(row.product || "-")}</td>
          <td>${escapeHtml(row.destination || "-")}</td>
          <td class="right">${formatQty(row.qty)}</td>
        </tr>
      `,
        )
        .join("")
    : `<tr><td colspan="3">Nenhuma parte salva ainda.</td></tr>`;

  container.hidden = false;
  container.innerHTML = `
    <strong>Distribuicao da nota</strong>
    <div class="direct-load-distribution-summary">
      Total da nota: ${formatQty(totalQty)} |
      Salvo: ${formatQty(allocatedQty)} |
      Saldo restante: ${formatQty(remainingQty)}
      ${validEntries.length > 1 ? `<div class="direct-load-product-summary">${productSummaryHtml}</div>` : ""}
    </div>
    ${
      rows.length && remainingQty > 0.009
        ? `
      <div class="direct-load-distribution-guidance">
        Parte salva. Informe o proximo cliente ou deixe o cliente em branco para enviar o saldo para Arcos/Divinopolis.
      </div>
    `
        : ""
    }
    <table>
      <thead>
        <tr>
          <th>Produto</th>
          <th>Destino salvo</th>
          <th>Quantidade</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

export function setFieldRequired(selector, required) {
  const field = qs(selector);
  if (field) field.required = Boolean(required);
}

export function setFieldLabelVisible(selector, visible) {
  const field = qs(selector);
  const label = field?.closest("label");
  if (label) label.hidden = !visible;
}

export function updateDirectLoadDestinationMode() {
  const hasDirectLoad = !qs("#direct-load-info")?.hidden;
  const distributionActive = Boolean(
    saleForm.distributionDraft.enabled ||
    currentDirectLoadEntries().some((entry) => entry.distributionStarted),
  );
  const stockLocation =
    hasDirectLoad && distributionActive ? directLoadStockDestination() : "";
  const isStock = Boolean(stockLocation);
  const customerSection = qs(".sale-customer-section");
  if (customerSection) customerSection.hidden = isStock && !distributionActive;
  setFieldLabelVisible('[name="price"]', !isStock);
  setFieldLabelVisible('[name="payment"]', !isStock);
  setFieldLabelVisible('[name="salesperson"]', !isStock);
  setFieldLabelVisible('[name="driver"]', !isStock);
  qs("#toggle-freight-return")?.toggleAttribute("hidden", isStock);
  qs(".last-sale-info")?.toggleAttribute("hidden", isStock);
  setFieldRequired('[name="document"]', !isStock);
  setFieldRequired('[name="customer"]', !isStock);
  setFieldRequired('[name="salesperson"]', !isStock);
  setFieldRequired('[name="price"]', !isStock);
  const priceInput = qs('[name="price"]');
  if (priceInput) {
    priceInput.disabled = isStock;
    if (isStock) priceInput.value = "0.00";
  }
  const paymentInput = qs('[name="payment"]');
  if (paymentInput) paymentInput.disabled = isStock;
  const salespersonInput = qs('[name="salesperson"]');
  if (salespersonInput) salespersonInput.disabled = isStock;
  const stockSelect = qs("#sale-stock-location");
  if (stockSelect) {
    if (hasDirectLoad && distributionActive) {
      stockSelect.disabled = !isStock;
      stockSelect.title = isStock
        ? "Selecione a unidade que recebera o saldo da carga."
        : "Unidade bloqueada porque esta parte esta destinada a cliente.";
    } else if (hasDirectLoad) {
      stockSelect.disabled = true;
      stockSelect.title = "Unidade bloqueada em carga direta sem distribuicao.";
    } else {
      stockSelect.disabled = false;
      stockSelect.title = "";
    }
    if (isStock) stockSelect.value = stockLocation;
  }
  const submit = qs("#sale-submit-btn");
  if (submit && hasDirectLoad && !saleForm.editingOrderId) {
    submit.textContent = distributionActive
      ? "Salvar parte"
      : "Salvar pedido vinculado";
  }
}

export function sendDirectLoadQuantityToStock(stockLocation, qty) {
  const sourceEntry = saleForm.distributionDraft.entryId
    ? state.stockEntries.find(
        (entry) => entry.id === saleForm.distributionDraft.entryId,
      )
    : null;
  const sourceEntryGroup = saleForm.distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((entry) => entry.id === entryId))
    .filter(Boolean);
  const entries = sourceEntryGroup.length
    ? sourceEntryGroup
    : sourceEntry
      ? [sourceEntry]
      : [];
  if (!entries.length) {
    showToast("Nota vinculada nao encontrada.");
    return false;
  }
  if (entries.some((entry) => isStockDateLocked(entry.date))) {
    showToast(
      `Estoque travado ate ${formatDateBR(state.stockLockDate)}. Nao e possivel mandar esta carga ao estoque nessa data.`,
    );
    return false;
  }
  const groupedRows =
    sourceEntryGroup.length > 1 ? directLoadGroupedRows() : [];
  const allocationItems =
    sourceEntryGroup.length > 1
      ? groupedRows.filter((item) => item.qty > 0.009)
      : [];
  const totalAvailable = entries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );
  if (!qty || qty <= 0) {
    showToast("Informe uma quantidade maior que zero.");
    return false;
  }
  if (sourceEntryGroup.length > 1 && !allocationItems.length) {
    showToast("Informe a quantidade de pelo menos um produto da nota.");
    return false;
  }
  const invalidGroupedQty = groupedRows.find(
    (item) => item.qty < 0 || item.qty > item.remaining + 0.009,
  );
  if (invalidGroupedQty) {
    showToast(
      `Quantidade invalida para ${invalidGroupedQty.product}. Saldo disponivel: ${formatQty(invalidGroupedQty.remaining)}.`,
    );
    return false;
  }
  if (!sourceEntryGroup.length && qty > totalAvailable + 0.009) {
    showToast(
      `Quantidade maior que o saldo disponivel da nota: ${formatQty(totalAvailable)}.`,
    );
    return false;
  }
  const allocations = allocationItems.length
    ? allocationItems.map((item) => ({
        entry: entries.find((entry) => entry.id === item.sourceEntryId),
        qty: item.qty,
      }))
    : [
        {
          entry: entries[0],
          qty: Math.min(qty, entryRemainingQuantity(entries[0])),
        },
      ];

  for (const item of allocations) {
    if (!item.entry || item.qty <= 0) continue;
    if (item.qty > entryRemainingQuantity(item.entry) + 0.009) {
      showToast(
        `Quantidade maior que o saldo disponivel para ${item.entry.product}: ${formatQty(entryRemainingQuantity(item.entry))}.`,
      );
      return false;
    }
  }

  allocations.forEach((item) => {
    if (!item.entry || item.qty <= 0.009) return;
    beginEntryDistribution(item.entry);
    const allocationId = `ALOC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    let product =
      findStockProductForEntry(item.entry) ||
      findStockProductByName(item.entry.product);
    if (!product)
      product = ensureStockProduct(
        item.entry.product,
        item.entry.supplier || item.entry.brand || "Fornecedor importado",
        item.entry.invoice,
      );
    changeProductLocationQty(product, stockLocation, item.qty);
    entryAllocations(item.entry).push({
      id: allocationId,
      type: "stock",
      location: stockLocation,
      qty: item.qty,
      sourceEntryId: item.entry.id,
      sourceInvoice: item.entry.invoice || "",
      sourceFactoryOrder: item.entry.factoryOrder || "",
      product: item.entry.product || "",
      supplier: item.entry.supplier || "",
      createdAt: new Date().toISOString(),
    });
    state.movements.unshift({
      date: today,
      op: `Distribuicao NF ${item.entry.invoice} para estoque ${stockLocation}`,
      product: item.entry.product,
      qty: item.qty,
      sourceEntryId: item.entry.id,
      sourceInvoice: item.entry.invoice || "",
      sourceFactoryOrder: item.entry.factoryOrder || "",
      allocationId,
    });
    updateInvoiceDistributionStatus(item.entry);
  });

  const remainingIds = entries
    .filter((entry) => entryRemainingQuantity(entry) > 0.009)
    .map((entry) => entry.id);
  saleForm.resetSaleForm();
  saveState();
  renderAll();
  if (remainingIds.length > 1) {
    createDirectOrderFromEntryGroup(remainingIds.join(","));
    showToast(
      `Quantidade enviada para ${stockLocation}. Continue distribuindo o saldo restante.`,
    );
  } else if (remainingIds.length === 1) {
    createDirectOrderFromEntry(remainingIds[0]);
    showToast(
      `Quantidade enviada para ${stockLocation}. Continue distribuindo o saldo restante.`,
    );
  } else {
    showToast(
      `Quantidade enviada para o estoque de ${stockLocation}. Distribuicao concluida.`,
    );
  }
  return true;
}

export function showDirectLoadInfo(
  invoice = "",
  factoryOrder = "",
  entry = null,
) {
  const panel = qs("#direct-load-info");
  if (!panel) return;
  const hasDirectLoad = Boolean(invoice || factoryOrder);
  panel.hidden = !hasDirectLoad;
  setSaleProductLocked(hasDirectLoad);
  qs("#direct-load-invoice").value = invoice || "Nao informado";
  qs("#direct-load-factory-order").value = factoryOrder || "Nao informado";
  const distributionButton = qs("#enable-load-distribution");
  const distributionStatus = qs("#direct-load-distribution-status");
  const directEntries = currentDirectLoadEntries(entry);
  const distributionActive = Boolean(
    saleForm.distributionDraft.enabled ||
    directEntries.some((item) => item.distributionStarted),
  );
  const totalRemaining = directEntries.reduce(
    (sum, item) => sum + entryRemainingQuantity(item),
    0,
  );
  if (distributionButton) {
    distributionButton.hidden = !hasDirectLoad;
    distributionButton.disabled = distributionActive;
    distributionButton.textContent = distributionActive
      ? "Distribuicao ativada"
      : "Distribuir carga";
  }
  if (distributionStatus) {
    distributionStatus.textContent = distributionActive
      ? `Distribuicao ativa. Informe cliente, quantidade e valor; ou deixe cliente em branco e selecione Arcos/Divinopolis para mandar ao estoque. Saldo disponivel: ${formatQty(totalRemaining)}.`
      : "O pedido utilizara todo o saldo restante da nota.";
  }
  renderDirectLoadDistributionLedger(hasDirectLoad ? directEntries : []);
  updateDirectLoadDestinationMode();
}

export function renderDirectLoadItems(entries = []) {
  const panel = qs("#direct-load-items-panel");
  const table = qs("#direct-load-items-table");
  if (!panel || !table) return;
  const items = entries.filter(
    (entry) => entry && entryRemainingQuantity(entry) > 0.009,
  );
  panel.hidden = items.length <= 1;
  if (items.length <= 1) {
    table.innerHTML = "";
    return;
  }
  table.innerHTML = items
    .map((entry) => {
      const qty = entryRemainingQuantity(entry);
      const distributionActive = Boolean(
        saleForm.distributionDraft.enabled ||
        items.some((item) => item.distributionStarted),
      );
      const defaultQty = distributionActive ? 0 : qty;
      return `
      <tr>
        <td>${escapeHtml(entry.product)}</td>
        <td>
          <input class="direct-load-item-qty" type="number" min="0" max="${qty}" step="1" value="${defaultQty}" data-direct-item-qty-input="${escapeAttr(entry.id)}" />
        </td>
        <td>
          <input class="direct-load-item-price" type="number" min="0.01" step="0.01" value="0.00" data-direct-item-price="${escapeAttr(entry.id)}" />
        </td>
        <td class="right" data-direct-item-total="${escapeAttr(entry.id)}">R$ 0,00</td>
      </tr>
    `;
    })
    .join("");
}

export function directLoadGroupedRows() {
  return saleForm.distributionDraft.entryIds
    .map((entryId) => state.stockEntries.find((entry) => entry.id === entryId))
    .filter((entry) => entry && entryRemainingQuantity(entry) > 0.009)
    .map((entry) => {
      const remaining = entryRemainingQuantity(entry);
      const qtyInput = qs(
        `[data-direct-item-qty-input="${CSS.escape(entry.id)}"]`,
      );
      const input = qs(`[data-direct-item-price="${CSS.escape(entry.id)}"]`);
      const qty = Number(qtyInput?.value || 0);
      const price = Number(input?.value || 0);
      const product = findStockProductForEntry(entry);
      return {
        sourceEntryId: entry.id,
        productId: product?.id || "",
        product: entry.product,
        qty,
        remaining,
        price,
        value: qty * price,
      };
    });
}

export function directLoadGroupedItems() {
  return directLoadGroupedRows().filter((item) => item.qty > 0.009);
}

export function createDirectOrderFromEntry(entryId) {
  const entry = state.stockEntries.find((item) => item.id === entryId);
  if (!entry) return;
  const remaining = entryRemainingQuantity(entry);
  if (remaining <= 0.009) {
    showToast("A quantidade desta nota ja foi totalmente distribuida.");
    return;
  }
  const product =
    findStockProductForEntry(entry) ||
    findStockProductByName(entry.product) ||
    ensureStockProduct(
      entry.product,
      entry.supplier || entry.brand || "Fornecedor importado",
      entry.invoice || "",
    );
  entry.productId = product.id;

  saleForm.resetSaleForm();
  saleForm.distributionDraft.entryId = entry.id;
  saleForm.distributionDraft.enabled = Boolean(entry.distributionStarted);
  saleForm.setSaleExtraItemsVisible(false);
  qs('[data-view="pedidos"]').click();
  qs("#sale-product").value = product.id;
  setSaleProductLocked(true);
  qs("#sale-stock-location").value = "Divinopolis";
  qs("#sale-stock-location").disabled = true;
  qs('[name="driver"]').value = cleanDriverName(entry.loadedBy) || "";
  qs('[name="quantity"]').value = remaining;
  qs('[name="quantity"]').max = remaining;
  qs('[name="price"]').value = "0.00";
  qs("#sale-form-title").textContent = `Novo pedido pela NF-e ${entry.invoice}`;
  qs("#sale-edit-tag").textContent = "Vinculado a nota";
  qs("#sale-submit-btn").textContent = "Salvar pedido vinculado";
  showDirectLoadInfo(entry.invoice || "", entry.factoryOrder || "", entry);
  saleForm.renderSaleProductOptions();
  qs("#sale-product").value = product.id;
  setSaleProductLocked(true);
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    `Pedido aberto como carga direta. Saldo disponivel: ${formatQty(remaining)}.`,
  );
}

export function createDirectOrderFromEntryGroup(entryIdsValue) {
  const entries = String(entryIdsValue || "")
    .split(",")
    .map((entryId) => state.stockEntries.find((item) => item.id === entryId))
    .filter((entry) => entry && entryRemainingQuantity(entry) > 0.009);
  if (!entries.length) {
    showToast("A quantidade desta nota ja foi totalmente distribuida.");
    return;
  }
  const firstEntry = entries[0];
  entries.forEach((entry) => {
    const product =
      findStockProductForEntry(entry) ||
      findStockProductByName(entry.product) ||
      ensureStockProduct(
        entry.product,
        entry.supplier || entry.brand || "Fornecedor importado",
        entry.invoice || "",
      );
    entry.productId = product.id;
  });
  const firstProduct = findStockProductForEntry(firstEntry);
  const totalRemaining = entries.reduce(
    (sum, entry) => sum + entryRemainingQuantity(entry),
    0,
  );

  saleForm.resetSaleForm();
  saleForm.distributionDraft.entryId = firstEntry.id;
  saleForm.distributionDraft.entryIds = entries.map((entry) => entry.id);
  saleForm.distributionDraft.enabled = entries.some(
    (entry) => entry.distributionStarted,
  );
  saleForm.setSaleExtraItemsVisible(false);
  qs('[data-view="pedidos"]').click();
  qs("#sale-product").value = firstProduct.id;
  setSaleProductLocked(true);
  qs("#sale-stock-location").value = "Divinopolis";
  qs("#sale-stock-location").disabled = true;
  qs('[name="driver"]').value = cleanDriverName(firstEntry.loadedBy) || "";
  qs('[name="quantity"]').value = totalRemaining;
  qs('[name="quantity"]').max = totalRemaining;
  qs('[name="price"]').value = "0.00";
  qs("#sale-form-title").textContent =
    `Novo pedido unico pela NF-e ${firstEntry.invoice}`;
  qs("#sale-edit-tag").textContent = "Vinculado a nota";
  qs("#sale-submit-btn").textContent = "Salvar pedido unico";
  showDirectLoadInfo(
    firstEntry.invoice || "",
    firstEntry.factoryOrder || "",
    firstEntry,
  );
  renderDirectLoadItems(entries);
  saleForm.updateDirectLoadItemTotals();
  saleForm.renderSaleProductOptions();
  qs("#sale-product").value = firstProduct.id;
  setSaleProductLocked(true);
  qs("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(
    `Pedido unico aberto com ${entries.length} produto(s). Saldo total: ${formatQty(totalRemaining)}.`,
  );
}
