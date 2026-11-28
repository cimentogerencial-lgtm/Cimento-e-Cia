import {
  canonicalPaymentMethod,
  cleanDriverName,
  normalizeSalespersonName
} from "../configuracoes/configuracoes.js";
import {
  cleanupDuplicateImportedStockEntries,
  isDeletedManualStockEntry,
  normalizeLocation,
  normalizeStockProductsAndEntries
} from "../estoque/estoque.js";
import { stockMovementSyncKey } from "../estoque/movimentacoes.js";
import { normalizeFreightRatesList } from "../fretes/fretes.js";
import { syncCurrentSessionPermissions } from "../login/login.js";
import { isDeletedProduct } from "../produtos/produtos.js";
import { qs, showToast } from "./dom.js";
import { cleanDocument, normalizeSearch, plainCustomerText } from "./format.js";
import { renderAll } from "./navigation.js";
import {
  normalizeDeletedPaymentRuleKeys,
  normalizePaymentRulesList,
  paymentRuleKey
} from "./payments.js";
import { defaultPaymentMethods, emptyStateTemplate, state } from "./state.js";
import { applyUsersConfig, syncUsersConfigToState } from "./users.js";

let cloudDb = null;

let cloudDocRef = null;

let cloudCollectionRef = null;

let cloudDocumentId = "cimento-e-cia";

let cloudChunkCount = 0;

let cloudChunkPrefix = "";

let cloudRevision = "";

export let cloudReady = false;

let cloudLoading = false;

let cloudSaveTimer = null;

let cloudUnsubscribe = null;

let applyingCloudState = false;

let cloudPendingLocalChanges = false;

let cloudLocalMutationVersion = 0;

let cloudSavedMutationVersion = 0;

let cloudSavePromise = null;

export let firebaseAuth = null;

export let firebaseReady = false;

export let lastCloudError = "";

let localStateStorageWarningShown = false;

const cloudChunkSize = 120000;

export function persistStateLocally() {
  try {
    localStorage.setItem("cimentoGestorState", JSON.stringify(state));
    return true;
  } catch (error) {
    console.warn("Cache local nao foi atualizado; o Firebase continua sendo a base oficial.", error);
    if (!localStateStorageWarningShown) {
      localStateStorageWarningShown = true;
      window.setTimeout(() => {
        if (qs("#toast")) showToast("Armazenamento local cheio. Os dados continuam sendo enviados ao Firebase.");
      }, 0);
    }
    return false;
  }
}

export function saveState() {
  persistStateLocally();
  cloudLocalMutationVersion += 1;
  cloudPendingLocalChanges = true;
  saveStateToCloud();
}

function saveStateToCloud() {
  if (!hasFirebaseUserSession() || !cloudReady || !cloudDocRef || cloudLoading || applyingCloudState) return;
  window.clearTimeout(cloudSaveTimer);
  cloudSaveTimer = window.setTimeout(saveStateToCloudNow, 1500);
}

function cloudSafeState() {
  return JSON.parse(JSON.stringify(state, (_key, value) => {
    if (value === undefined) return null;
    if (typeof value === "number" && !Number.isFinite(value)) return 0;
    return value;
  }));
}

function setupCloudDocumentRefs(settings) {
  const documentPath = settings.documentPath || "empresas/cimento-e-cia";
  const segments = documentPath.split("/").filter(Boolean);
  if (segments.length < 2 || segments.length % 2 !== 0) {
    throw new Error("documentPath invalido no firebase-config.js");
  }
  const collectionPath = segments.slice(0, -1).join("/");
  cloudDocumentId = segments[segments.length - 1];
  cloudCollectionRef = cloudDb.collection(collectionPath);
  cloudDocRef = cloudCollectionRef.doc(cloudDocumentId);
}

function hasFirebaseUserSession() {
  if (!window.CIMENTO_FIREBASE?.enabled) return true;
  return Boolean(firebaseAuth?.currentUser);
}

function shouldIgnoreCloudErrorBeforeLogin(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();
  const isPermissionError = code === "permission-denied" || message.includes("permission-denied");
  return isPermissionError && window.CIMENTO_FIREBASE?.enabled && !hasFirebaseUserSession();
}

