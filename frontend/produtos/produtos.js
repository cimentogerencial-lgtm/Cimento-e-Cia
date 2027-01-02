import { makeProductId, forgetDeletedProduct, rememberDeletedProduct } from "./regras.js";
import {
  changeProductLocationQty,
  isStockDateLocked,
  makeEmptyLocations,
  sameProductName,
  stockLocations,
} from "../estoque/regras.js";
import { orderItems } from "../pedidos/regras.js";
import { qs, showToast } from "../shared/dom.js";
import {
  cloudReady,
  isCompleteView,
  refreshView,
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/sync.js";
import { escapeAttr, escapeHtml, formatQty, today } from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/store.js";

let editingProductId = "";
let savingProduct = false;

export function renderProducts() {
  qs("#products-count").textContent = `${state.stock.length} produtos`;
  qs("#products-table").innerHTML = state.stock
    .map(
      (item) => `
    <tr>
      <td><strong>${escapeHtml(item.product)}</strong></td>
      <td>${escapeHtml(item.factory)}</td>
      <td>${escapeHtml(item.batch)}</td>
      <td class="right">${formatQty(item.qty)}</td>
      <td class="right">${formatQty(item.min)}</td>
      <td class="right">
        <button class="print-btn" type="button" data-edit-product="${escapeAttr(item.id)}">Editar</button>
        <button class="danger-btn" type="button" data-delete-product="${escapeAttr(item.id)}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
}

function resetProductForm() {
  editingProductId = "";
  qs("#product-form").reset();
  qs("#product-form-title").textContent = "Cadastro de produto";
  qs("#product-edit-tag").textContent = "Novo";
  qs("#product-submit-btn").textContent = "Salvar produto";
}

function startEditProduct(productId) {
  const product = state.stock.find((item) => item.id === productId);
  if (!product) return;
  const form = qs("#product-form");

  editingProductId = productId;
  form.elements.product.value = product.product;
  form.elements.factory.value = product.factory;
  form.elements.batch.value = product.batch;
  form.elements.qty.value = product.qty;
  form.elements.qty.dataset.editInitialQty = form.elements.qty.value;
  form.elements.min.value = product.min;
  qs("#product-form-title").textContent = `Editar produto`;
  qs("#product-edit-tag").textContent = "Editando";
  qs("#product-submit-btn").textContent = "Salvar alterações";
  qs('[data-view="produtos"]').click();
  qs("#product-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

function matchesProduct(item, product) {
  return item.productId ? item.productId === product.id : sameProductName(item.product, product.product);
}

async function confirmProductChange(message) {
  saveState();
  const confirmed = await saveStateToCloudNow();
  renderAll();
  if (confirmed) showToast(message);
  else showCloudError("Alteração do produto ainda não confirmada pelo Supabase.");
}

async function deleteProduct(productId) {
  if (savingProduct) return;
  savingProduct = true;
  try {
    if (cloudReady && !isCompleteView("produtos")) {
      await refreshView("produtos", { complete: true });
    }
    const product = state.stock.find((item) => item.id === productId);
    if (!product) return;
    const usedInOrder = state.orders.some((order) =>
      orderItems(order).some((item) => matchesProduct(item, product)),
    );
    if (usedInOrder) {
      showToast("Não é possível excluir um produto usado em pedido.");
      return;
    }
    if (state.stockEntries.some((entry) => matchesProduct(entry, product))) {
      showToast("O produto possui entradas de estoque. Confira os lançamentos antes de excluir.");
      return;
    }
    rememberDeletedProduct(product);
    state.stock = state.stock.filter((item) => item.id !== productId);
    if (editingProductId === productId) resetProductForm();
    await confirmProductChange("Produto excluído.");
  } finally {
    savingProduct = false;
  }
}

// O saldo no banco é calculado pelas entradas, inclusive no cadastro de produtos.
function recordProductAdjustment(product, location, quantity, reason) {
  const delta = Number(quantity.toFixed(4));
  if (!delta) return;
  state.stockEntries.unshift({
    id: `CAD-${crypto.randomUUID()}`,
    date: today,
    invoice: "CADASTRO",
    factoryOrder: reason,
    movementType: "ajuste",
    productId: product.id,
    product: product.product,
    quantity: delta,
    brand: product.factory,
    loadedBy: "Cadastro de produto",
    supplier: product.factory,
    location,
  });
  changeProductLocationQty(product, location, delta);
}

async function handleProductForm(event) {
  event.preventDefault();
  if (savingProduct) return;
  const form = event.currentTarget;
  const submitButton = qs("#product-submit-btn");
  savingProduct = true;
  if (submitButton) submitButton.disabled = true;
  try {
    const data = new FormData(form);
    const productName = String(data.get("product")).trim();
    const factory = String(data.get("factory")).trim();
    const batch = String(data.get("batch")).trim() || `CAD-${Date.now().toString().slice(-4)}`;
    const qty = Number(data.get("qty"));
    const min = Number(data.get("min"));
    const changesQty = editingProductId
      ? qty !== Number(form.elements.qty.dataset.editInitialQty)
      : qty > 0;
    if (!productName || !factory || ![qty, min].every((n) => Number.isFinite(n) && n >= 0)) {
      showToast("Confira o nome, a marca, o saldo e o estoque mínimo do produto.");
      return;
    }
    if (changesQty && isStockDateLocked(today)) {
      showToast("Estoque travado para esta movimentação.");
      return;
    }

    if (editingProductId) {
      const product = state.stock.find((item) => item.id === editingProductId);
      if (!product) {
        resetProductForm();
        showToast("Produto nao encontrado para edicao.");
        return;
      }

      const duplicate = state.stock.find((item) => {
        return (
          item.id !== editingProductId &&
          item.product.toLowerCase() === productName.toLowerCase() &&
          item.factory.toLowerCase() === factory.toLowerCase()
        );
      });

      if (duplicate) {
        showToast("Ja existe outro produto com esse nome e marca.");
        return;
      }

      if (changesQty && qty < Number(product.locations?.Arcos || 0)) {
        showToast("Saldo inferior ao de Arcos. Faça o ajuste por unidade no estoque.");
        return;
      }
      // Pedidos e notas mantêm o nome original e o vínculo pelo ID do produto.
      product.product = productName;
      product.factory = factory;
      product.batch = batch;
      product.min = min;
      product.updatedAt = new Date().toISOString();
      if (changesQty) {
        // Alterar o total não deve transferir o saldo de outra unidade.
        const otherUnits = stockLocations
          .filter((location) => location !== "Divinopolis")
          .reduce((total, location) => total + Number(product.locations?.[location] || 0), 0);
        recordProductAdjustment(
          product,
          "Divinopolis",
          qty - otherUnits - Number(product.locations?.Divinopolis || 0),
          "Ajuste de saldo",
        );
      }

      resetProductForm();
      await confirmProductChange("Produto atualizado.");
      return;
    }

    const existing = state.stock.find((item) => {
      return (
        item.product.toLowerCase() === productName.toLowerCase() &&
        item.factory.toLowerCase() === factory.toLowerCase()
      );
    });

    const product = existing || {
      id: makeProductId(productName, factory),
      product: productName,
      factory,
      qty: 0,
      locations: makeEmptyLocations(),
    };
    forgetDeletedProduct(product);
    product.batch = batch;
    product.min = min;
    if (!existing) state.stock.push(product);
    recordProductAdjustment(product, "Divinopolis", qty, "Saldo inicial");

    form.reset();
    await confirmProductChange("Produto salvo.");
  } finally {
    savingProduct = false;
    if (submitButton) submitButton.disabled = false;
  }
}

export function detectBrand(productName, supplier = "") {
  const text = `${productName} ${supplier}`.toLowerCase();
  if (text.includes("votor")) return "Votorantim";
  if (text.includes("nacional")) return "Nacional";
  if (text.includes("centro sul")) return "Centro Sul";
  if (text.includes("fortemix")) return "ForteMix";
  const brandMatch = productName.match(/marca\s+(.+)$/i);
  return brandMatch ? brandMatch[1].trim() : supplier || "Nao informado";
}

export function bindProductEvents() {
  qs("#product-form").addEventListener("submit", handleProductForm);
  qs("#cancel-edit-product").addEventListener("click", () => {
    resetProductForm();
    showToast("Edicao de produto cancelada.");
  });
  qs("#products-table").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-product]");
    if (editButton) {
      startEditProduct(editButton.dataset.editProduct);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-product]");
    if (deleteButton) deleteProduct(deleteButton.dataset.deleteProduct);
  });
}
