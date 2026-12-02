import { normalizeSearch } from "./format.js";
import { state } from "./state.js";

export const users = [
  { user: "ana", name: "Ana Luisa", role: "Gestao" },
  { user: "camila", name: "Camila", role: "Vendas" },
  { user: "tiago", name: "Tiago", role: "Estoque" },
  { user: "laiz", name: "Laiz", role: "Financeiro" },
  { user: "juliana", name: "Juliana", role: "Logistica" },
  { user: "anderson", name: "Anderson", role: "Usuario" },
];

export const permissionModules = [
  { id: "dashboard", label: "Painel" },
  { id: "estoque", label: "Estoque" },
  { id: "clientes", label: "Clientes" },
  { id: "produtos", label: "Produtos" },
  { id: "pedidos", label: "Pedidos" },
  { id: "logistica", label: "Logistica" },
  { id: "fretes", label: "Fretes" },
  { id: "financeiro", label: "Financeiro" },
  { id: "relatorios", label: "Relatorios" },
  { id: "notas", label: "Notas fiscais" },
  { id: "configuracoes", label: "Configurações" },
];

export function defaultPermissions() {
  return permissionModules.reduce((permissions, module) => {
    permissions[module.id] = false;
    return permissions;
  }, {});
}

function fullPermissions() {
  return permissionModules.reduce((permissions, module) => {
    permissions[module.id] = true;
    return permissions;
  }, {});
}

export function isAdministratorUser(user) {
  if (typeof user?.administrator === "boolean") return user.administrator;
  const userKey = normalizeSearch(user?.user || "");
  const name = normalizeSearch(user?.name || "");
  const role = normalizeSearch(user?.role || "");
  const email = String(user?.email || "")
    .trim()
    .toLowerCase();
  return (
    userKey === "ana" ||
    userKey === "fiscal" ||
    email === "fiscal@cimentocompanhia.com.br" ||
    name === "ana luisa" ||
    ["gestao", "gerencia", "administrador", "admin"].includes(role)
  );
}

export function permissionsForUser(user, savedPermissions = user?.permissions) {
  if (isAdministratorUser(user)) return fullPermissions();
  const base = defaultPermissions();
  const saved =
    savedPermissions && typeof savedPermissions === "object"
      ? savedPermissions
      : {};
  permissionModules.forEach((module) => {
    if (typeof saved[module.id] === "boolean")
      base[module.id] = saved[module.id];
  });
  return base;
}

function serializeUsersConfig() {
  return users.map((item) => ({
    user: item.user,
    email: item.email || "",
    name: item.name,
    role: item.role || "Usuario",
    permissions: permissionsForUser(item),
    updatedAt: item.updatedAt || "",
  }));
}

export function applyUsersConfig(savedUsers) {
  if (!Array.isArray(savedUsers)) return;
  savedUsers.forEach((saved) => {
    if (!saved?.user || users.some((item) => item.user === saved.user)) return;
    users.push({
      authId: saved.authId,
      administrator: saved.administrator,
      user: saved.user,
      email: saved.email || "",
      name: saved.name || saved.user,
      role: saved.role || "Usuario",
      permissions: permissionsForUser(saved, saved.permissions),
      updatedAt: saved.updatedAt || "",
    });
  });
  users.forEach((user) => {
    const saved = savedUsers.find((item) => item.user === user.user);
    if (saved?.authId) user.authId = saved.authId;
    if (typeof saved?.administrator === "boolean")
      user.administrator = saved.administrator;
    if (saved?.name) user.name = saved.name;
    if (saved?.email) user.email = saved.email;
    if (saved?.role) user.role = saved.role;
    if (saved?.updatedAt) user.updatedAt = saved.updatedAt;
    user.permissions = permissionsForUser(user, saved?.permissions);
  });
}

export function syncUsersConfigToState() {
  if (typeof state === "undefined") return;
  state.usersConfig = serializeUsersConfig();
}

export function safeLocalJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    console.error(`Dados locais invalidos em ${key}:`, error);
    try {
      const backupKey = `${key}Backup${new Date().toISOString().replace(/[-:.TZ]/g, "")}`;
      localStorage.setItem(backupKey, localStorage.getItem(key) || "");
      localStorage.removeItem(key);
    } catch (backupError) {
      console.error(
        "Nao foi possivel criar backup do dado invalido:",
        backupError,
      );
    }
    return fallback;
  }
}