function cloudChunkDoc(index, prefix = cloudChunkPrefix) {
  const base = prefix || `${cloudDocumentId}-chunk`;
  return cloudCollectionRef.doc(`${base}-${String(index).padStart(4, "0")}`);
}

async function readCloudStateFromSnapshot(snapshot, attempt = 0) {
  if (!snapshot.exists) return { exists: false, state: null };
  const data = snapshot.data() || {};
  if (data.state) {
    cloudChunkCount = 0;
    cloudChunkPrefix = "";
    cloudRevision = data.revision || "";
    return { exists: true, state: data.state };
  }
  if (data.stateFormat !== "chunks-v1" || !Number(data.chunkCount)) {
    cloudChunkCount = Number(data.chunkCount || 0);
    cloudChunkPrefix = String(data.chunkPrefix || "");
    cloudRevision = data.revision || "";
    return { exists: true, state: null };
  }
  const count = Number(data.chunkCount || 0);
  const expectedRevision = String(data.revision || "");
  const expectedChunkPrefix = String(data.chunkPrefix || "");
  const chunkReads = [];
  for (let index = 0; index < count; index += 1) {
    chunkReads.push(cloudChunkDoc(index, expectedChunkPrefix).get({ source: "server" }));
  }
  const chunkSnapshots = await Promise.all(chunkReads);
  const chunksAreComplete = chunkSnapshots.every((chunkSnapshot, index) => {
    const chunkData = chunkSnapshot.data() || {};
    return chunkSnapshot.exists
      && Number(chunkData.index) === index
      && String(chunkData.revision || "") === expectedRevision
      && typeof chunkData.text === "string";
  });
  const stateJson = chunkSnapshots
    .map((chunkSnapshot) => chunkSnapshot.data()?.text || "")
    .join("");
  const sizeMatches = !Number(data.stateSize) || stateJson.length === Number(data.stateSize);
  if (!chunksAreComplete || !sizeMatches) {
    if (attempt < 5) {
      await new Promise((resolve) => window.setTimeout(resolve, 180 * (attempt + 1)));
      const freshSnapshot = await cloudDocRef.get({ source: "server" });
      return readCloudStateFromSnapshot(freshSnapshot, attempt + 1);
    }
    throw new Error("Blocos do Firebase pertencem a versoes diferentes. Tente novamente.");
  }
  let parsedState = null;
  try {
    parsedState = stateJson ? JSON.parse(stateJson) : null;
  } catch (error) {
    if (attempt < 5) {
      await new Promise((resolve) => window.setTimeout(resolve, 180 * (attempt + 1)));
      const freshSnapshot = await cloudDocRef.get({ source: "server" });
      return readCloudStateFromSnapshot(freshSnapshot, attempt + 1);
    }
    throw error;
  }
  cloudChunkCount = count;
  cloudChunkPrefix = expectedChunkPrefix;
  cloudRevision = expectedRevision;
  return { exists: true, state: parsedState };
}

async function readCloudState() {
  return readCloudStateFromSnapshot(await cloudDocRef.get({ source: "server" }));
}

async function writeCloudState(extra = {}) {
  const stateJson = JSON.stringify(cloudSafeState());
  const chunks = [];
  for (let index = 0; index < stateJson.length; index += cloudChunkSize) {
    chunks.push(stateJson.slice(index, index + cloudChunkSize));
  }
  const revision = `${Date.now()}-${chunks.length}-${stateJson.length}-${Math.random().toString(36).slice(2, 10)}`;
  const nextChunkPrefix = `${cloudDocumentId}-revision-${revision}-chunk`;
  const previousChunkPrefix = cloudChunkPrefix;
  const previousChunkCount = cloudChunkCount;
  const batch = cloudDb.batch();
  chunks.forEach((text, index) => {
    batch.set(cloudChunkDoc(index, nextChunkPrefix), {
      index,
      text,
      revision,
      updatedAt: new Date().toISOString()
    });
  });
  for (let index = 0; index < previousChunkCount; index += 1) {
    batch.delete(cloudChunkDoc(index, previousChunkPrefix));
  }
  const deleteOldInlineState = window.firebase?.firestore?.FieldValue?.delete;
  batch.set(cloudDocRef, {
    ...extra,
    updatedAt: new Date().toISOString(),
    stateFormat: "chunks-v1",
    chunkCount: chunks.length,
    chunkPrefix: nextChunkPrefix,
    stateSize: stateJson.length,
    revision,
    ...(deleteOldInlineState ? { state: deleteOldInlineState() } : {})
  }, { merge: true });
  await batch.commit();
  cloudChunkCount = chunks.length;
  cloudChunkPrefix = nextChunkPrefix;
  cloudRevision = revision;
}

