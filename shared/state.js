import { normalizeCustomerRecord } from "../clientes/clientes.js";
import {
  canonicalPaymentMethod,
  cleanDriverName,
  cleanDriverOptions,
  normalizeSalespersonName,
} from "../configuracoes/configuracoes.js";
import {
  cleanupDuplicateImportedStockEntries,
  isDeletedManualStockEntry,
  makeEmptyLocations,
  normalizeStockProductsAndEntries,
  stockLocations,
} from "../estoque/estoque.js";
import { applyManualStockNumberMigration } from "../estoque/movimentacoes.js";
import {
  applyInitialFreightRatesIfNeeded,
  normalizeFreightRatesList,
} from "../fretes/fretes.js";
import { cleanOvNumber, extractDriverName } from "../notas/notas.js";
import { isDeletedProduct } from "../produtos/produtos.js";
import { persistStateLocally, sellerCityKey } from "./sync.js";
import {
  cleanDocument,
  makeId,
  normalizeSearch,
  plainCustomerText,
  today,
} from "./format.js";
import {
  applyDefaultSellerCitiesIfNeeded,
  restoreDouglasSellerCitiesFromCustomers,
} from "./migrations.js";
import {
  applyDefaultPaymentRulesIfNeeded,
  extractPaymentTerm,
  normalizeDeletedPaymentRuleKeys,
  normalizePaymentRulesList,
} from "./payments.js";
import {
  applyUsersConfig,
  permissionsForUser,
  safeLocalJson,
  syncUsersConfigToState,
  users,
} from "./users.js";

export const defaultPaymentMethods = [
  "Boleto",
  "Pix",
  "Cartao",
  "Cartao credito",
  "Cartao debito",
  "Dinheiro",
  "Cheque",
  "Deposito",
  "Transferencia",
  "Permuta",
];

const defaultPaymentTerms = [
  "7",
  "14",
  "15",
  "21",
  "28",
  "30",
  "35",
  "21/28",
  "21/28/35",
  "28/35",
  "30/45",
  "30/60",
];

export const state = {
  stock: [],
  orders: [],
  deletedOrders: [],
  deletedProductKeys: [],
  deletedManualStockEntryIds: [],
  deletedStockMovementKeys: [],
  deletedCustomerKeys: [],
  customers: [],
  receivables: [],
  usersConfig: [],
  salespeople: ["Edmilson", "Edson", "Balcao", "Vendas externas", "Douglas"],
  drivers: [],
  sellerCities: [],
  deletedSellerCityKeys: [],
  paymentRules: [],
  deletedPaymentRuleKeys: [],
  paymentTerms: [],
  freightRates: [],
  freightTypes: {},
  dashboardLockOverrides: {},
  stockLockDate: "",
  manualStockSequence: 0,
  reusableOrderIds: [],
  paymentMethods: [...defaultPaymentMethods],
  financialAccounts: [
    { id: "caixa", name: "Caixa", balance: 0 },
    { id: "banco", name: "Banco", balance: 0 },
    { id: "pix", name: "Pix", balance: 0 },
  ],
  notes: [],
  stockEntries: [],
  movements: [],
};

export const emptyStateTemplate = JSON.parse(JSON.stringify(state));

