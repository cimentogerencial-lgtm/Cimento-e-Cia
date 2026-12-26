export function qs(selector) {
  return document.querySelector(selector);
}

export function qsa(selector) {
  return Array.from(document.querySelectorAll(selector));
}

export function debounce(callback, delay = 350) {
  let timeout;
  return (...args) => {
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => callback(...args), delay);
  };
}

let toastHideTimer = null;

export function showToast(message) {
  const toast = qs("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  const messageText = String(message || "").toLowerCase();
  const isImportant = [
    "supabase",
    "erro",
    "falha",
    "não confirm",
    "nao confirm",
  ].some((term) => messageText.includes(term));
  const delay = isImportant ? 20000 : 7000;
  window.clearTimeout(toastHideTimer);
  toastHideTimer = window.setTimeout(
    () => toast.classList.remove("show"),
    delay,
  );
}

export function statusClass(status) {
  if (
    [
      "Recebido",
      "Importada",
      "Importada vinculada",
      "Normal",
      "Entregue",
    ].includes(status)
  )
    return "ok";
  if (["Baixo", "Aberto", "Pedido", "Parcial"].includes(status)) return "warn";
  return "danger";
}