function cloneStateSnapshot(value) {
  return JSON.parse(JSON.stringify(value || {}));
}

function mergePrimitiveArray(remoteItems, localItems, cleanFn = (value) => value) {
  const merged = [];
  const seen = new Set();
  [...(remoteItems || []), ...(localItems || [])].forEach((item) => {
    const value = cleanFn(item);
    const key = normalizeSearch(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    merged.push(value);
  });
  return merged;
}

function mergeObjectArray(remoteItems, localItems, keyFn) {
  const map = new Map();
  [...(remoteItems || []), ...(localItems || [])].forEach((item) => {
    if (!item) return;
    const key = keyFn(item);
    if (!key) return;
    map.set(key, { ...(map.get(key) || {}), ...item });
  });
  return Array.from(map.values());
}

function mergeLatestUpdatedObjectArray(remoteItems, localItems, keyFn) {
  const map = new Map();
  [...(remoteItems || []), ...(localItems || [])].forEach((item) => {
    if (!item) return;
    const key = keyFn(item);
    if (!key) return;
    const current = map.get(key);
    if (!current) {
      map.set(key, { ...item });
      return;
    }
    const currentUpdatedAt = String(current.updatedAt || "");
    const nextUpdatedAt = String(item.updatedAt || "");
    if (currentUpdatedAt && !nextUpdatedAt) return;
    if (!currentUpdatedAt || nextUpdatedAt >= currentUpdatedAt) {
      map.set(key, { ...current, ...item });
    }
  });
  return Array.from(map.values());
}

function mergeLatestCustomerArray(remoteItems, localItems) {
  const customerKey = (item) => cleanDocument(item?.document) || normalizeSearch(item?.name);
  const sources = new Map();
  [...(remoteItems || []), ...(localItems || [])].forEach((customer) => {
    if (!customer) return;
    const key = customerKey(customer);
    if (!key) return;
    if (!sources.has(key)) sources.set(key, []);
    sources.get(key).push(customer);
  });
  return mergeLatestUpdatedObjectArray(remoteItems, localItems, customerKey).map((customer) => {
    const candidates = (sources.get(customerKey(customer)) || [])
      .slice()
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    const preservedValue = (field) => {
      const current = plainCustomerText(customer[field] || "");
      if (current) return current;
      const previous = candidates.find((item) => plainCustomerText(item[field] || ""));
      return previous ? plainCustomerText(previous[field]) : "";
    };
    return {
      ...customer,
      salesperson: preservedValue("salesperson"),
      payment: preservedValue("payment"),
      paymentTerm: preservedValue("paymentTerm")
    };
  });
}

export function sellerCityKey(rule) {
  return `${normalizeSearch(rule?.city || "")}|${normalizeSearch(rule?.uf || "MG")}`;
}

function mergeCloudAndLocalState(remoteState, localState) {
  const merged = Object.assign(
    cloneStateSnapshot(emptyStateTemplate),
    cloneStateSnapshot(remoteState),
    cloneStateSnapshot(localState)
  );
  merged.stock = mergeLatestUpdatedObjectArray(remoteState?.stock, localState?.stock, (item) => item.id || normalizeSearch(item.product));
  merged.orders = mergeLatestUpdatedObjectArray(remoteState?.orders, localState?.orders, (item) => item.id);
  merged.deletedOrders = mergeObjectArray(remoteState?.deletedOrders, localState?.deletedOrders, (item) => item.orderId || item.id);
  const deletedOrderIds = new Set((merged.deletedOrders || []).map((item) => item.orderId || item.id).filter(Boolean));
  merged.orders = (merged.orders || []).filter((order) => !deletedOrderIds.has(order.id));
  merged.deletedProductKeys = mergePrimitiveArray(remoteState?.deletedProductKeys, localState?.deletedProductKeys, (value) => String(value || "").trim());
  merged.deletedManualStockEntryIds = mergePrimitiveArray(remoteState?.deletedManualStockEntryIds, localState?.deletedManualStockEntryIds, (value) => String(value || "").trim());
  merged.deletedStockMovementKeys = mergePrimitiveArray(remoteState?.deletedStockMovementKeys, localState?.deletedStockMovementKeys, (value) => String(value || "").trim());
  merged.stock = (merged.stock || []).filter((product) => !isDeletedProduct(product, merged.deletedProductKeys));
  merged.deletedCustomerKeys = mergePrimitiveArray(remoteState?.deletedCustomerKeys, localState?.deletedCustomerKeys, (value) => cleanDocument(value) || normalizeSearch(value));
  const deletedCustomerKeys = new Set(merged.deletedCustomerKeys || []);
  merged.customers = mergeLatestCustomerArray(remoteState?.customers, localState?.customers)
    .filter((customer) => !deletedCustomerKeys.has(cleanDocument(customer.document) || normalizeSearch(customer.name)));
  merged.receivables = mergeLatestUpdatedObjectArray(remoteState?.receivables, localState?.receivables, (item) => item.id || `${item.origin || ""}-${item.installment || ""}-${item.dueDate || ""}`);
  const activeOrderIds = new Set((merged.orders || []).map((order) => order.id).filter(Boolean));
  const localOrderIds = new Set((localState?.orders || []).map((order) => order.id).filter(Boolean));
  const localReceivableIds = new Set((localState?.receivables || []).map((item) => item.id).filter(Boolean));
  merged.receivables = (merged.receivables || []).filter((item) => {
    if (!activeOrderIds.has(item.origin)) return false;
    return !localOrderIds.has(item.origin) || localReceivableIds.has(item.id);
  });
  merged.usersConfig = mergeLatestUpdatedObjectArray(remoteState?.usersConfig, localState?.usersConfig, (item) => item.user || normalizeSearch(item.name));
  merged.deletedSellerCityKeys = mergePrimitiveArray(remoteState?.deletedSellerCityKeys, localState?.deletedSellerCityKeys, (value) => String(value || "").trim());
  const deletedSellerCityKeys = new Set(merged.deletedSellerCityKeys || []);
  merged.sellerCities = mergeObjectArray(remoteState?.sellerCities, localState?.sellerCities, sellerCityKey)
    .filter((rule) => !deletedSellerCityKeys.has(sellerCityKey(rule)));
  merged.deletedPaymentRuleKeys = normalizeDeletedPaymentRuleKeys([
    ...(Array.isArray(remoteState?.deletedPaymentRuleKeys) ? remoteState.deletedPaymentRuleKeys : []),
    ...(Array.isArray(localState?.deletedPaymentRuleKeys) ? localState.deletedPaymentRuleKeys : [])
  ]);
  merged.paymentRules = normalizePaymentRulesList(
    mergeObjectArray(remoteState?.paymentRules, localState?.paymentRules, (item) => paymentRuleKey(item) || item.id || `${item.type || ""}-${normalizeSearch(item.reference)}-${normalizeSearch(item.payment || item.method)}-${normalizeSearch(item.term)}`),
    merged.deletedPaymentRuleKeys
  );
  merged.freightRates = normalizeFreightRatesList(mergeObjectArray(remoteState?.freightRates, localState?.freightRates, (item) => item.id || `${item.type || ""}-${normalizeSearch(item.city)}`));
  merged.financialAccounts = mergeLatestUpdatedObjectArray(remoteState?.financialAccounts, localState?.financialAccounts, (item) => item.id || normalizeSearch(item.name));
  merged.notes = mergeLatestUpdatedObjectArray(remoteState?.notes, localState?.notes, (item) => item.id || `${item.number || item.invoice || item.key || ""}-${normalizeSearch(item.supplier)}`);
  merged.stockEntries = mergeLatestUpdatedObjectArray(remoteState?.stockEntries, localState?.stockEntries, (item) => item.id || `${item.invoice || ""}-${normalizeSearch(item.product)}-${normalizeLocation(item.location)}-${item.quantity || ""}-${item.date || ""}`);
  merged.stockEntries = (merged.stockEntries || []).filter((entry) => !isDeletedManualStockEntry(entry, merged.deletedManualStockEntryIds));
  merged.movements = mergeObjectArray(remoteState?.movements, localState?.movements, (item) => item.id || item.sourceId || `${item.sourceInvoice || ""}-${item.allocationId || ""}-${item.date || ""}-${normalizeSearch(item.op)}-${normalizeSearch(item.product)}-${item.qty || ""}`);
  const deletedStockMovementKeys = new Set(merged.deletedStockMovementKeys || []);
  merged.movements = (merged.movements || []).filter((item) => !deletedStockMovementKeys.has(stockMovementSyncKey(item)));
  merged.salespeople = mergePrimitiveArray(remoteState?.salespeople, localState?.salespeople, (value) => normalizeSearch(value));
  merged.drivers = mergePrimitiveArray(remoteState?.drivers, localState?.drivers, (value) => cleanDriverName(value));
  merged.paymentMethods = mergePrimitiveArray(remoteState?.paymentMethods, localState?.paymentMethods, (value) => {
    const method = String(value || "").trim();
    return defaultPaymentMethods.find((item) => normalizeSearch(item) === normalizeSearch(method)) || method;
  });
  merged.paymentTerms = mergePrimitiveArray(remoteState?.paymentTerms, localState?.paymentTerms, (value) => String(value || "").trim());
  merged.freightTypes = { ...(remoteState?.freightTypes || {}), ...(localState?.freightTypes || {}) };
  merged.dashboardLockOverrides = { ...(remoteState?.dashboardLockOverrides || {}), ...(localState?.dashboardLockOverrides || {}) };
  merged.manualStockSequence = Math.max(Number(remoteState?.manualStockSequence || 0), Number(localState?.manualStockSequence || 0));
  merged.reusableOrderIds = mergePrimitiveArray(remoteState?.reusableOrderIds, localState?.reusableOrderIds, (value) => String(value || "").trim());
  normalizeStockProductsAndEntries(merged);
  return merged;
}

function replaceStateContents(nextState) {
  Object.keys(state).forEach((key) => delete state[key]);
  Object.assign(state, cloneStateSnapshot(emptyStateTemplate), nextState || {});
}

function applyMergedCloudState(cloudState, shouldKeepLocalPendingChanges = false) {
  const localSnapshot = cloneStateSnapshot(state);
  const nextState = shouldKeepLocalPendingChanges
    ? mergeCloudAndLocalState(cloudState || {}, localSnapshot)
    : cloneStateSnapshot(cloudState || {});
  replaceStateContents(nextState);
  state.customers = Array.isArray(state.customers) ? state.customers : [];
  state.customers.forEach((customer) => {
    const savedSalesperson = plainCustomerText(customer.salesperson || "");
    customer.salesperson = normalizeSalespersonName(savedSalesperson) || savedSalesperson;
    const savedPayment = plainCustomerText(customer.payment || "");
    customer.payment = canonicalPaymentMethod(savedPayment) || savedPayment;
    customer.paymentTerm = plainCustomerText(customer.paymentTerm || "");
  });
  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys) ? state.deletedCustomerKeys : [];
  const customerCountBeforeCleanup = (state.customers || []).length;
  state.customers = (state.customers || []).filter((customer) => {
    const customerKey = cleanDocument(customer.document) || normalizeSearch(customer.name);
    return !state.deletedCustomerKeys.includes(customerKey);
  });
  const cleanedDeletedCustomers = state.customers.length !== customerCountBeforeCleanup;
  state.deletedSellerCityKeys = Array.isArray(state.deletedSellerCityKeys) ? state.deletedSellerCityKeys : [];
  const sellerCityCountBeforeCleanup = (state.sellerCities || []).length;
  const deletedSellerCityKeys = new Set(state.deletedSellerCityKeys);
  state.sellerCities = mergeObjectArray([], state.sellerCities || [], sellerCityKey)
    .filter((rule) => !deletedSellerCityKeys.has(sellerCityKey(rule)));
  const cleanedSellerCities = state.sellerCities.length !== sellerCityCountBeforeCleanup;
  if (Array.isArray(state.usersConfig) && state.usersConfig.length) {
    applyUsersConfig(state.usersConfig);
    syncUsersConfigToState();
  } else {
    syncUsersConfigToState();
  }
  syncCurrentSessionPermissions();
  const cleanedDuplicateEntries = cleanupDuplicateImportedStockEntries();
  const normalizedStockProducts = normalizeStockProductsAndEntries();
  return cleanedDuplicateEntries || normalizedStockProducts || cleanedDeletedCustomers || cleanedSellerCities;
}