export function initializeLocalState({
  useCache = true,
  seedDefaults = true,
} = {}) {
  let customersTextNormalized = false;

  const savedUsers = useCache
    ? safeLocalJson("cimentoGestorUsers", null)
    : null;
  if (savedUsers) {
    applyUsersConfig(savedUsers);
  }
  users.forEach((user) => {
    user.permissions = permissionsForUser(user);
  });
  const savedState = useCache
    ? safeLocalJson("cimentoGestorState", null)
    : null;
  if (savedState) {
    Object.assign(state, savedState);
  }
  if (Array.isArray(state.usersConfig) && state.usersConfig.length) {
    applyUsersConfig(state.usersConfig);
    syncUsersConfigToState();
  } else {
    syncUsersConfigToState();
  }
  state.deletedOrders = Array.isArray(state.deletedOrders)
    ? state.deletedOrders
    : [];
  state.deletedProductKeys = Array.isArray(state.deletedProductKeys)
    ? state.deletedProductKeys
    : [];
  state.deletedManualStockEntryIds = Array.isArray(
    state.deletedManualStockEntryIds,
  )
    ? state.deletedManualStockEntryIds
    : [];
  state.deletedStockMovementKeys = Array.isArray(state.deletedStockMovementKeys)
    ? state.deletedStockMovementKeys
    : [];
  state.deletedCustomerKeys = Array.isArray(state.deletedCustomerKeys)
    ? state.deletedCustomerKeys
    : [];
  state.customers = (state.customers || []).filter((customer) => {
    const customerKey =
      cleanDocument(customer.document) || normalizeSearch(customer.name);
    return !state.deletedCustomerKeys.includes(customerKey);
  });
  state.stock = Array.isArray(state.stock)
    ? state.stock.filter((product) => !isDeletedProduct(product))
    : [];
  state.reusableOrderIds = Array.isArray(state.reusableOrderIds)
    ? state.reusableOrderIds
    : [];
  state.drivers = Array.isArray(state.drivers)
    ? cleanDriverOptions(state.drivers)
    : [];
  state.freightRates = normalizeFreightRatesList(
    Array.isArray(state.freightRates) ? state.freightRates : [],
  );
  state.freightTypes =
    state.freightTypes && typeof state.freightTypes === "object"
      ? state.freightTypes
      : {};
  if (seedDefaults) applyInitialFreightRatesIfNeeded();
  state.dashboardLockOverrides =
    state.dashboardLockOverrides &&
    typeof state.dashboardLockOverrides === "object"
      ? state.dashboardLockOverrides
      : {};
  if (
    state.dashboardLocked === true &&
    state.dashboardLockOverrides[today] === undefined
  ) {
    state.dashboardLockOverrides[today] = true;
  }
  state.dashboardLocked = false;
  state.stockLockDate = String(state.stockLockDate || "");
  state.orders.forEach((order) => {
    order.driver = order.driver || "";
    order.deliveryForecast = order.deliveryForecast || "";
    order.deliveryNote = order.deliveryNote || "";
    order.observation = order.observation || "";
    order.stockLocation = order.stockLocation || "Divinopolis";
    order.directLoad = Boolean(
      order.directLoad || order.sourceEntryId || order.sourceInvoice,
    );
    order.panelDate = order.panelDate || "";
    order.dailyLoadSlot = order.dailyLoadSlot ?? "";
    if (!order.deliveryStatus) {
      order.deliveryStatus = "Entregue";
      order.stockPosted = true;
      return;
    }
    if (
      ["Em carregamento", "Saiu para entrega"].includes(order.deliveryStatus)
    ) {
      order.deliveryStatus = "Pedido";
    }
    order.stockPosted =
      order.deliveryStatus === "Entregue" ? true : Boolean(order.stockPosted);
    order.sellerUser = order.sellerUser || "nao-informado";
    order.sellerName = order.sellerName || "Nao informado";
    order.sellerRole = order.sellerRole || "Responsavel nao informado";
    order.salesperson = order.salesperson || "Nao informado";
    order.date = order.date || today;
    order.paymentTerm = order.paymentTerm || "";
    order.freightType = order.freightType === "retorno" ? "retorno" : "entrega";
    order.pickupOrder = order.pickupOrder === true;
  });
  state.stockEntries = (state.stockEntries || []).filter(
    (entry) =>
      !isDeletedManualStockEntry(entry, state.deletedManualStockEntryIds),
  );
  state.stockEntries.forEach((entry, index) => {
    entry.id =
      entry.id ||
      `ENT-${entry.invoice || "SEMNF"}-${index}-${Date.now().toString().slice(-5)}`;
    entry.allocations = Array.isArray(entry.allocations)
      ? entry.allocations
      : [];
    entry.distributionStarted = Boolean(
      entry.distributionStarted || entry.allocations.length,
    );
    entry.location = stockLocations.includes(entry.location)
      ? entry.location
      : "";
    entry.linkedOrderId = entry.linkedOrderId || "";
    entry.observation = entry.observation || "";
    const entryObservation = [
      entry.factoryOrder,
      entry.ovNumber,
      entry.observation,
    ]
      .filter(Boolean)
      .join(" ");
    const entryOvNumber = cleanOvNumber(entryObservation);
    const entryDriver = extractDriverName(entryObservation);
    entry.ovNumber = entryOvNumber || entry.ovNumber || "";
    if (entryOvNumber) entry.factoryOrder = entryOvNumber;
    if (
      entryDriver &&
      (!entry.loadedBy || normalizeSearch(entry.loadedBy).includes("informado"))
    ) {
      entry.loadedBy = entryDriver;
    }
    entry.loadedBy = cleanDriverName(entry.loadedBy);
  });
  normalizeStockProductsAndEntries();
  applyManualStockNumberMigration();
  state.notes = state.notes || [];
  state.paymentMethods =
    Array.isArray(state.paymentMethods) && state.paymentMethods.length
      ? state.paymentMethods
      : [...defaultPaymentMethods];
  const extractedPaymentTerms = state.paymentMethods
    .map(extractPaymentTerm)
    .filter(Boolean);
  state.paymentMethods = state.paymentMethods.filter(
    (method) => !extractPaymentTerm(method),
  );
  state.paymentMethods = Array.from(
    new Set(
      [...defaultPaymentMethods, ...state.paymentMethods].filter(Boolean),
    ),
  );
  if (!state.paymentMethods.length)
    state.paymentMethods = [...defaultPaymentMethods];
  state.paymentTerms = Array.isArray(state.paymentTerms)
    ? state.paymentTerms
    : [];
  state.paymentTerms = Array.from(
    new Set(
      [
        ...defaultPaymentTerms,
        ...state.paymentTerms.map((term) => plainCustomerText(term || "")),
        ...extractedPaymentTerms,
      ].filter(Boolean),
    ),
  );
  state.salespeople =
    Array.isArray(state.salespeople) && state.salespeople.length
      ? state.salespeople
      : ["Edmilson", "Edson", "Balcao", "Vendas externas", "Douglas"];
  state.salespeople = Array.from(
    new Set(
      state.salespeople
        .map((seller) => String(seller || "").trim())
        .filter(Boolean),
    ),
  );
  state.sellerCities = Array.isArray(state.sellerCities)
    ? state.sellerCities
    : [];
  state.deletedSellerCityKeys = Array.isArray(state.deletedSellerCityKeys)
    ? state.deletedSellerCityKeys
    : [];
  state.sellerCities = state.sellerCities
    .map((rule, index) => ({
      id: rule.id || `cidade-${Date.now()}-${index}`,
      city: String(rule.city || "").trim(),
      uf: String(rule.uf || "")
        .trim()
        .toUpperCase(),
      salesperson: state.salespeople.includes(rule.salesperson)
        ? rule.salesperson
        : state.salespeople[0] || "",
    }))
    .filter(
      (rule) =>
        rule.city &&
        rule.salesperson &&
        !state.deletedSellerCityKeys.includes(sellerCityKey(rule)),
    );
  if (seedDefaults) applyDefaultSellerCitiesIfNeeded();
  state.deletedPaymentRuleKeys = normalizeDeletedPaymentRuleKeys(
    state.deletedPaymentRuleKeys,
  );
  state.paymentRules = normalizePaymentRulesList(
    state.paymentRules,
    state.deletedPaymentRuleKeys,
  );
  if (seedDefaults) applyDefaultPaymentRulesIfNeeded();
  state.paymentTerms = Array.from(
    new Set(
      [
        ...state.paymentTerms,
        ...state.paymentRules.map((rule) => plainCustomerText(rule.term || "")),
        ...state.customers.map((customer) =>
          plainCustomerText(customer.paymentTerm || ""),
        ),
      ].filter(Boolean),
    ),
  );
  state.financialAccounts =
    Array.isArray(state.financialAccounts) && state.financialAccounts.length
      ? state.financialAccounts
      : [
          { id: "caixa", name: "Caixa", balance: 0 },
          { id: "banco", name: "Banco", balance: 0 },
          { id: "pix", name: "Pix", balance: 0 },
        ];
  state.financialAccounts.forEach((account, index) => {
    account.id = account.id || makeId(account.name || `conta-${index}`);
    account.name = account.name || `Conta ${index + 1}`;
    account.balance = Number(account.balance || 0);
  });
  state.receivables = state.receivables || [];
  state.customers = state.customers || [];
  state.customers.forEach((customer) => {
    normalizeCustomerRecord(customer, () => {
      customersTextNormalized = true;
    });
    const savedSalesperson = plainCustomerText(customer.salesperson || "");
    customer.salesperson =
      normalizeSalespersonName(savedSalesperson) || savedSalesperson;
    const savedPayment = plainCustomerText(customer.payment || "");
    customer.payment = canonicalPaymentMethod(savedPayment) || savedPayment;
    customer.paymentTerm = plainCustomerText(customer.paymentTerm || "");
  });
  if (seedDefaults) restoreDouglasSellerCitiesFromCustomers();
  state.paymentRules.forEach((rule) => {
    if (rule.type !== "customer") return;
    const customer = rule.document
      ? state.customers.find((item) => item.document === rule.document)
      : state.customers.find(
          (item) =>
            normalizeSearch(item.name) === normalizeSearch(rule.reference),
        );
    if (!customer) return;
    customersTextNormalized = true;
    customer.payment = state.paymentMethods.includes(rule.payment)
      ? rule.payment
      : customer.payment || "";
    customer.paymentTerm = plainCustomerText(
      rule.term || customer.paymentTerm || "",
    );
  });
  if (state.paymentRules.some((rule) => rule.type === "customer")) {
    customersTextNormalized = true;
    state.paymentRules = state.paymentRules.filter(
      (rule) => rule.type !== "customer",
    );
  }
  if (customersTextNormalized) {
    persistStateLocally();
  }
  state.receivables.forEach((receivable, index) => {
    const order = state.orders.find((item) => item.id === receivable.origin);
    receivable.id =
      receivable.id || `${receivable.origin || "REC"}-P${index + 1}`;
    receivable.installment = receivable.installment || "1/1";
    receivable.payment =
      receivable.payment ||
      order?.payment ||
      state.paymentMethods[0] ||
      "Boleto";
    receivable.accountId = receivable.accountId || "";
    receivable.value = Number(receivable.value || 0);
    receivable.paidValue =
      receivable.status === "Recebido"
        ? Number(receivable.paidValue || receivable.value || 0)
        : Number(receivable.paidValue || 0);
    receivable.salesperson =
      receivable.salesperson || order?.salesperson || "Nao informado";
    receivable.billingStatus = receivable.billingStatus || "Nao faturado";
    receivable.paymentDate = receivable.paymentDate || "";
    receivable.receivedBy = receivable.receivedBy || "";
    receivable.cancelledBy = receivable.cancelledBy || "";
    receivable.cancelledAt = receivable.cancelledAt || "";
  });
  state.notes.forEach((note) => {
    note.linkedOrderId = note.linkedOrderId || "";
    note.linkedOrderIds = Array.isArray(note.linkedOrderIds)
      ? note.linkedOrderIds
      : note.linkedOrderId
        ? [note.linkedOrderId]
        : [];
    const noteObservation = [note.factoryOrder, note.ovNumber]
      .filter(Boolean)
      .join(" ");
    const noteOvNumber = cleanOvNumber(noteObservation);
    note.factoryOrder = noteOvNumber || note.factoryOrder || "";
    note.loadedBy = cleanDriverName(note.loadedBy || "");
    note.ovNumber = noteOvNumber || note.ovNumber || "";
    note.location = note.location || "Divinopolis";
  });
  state.stock.forEach((item) => {
    item.locations = item.locations || {
      ...makeEmptyLocations(),
      Divinopolis: Number(item.qty || 0),
    };
    stockLocations.forEach((location) => {
      item.locations[location] = Number(item.locations[location] || 0);
    });
    item.qty = stockLocations.reduce(
      (sum, location) => sum + item.locations[location],
      0,
    );
  });
  if (cleanupDuplicateImportedStockEntries()) {
    persistStateLocally();
  }
}
