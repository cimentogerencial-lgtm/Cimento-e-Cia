import {
  changeProductLocationQty,
  makeEmptyLocations,
  sameProductName,
  syncProductTotal,
} from "../estoque/estoque.js";
import { orderItems } from "../pedidos/pedidos.js";
import { qs, showToast } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import { formatQty, normalizeSearch, today } from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

let editingProductId = "";

export function renderProducts() {
  qs("#products-count").textContent = `${state.stock.length} produtos`;
  qs("#products-table").innerHTML = state.stock
    .map(
      (item) => `
    <tr>
      <td><strong>${item.product}</strong></td>
      <td>${item.factory}</td>
      <td>${item.batch}</td>
      <td class="right">${formatQty(item.qty)}</td>
      <td class="right">${formatQty(item.min)}</td>
      <td class="right">
        <button class="print-btn" type="button" data-edit-product="${item.id}">Editar</button>
        <button class="danger-btn" type="button" data-delete-product="${item.id}">Excluir</button>
      </td>
    </tr>
  `,
    )
    .join("");
}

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

function productDeleteKeys(product) {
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

function rememberDeletedProduct(product) {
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

function deleteProduct(productId) {
  const product = state.stock.find((item) => item.id === productId);
  if (!product) return;
  const usedInOrder = state.orders.some((order) =>
    orderItems(order).some(
      (item) =>
        item.productId === productId ||
        sameProductName(item.product, product.product),
    ),
  );
  if (usedInOrder) {
    showToast("Nao e possivel excluir: produto ja usado em pedido.");
    return;
  }
  rememberDeletedProduct(product);
  state.stock = state.stock.filter((item) => item.id !== productId);
  state.stockEntries = state.stockEntries.filter(
    (entry) => !sameProductName(entry.product, product.product),
  );
  state.movements = state.movements.filter(
    (movement) => !sameProductName(movement.product, product.product),
  );
  if (editingProductId === productId) resetProductForm();
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast("Produto excluído.");
}

async function handleProductForm(event) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const productName = String(data.get("product")).trim();
  const factory = String(data.get("factory")).trim();
  const batch =
    String(data.get("batch")).trim() ||
    `CAD-${Date.now().toString().slice(-4)}`;
  const qty = Number(data.get("qty"));
  const min = Number(data.get("min"));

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

    const oldProductName = product.product;
    const oldFactory = product.factory;
    const updatedAt = new Date().toISOString();
    product.product = productName;
    product.factory = factory;
    product.batch = batch;
    if (
      qty !== Number(event.currentTarget.elements.qty.dataset.editInitialQty)
    ) {
      product.locations = { ...makeEmptyLocations(), Divinopolis: qty };
      syncProductTotal(product);
    }
    product.min = min;
    product.updatedAt = updatedAt;

    state.orders.forEach((order) => {
      if (order.productId === product.id) {
        order.product = productName;
        order.updatedAt = updatedAt;
      }
    });

    state.stockEntries.forEach((entry) => {
      if (entry.product === oldProductName) {
        entry.product = productName;
        if (entry.brand === oldFactory) entry.brand = factory;
        if (entry.supplier === oldFactory) entry.supplier = factory;
        entry.updatedAt = updatedAt;
      }
    });

    state.movements.forEach((movement) => {
      if (movement.product === oldProductName) {
        movement.product = productName;
      }
    });

    resetProductForm();
    saveState();
    const cloudSaved = await saveStateToCloudNow();
    renderAll();
    if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
      showCloudError(
        "Alteração do produto ainda não confirmada pelo Firebase.",
      );
      return;
    }
    showToast("Produto atualizado.");
    return;
  }

  const existing = state.stock.find((item) => {
    return (
      item.product.toLowerCase() === productName.toLowerCase() &&
      item.factory.toLowerCase() === factory.toLowerCase()
    );
  });

  if (existing) {
    forgetDeletedProduct(existing);
    existing.batch = batch;
    changeProductLocationQty(existing, "Divinopolis", qty);
    existing.min = min;
  } else {
    forgetDeletedProduct({ product: productName, factory });
    const locations = makeEmptyLocations();
    locations["Divinopolis"] = qty;
    state.stock.push({
      id: makeProductId(productName, factory),
      product: productName,
      factory,
      batch,
      qty,
      locations,
      min,
    });
  }

  if (qty > 0) {
    state.stockEntries.unshift({
      date: today,
      invoice: "CADASTRO",
      factoryOrder: "Saldo inicial",
      product: productName,
      quantity: qty,
      brand: factory,
      loadedBy: "Cadastro de produto",
      supplier: factory,
      location: "Divinopolis",
    });
  }

  event.currentTarget.reset();
  saveState();
  renderAll();
  showToast("Produto salvo.");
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