async function mergeLatestCloudStateBeforeSave() {
  if (!cloudReady || !cloudDocRef || cloudLoading || applyingCloudState) return;
  const localSnapshot = cloudSafeState();
  const latestCloud = await readCloudState();
  if (!latestCloud.exists || !latestCloud.state) return;
  replaceStateContents(mergeCloudAndLocalState(latestCloud.state, localSnapshot));
  persistStateLocally();
}

function applyCloudStateWithLocalBackup(cloudState, _localState) {
  return applyMergedCloudState(cloudState, true);
}

function persistCleanedCloudState() {
  saveState();
  window.setTimeout(() => saveStateToCloudNow(), 800);
}

export async function saveStateToCloudNow() {
  if (cloudSavePromise) {
    const saved = await cloudSavePromise;
    if (cloudSavedMutationVersion < cloudLocalMutationVersion) {
      window.clearTimeout(cloudSaveTimer);
      cloudSaveTimer = window.setTimeout(saveStateToCloudNow, 100);
    }
    return saved && cloudSavedMutationVersion >= cloudLocalMutationVersion;
  }
  if (!hasFirebaseUserSession() || !cloudReady || !cloudDocRef || cloudLoading || applyingCloudState) return false;
  const targetMutationVersion = cloudLocalMutationVersion;
  window.clearTimeout(cloudSaveTimer);
  cloudSaveTimer = null;
  cloudPendingLocalChanges = true;
  cloudSavePromise = (async () => {
    try {
      await mergeLatestCloudStateBeforeSave();
      await writeCloudState();
      cloudSavedMutationVersion = Math.max(cloudSavedMutationVersion, targetMutationVersion);
      cloudPendingLocalChanges = cloudSavedMutationVersion < cloudLocalMutationVersion;
      clearCloudError();
      return true;
    } catch (error) {
      if (shouldIgnoreCloudErrorBeforeLogin(error)) return false;
      cloudPendingLocalChanges = true;
      console.error("Erro ao salvar no Firebase:", error);
      lastCloudError = error?.code || error?.message || "erro ao salvar";
      showCloudError(`Firebase nao salvou: ${lastCloudError}`);
      return false;
    }
  })();
  const saved = await cloudSavePromise;
  cloudSavePromise = null;
  if (cloudSavedMutationVersion < cloudLocalMutationVersion && hasFirebaseUserSession() && cloudReady) {
    window.clearTimeout(cloudSaveTimer);
    cloudSaveTimer = window.setTimeout(saveStateToCloudNow, 100);
  }
  return saved;
}

export async function initFirebaseSync() {
  const settings = window.CIMENTO_FIREBASE;
  if (!settings?.enabled) return;
  if (!window.firebase?.initializeApp || !window.firebase?.firestore || !window.firebase?.auth) {
    lastCloudError = "SDK do Firebase nao carregou";
    showCloudError("Firebase nao carregou. Verifique a internet ou publique a versao atualizada.");
    return;
  }

  try {
    lastCloudError = "";
    clearCloudError();
    if (!window.firebase.apps?.length) {
      window.firebase.initializeApp(settings.config);
    }
    firebaseAuth = window.firebase.auth();
    firebaseReady = true;
    if (!firebaseAuth.currentUser) {
      clearCloudError();
      return;
    }
    cloudDb = window.firebase.firestore();
    try {
      cloudDb.settings({ ignoreUndefinedProperties: true });
    } catch (_error) {
      // Settings can only be applied once per page load.
    }
    setupCloudDocumentRefs(settings);
    cloudReady = true;

    if (settings.syncEnabled === false) {
      showToast("Firebase pausado. Alterações ficam somente neste computador.");
      return;
    }

    cloudLoading = true;
    const cloudStateResult = await readCloudState();
    if (cloudStateResult.exists && cloudStateResult.state) {
      applyingCloudState = true;
      const cleanedCloudState = applyCloudStateWithLocalBackup(cloudStateResult.state);
      persistStateLocally();
      renderAll();
      applyingCloudState = false;
      if (cleanedCloudState) persistCleanedCloudState();
      showToast("Dados online carregados.");
    } else {
      await writeCloudState({ createdAt: new Date().toISOString() });
      showToast("Firebase conectado. Base inicial criada.");
    }
    if (cloudUnsubscribe) cloudUnsubscribe();
    cloudUnsubscribe = cloudDocRef.onSnapshot(async (liveSnapshot) => {
      if (!liveSnapshot.exists || cloudLoading) return;
      const liveData = liveSnapshot.data() || {};
      if (liveData.revision && liveData.revision === cloudRevision) return;
      const liveCloudState = await readCloudStateFromSnapshot(liveSnapshot);
      if (!liveCloudState.state) return;
      applyingCloudState = true;
      const cleanedLiveState = applyMergedCloudState(liveCloudState.state, true);
      persistStateLocally();
      renderAll();
      applyingCloudState = false;
      if (cleanedLiveState) persistCleanedCloudState();
    }, (error) => {
      if (shouldIgnoreCloudErrorBeforeLogin(error)) return;
      console.error("Erro ao sincronizar Firebase:", error);
      lastCloudError = error?.code || error?.message || "erro em tempo real";
      showCloudError(`Firebase em tempo real falhou: ${lastCloudError}`);
    });
  } catch (error) {
    if (shouldIgnoreCloudErrorBeforeLogin(error)) return;
    console.error("Erro ao conectar Firebase:", error);
    cloudReady = false;
    lastCloudError = error?.code || error?.message || "erro desconhecido";
    showCloudError(`Firebase nao conectou: ${lastCloudError}`);
  } finally {
    cloudLoading = false;
  }
}

export async function initFirebaseAppOnly() {
  const settings = window.CIMENTO_FIREBASE;
  if (!settings?.enabled) return;
  if (!window.firebase?.initializeApp || !window.firebase?.auth) return;
  if (!window.firebase.apps?.length) {
    window.firebase.initializeApp(settings.config);
  }
  firebaseAuth = window.firebase.auth();
  firebaseReady = true;
}

export function showCloudError(message) {
  const finalMessage = message || "Firebase nao conectou. Confira dominio, regras e internet.";
  showToast(finalMessage);
  const loginError = qs("#login-error");
  if (loginError) loginError.textContent = finalMessage;
  let banner = qs("#firebase-error-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "firebase-error-banner";
    banner.style.cssText = [
      "position:fixed",
      "left:16px",
      "right:16px",
      "bottom:16px",
      "z-index:9999",
      "background:#b42318",
      "color:#fff",
      "padding:14px 16px",
      "border-radius:8px",
      "font-weight:800",
      "box-shadow:0 12px 30px rgba(0,0,0,.25)"
    ].join(";");
    document.body.appendChild(banner);
  }
  banner.textContent = finalMessage;
}

function clearCloudError() {
  const banner = qs("#firebase-error-banner");
  if (banner) banner.remove();
}

export function stopFirebaseSync() {
  if (cloudUnsubscribe) {
    cloudUnsubscribe();
    cloudUnsubscribe = null;
  }
  cloudReady = false;
}
