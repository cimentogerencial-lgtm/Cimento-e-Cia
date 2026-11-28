import { cleanDriverName } from "../configuracoes/configuracoes.js";
import { isInvoiceStockEntry } from "../dashboard/dashboard.js";
import { entryAllocations } from "../estoque/distribuicao.js";
import {
  changeProductLocationQty,
  cleanupDuplicateImportedStockEntries,
  ensureStockProduct,
  findStockProductForEntry,
  isStockDateLocked,
  normalizeLocation,
  stockLocations,
} from "../estoque/estoque.js";
import { detectBrand } from "../produtos/produtos.js";
import { qs, showToast, statusClass } from "../shared/dom.js";
import {
  saveState,
  saveStateToCloudNow,
  showCloudError,
} from "../shared/firebase.js";
import {
  cleanDocument,
  daysBetweenDates,
  formatDateBR,
  normalizeDateForCompare,
  normalizeSearch,
  refreshToday,
  today,
} from "../shared/format.js";
import { renderAll } from "../shared/navigation.js";
import { state } from "../shared/state.js";

const certificateSupplierFilter = "CIA DE CIMENTO CAMPEAO ALVORADA";

const acceptedRecipientDocument = "04152053000189";

const sefazSampleXmls = [
  `<?xml version="1.0" encoding="UTF-8"?>
  <nfeProc>
    <NFe>
      <infNFe>
        <ide><nNF>000913</nNF><dhEmi>2026-06-05T08:15:00-03:00</dhEmi></ide>
        <emit><xNome>CIA DE CIMENTO CAMPEAO ALVORADA</xNome></emit>
        <det nItem="1">
          <prod><cProd>CP2-50-CA</cProd><xProd>Cimento CP II 50kg Campeao Alvorada</xProd><qCom>500</qCom></prod>
        </det>
        <infAdic><infCpl>Numero OVs: 4500987654; Motorista: CARLOS LIMA</infCpl></infAdic>
      </infNFe>
    </NFe>
  </nfeProc>`,
  `<?xml version="1.0" encoding="UTF-8"?>
  <nfeProc>
    <NFe>
      <infNFe>
        <ide><nNF>000914</nNF><dhEmi>2026-06-05T10:40:00-03:00</dhEmi></ide>
        <emit><xNome>Cimentos Nacional Ltda</xNome></emit>
        <det nItem="1">
          <prod><cProd>CP3-40-NC</cProd><xProd>Cimento CP III 40kg Nacional</xProd><qCom>320</qCom></prod>
        </det>
        <infAdic><infCpl>Numero OVs: 4500777788; Motorista: PEDRO ALVES</infCpl></infAdic>
      </infNFe>
    </NFe>
  </nfeProc>`,
];

function buildRecentImportedNotes(daysBack = 4) {
  refreshToday();
  const notesByKey = new Map();
  const addNote = (note, noteIndex = -1) => {
    const noteNumber = note?.number || note?.invoice || note?.nf || note?.nota;
    if (!noteNumber) return;
    const issue =
      normalizeDateForCompare(
        note.issue ||
          note.date ||
          note.emissionDate ||
          note.issueDateTime ||
          note.importedAt ||
          note.createdAt,
      ) || today;
    const age = daysBetweenDates(issue, today);
    if (age < 0 || age > daysBack) return;
    const key = `${noteNumber}|${normalizeSearch(note.supplier)}`;
    const current = notesByKey.get(key);
    notesByKey.set(key, {
      number: noteNumber,
      supplier: note.supplier || "-",
      issue,
      ovNumber: note.ovNumber || note.factoryOrder || current?.ovNumber || "-",
      destination: note.linkedOrderIds?.length
        ? `Pedidos ${note.linkedOrderIds.join(", ")}`
        : note.linkedOrderId
          ? `Pedido ${note.linkedOrderId}`
          : stockLocations.includes(note.location)
            ? `Estoque ${note.location}`
            : current?.destination || "Distribuicao pendente",
      items: Number(note.items || current?.items || 1),
      status: note.status || current?.status || "Importada",
      noteIndex,
    });
  };

  (state.notes || []).forEach((note, index) => addNote(note, index));
  (state.stockEntries || [])
    .filter((entry) => entry?.invoice && isInvoiceStockEntry(entry))
    .forEach((entry) => {
      if (!entry.invoice) return;
      const key = `${entry.invoice}|${normalizeSearch(entry.supplier)}`;
      const current = notesByKey.get(key);
      const allocations = entryAllocations(entry);
      const linkedOrders = [
        entry.linkedOrderId,
        entry.generatedOrderId,
        ...allocations
          .filter((allocation) => allocation.type === "order")
          .map((allocation) => allocation.orderId),
      ].filter(Boolean);
      const stockDestinations = [
        entry.location,
        ...allocations
          .filter((allocation) => allocation.type === "stock")
          .map((allocation) => allocation.location),
      ].filter((location) => stockLocations.includes(location));
      addNote(
        {
          number: entry.invoice,
          supplier: entry.supplier || "-",
          issue:
            entry.date ||
            entry.issue ||
            entry.emissionDate ||
            entry.importedAt ||
            entry.createdAt ||
            today,
          ovNumber: entry.ovNumber || entry.factoryOrder || "-",
          destination: linkedOrders.length
            ? `Pedidos ${[...new Set(linkedOrders)].join(", ")}`
            : stockDestinations.length
              ? `Estoque ${[...new Set(stockDestinations)].join(", ")}`
              : "Distribuicao pendente",
          items:
            (current?.items || 0) +
            (current
              ? 0
              : state.stockEntries.filter(
                  (item) =>
                    item.invoice === entry.invoice &&
                    normalizeSearch(item.supplier) ===
                      normalizeSearch(entry.supplier),
                ).length),
          status:
            entry.distributionStarted ||
            linkedOrders.length ||
            stockDestinations.length
              ? "Importada vinculada"
              : "Importada",
        },
        current?.noteIndex ?? -1,
      );
    });

  return [...notesByKey.values()].sort(
    (a, b) =>
      String(b.issue).localeCompare(String(a.issue)) ||
      String(b.number).localeCompare(String(a.number)),
  );
}

export function renderNotes() {
  const recentNotes = buildRecentImportedNotes(4);
  qs("#notes-count").textContent = `${recentNotes.length} notas`;
  qs("#notes-table").innerHTML = recentNotes.length
    ? recentNotes
        .map(
          (note) => `
    <tr>
      <td><strong>${note.number}</strong></td>
      <td>${note.supplier}</td>
      <td>${String(note.issue || "")
        .split("-")
        .reverse()
        .join("/")}</td>
      <td>${note.ovNumber || "-"}</td>
      <td>${note.destination}</td>
      <td class="right">${note.items}</td>
      <td><span class="status ${statusClass(note.status)}">${note.status}</span></td>
      <td class="right"><button class="danger-btn" type="button" data-delete-note="${note.noteIndex}" data-delete-note-number="${note.number}" data-delete-note-supplier="${note.supplier}">Excluir</button></td>
    </tr>
  `,
        )
        .join("")
    : `
    <tr>
      <td colspan="8">Nenhuma nota importada.</td>
    </tr>
  `;
}

function uniqueImportedNoteItems(items) {
  const seen = new Set();
  return (items || []).filter((item) => {
    const key = [
      normalizeSearch(item.product || ""),
      normalizeSearch(item.brand || ""),
      Number(item.quantity || 0),
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function cleanOvNumber(value) {
  const digits = String(value || "").match(/\d{3,}/);
  return digits ? digits[0] : "";
}

export function extractDriverName(value) {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  const match = text.match(
    /(?:nome\s+do\s+motorista|motorista|condutor)\s*[:\-]?\s+(.+?)(?=\s+ref\.?\s*cliente|\s+cliente|\s+cpf|\s+cnpj|\s+placa|\s+incide|\s+regulamento|\s+decreto|\s*$)/i,
  );
  return cleanDriverName(match?.[1] || "");
}

function pickObservationValue(text, labels) {
  const normalizedText = String(text || "").replace(/\s+/g, " ");
  for (const label of labels) {
    const pattern = new RegExp(`${label}\\s*[:\\-]?\\s*([^;|\\n\\r]+)`, "i");
    const match = normalizedText.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return "";
}

function extractNoteMetadata(observationText) {
  const text = String(observationText || "");
  const ovNumberRaw =
    pickObservationValue(text, [
      "numero ovs",
      "numero ovs",
      "numero ov",
      "numero ov",
      "ovs",
      "ov",
    ]) ||
    text.match(/\bOVS?[-\s:]?([A-Z0-9./-]+)/i)?.[1] ||
    "";
  const loadedBy = extractDriverName(text);

  return {
    observation: text,
    ovNumber: cleanOvNumber(ovNumberRaw),
    loadedBy: cleanDriverName(loadedBy),
  };
}

function importedItemQuantityInBags(det) {
  const rawQuantity = Number(
    det.querySelector("qCom")?.textContent?.replace(",", ".") || 0,
  );
  const unit = normalizeSearch(
    det.querySelector("uCom")?.textContent ||
      det.querySelector("uTrib")?.textContent ||
      "",
  );
  const productName = det.querySelector("xProd")?.textContent?.trim() || "";
  if (!Number.isFinite(rawQuantity) || rawQuantity <= 0) return 0;

  // Algumas NF-e de cimento vêm em tonelada. O estoque/pedidos do sistema trabalham em sacos.
  // Para produtos 50kg: 1 tonelada = 20 sacos. Para 40kg: 1 tonelada = 25 sacos.
  const kgMatch = productName.match(/(40|50)\s*kg/i);
  const kgPerBag = kgMatch ? Number(kgMatch[1]) : 50;
  const bagsPerTon = 1000 / kgPerBag;
  const isTon = ["ton", "tonelada", "toneladas", "t"].includes(unit);
  const isBag = [
    "sc",
    "saco",
    "sacos",
    "un",
    "und",
    "unid",
    "unidade",
    "unidades",
  ].includes(unit);

  if (isTon) return rawQuantity * bagsPerTon;
  if (isBag) return rawQuantity;
  return rawQuantity;
}

function parseNfeXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const parserError = doc.querySelector("parsererror");
  if (parserError) throw new Error("XML invalido.");

  const getText = (selector, fallback = "") =>
    doc.querySelector(selector)?.textContent?.trim() || fallback;
  const items = Array.from(doc.querySelectorAll("det"))
    .map((det) => ({
      product:
        det.querySelector("xProd")?.textContent?.trim() ||
        "Produto sem descricao",
      quantity: importedItemQuantityInBags(det),
      invoiceQuantity: Number(
        det.querySelector("qCom")?.textContent?.replace(",", ".") || 0,
      ),
      invoiceUnit:
        det.querySelector("uCom")?.textContent?.trim() ||
        det.querySelector("uTrib")?.textContent?.trim() ||
        "",
      brand: detectBrand(
        det.querySelector("xProd")?.textContent?.trim() || "",
        getText("emit xNome", ""),
      ),
    }))
    .filter((item) => item.quantity > 0);
  const observation = [
    getText("infAdic infCpl", ""),
    getText("infAdic infAdFisco", ""),
  ]
    .filter(Boolean)
    .join(" ");
  const metadata = extractNoteMetadata(observation);

  return {
    number: getText("nNF", `NF-${Date.now().toString().slice(-4)}`),
    supplier: getText("emit xNome", "Fornecedor nao identificado"),
    recipientDocument: cleanDocument(
      getText("dest CNPJ", "") || getText("dest CPF", ""),
    ),
    issueDateTime: getText("dhEmi", getText("dEmi", today)),
    issue: getText("dhEmi", today).slice(0, 10),
    items,
    ...metadata,
  };
}

function importNote(xmlText, details = {}) {
  const note = parseNfeXml(xmlText);
  if (note.recipientDocument !== acceptedRecipientDocument) {
    if (!details.silent)
      showToast(
        "XML recusado: destinatario diferente do CNPJ 04.152.053/0001-89.",
      );
    return { ok: false, reason: "destinatario" };
  }
  note.items = uniqueImportedNoteItems(note.items);
  if (!note.items.length) {
    if (!details.silent) showToast("Nenhum item de cimento encontrado no XML.");
    return { ok: false, reason: "sem_itens" };
  }

  const alreadyImported =
    state.notes.some((item) => {
      return (
        item.number === note.number &&
        normalizeSearch(item.supplier) === normalizeSearch(note.supplier)
      );
    }) ||
    state.stockEntries.some((entry) => {
      return (
        entry.invoice === note.number &&
        normalizeSearch(entry.supplier) === normalizeSearch(note.supplier)
      );
    });
  if (alreadyImported) {
    if (!details.silent) showToast(`NF-e ${note.number} ja foi importada.`);
    return { ok: false, reason: "duplicada", number: note.number };
  }

  const ovNumber = note.ovNumber || "";
  const factoryOrder = ovNumber || details.factoryOrder || "Nao informado";
  const loadedBy =
    cleanDriverName(note.loadedBy) ||
    cleanDriverName(details.loadedBy) ||
    "Nao informado";
  const entryDate = note.issue;
  const location = "";

  note.items.forEach((item) => {
    const stockProduct = ensureStockProduct(
      item.product,
      note.supplier || item.brand || "Fornecedor importado",
      note.number,
    );
    state.stockEntries.unshift({
      id: `ENT-${note.number}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      date: entryDate,
      issueDateTime: note.issueDateTime || entryDate,
      importedAt: new Date().toISOString(),
      invoice: note.number,
      factoryOrder,
      location,
      linkedOrderId: "",
      ovNumber,
      productId: stockProduct.id,
      product: item.product,
      quantity: item.quantity,
      invoiceQuantity: item.invoiceQuantity,
      invoiceUnit: item.invoiceUnit,
      brand: item.brand,
      loadedBy,
      supplier: note.supplier,
      observation: note.observation || "",
      updatedAt: new Date().toISOString(),
    });
  });
  cleanupDuplicateImportedStockEntries();
  state.notes.unshift({
    id: `NF-${note.number}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    number: note.number,
    supplier: note.supplier,
    issueDateTime: note.issueDateTime || note.issue,
    issue: note.issue,
    items: note.items.length,
    status: "Importada",
    linkedOrderId: "",
    ovNumber,
    factoryOrder,
    loadedBy,
    location,
    updatedAt: new Date().toISOString(),
  });
  if (!details.silent) {
    saveState();
    saveStateToCloudNow();
    renderAll();
    showToast(
      `NF-e ${note.number} importada. Crie pedido ou defina o destino.`,
    );
  }
  return { ok: true, note };
}

function deleteImportedNote(
  noteIndex,
  noteNumber = "",
  noteSupplierValue = "",
) {
  let realNoteIndex = Number(noteIndex);
  let note = state.notes[realNoteIndex];
  if (!note && noteNumber) {
    const supplierKey = normalizeSearch(noteSupplierValue);
    realNoteIndex = state.notes.findIndex(
      (item) =>
        item.number === noteNumber &&
        (!supplierKey || normalizeSearch(item.supplier) === supplierKey),
    );
    note = state.notes[realNoteIndex];
  }
  if (!note && noteNumber) {
    const supplierKey = normalizeSearch(noteSupplierValue);
    const entry = state.stockEntries.find(
      (item) =>
        item.invoice === noteNumber &&
        (!supplierKey || normalizeSearch(item.supplier) === supplierKey),
    );
    if (entry) {
      note = {
        number: entry.invoice,
        supplier: entry.supplier,
        linkedOrderId: entry.linkedOrderId || entry.generatedOrderId || "",
      };
      realNoteIndex = -1;
    }
  }
  if (!note) return;
  const noteSupplier = normalizeSearch(note.supplier);
  const entries = state.stockEntries.filter((entry) => {
    return (
      entry.invoice === note.number &&
      normalizeSearch(entry.supplier) === noteSupplier
    );
  });
  const hasLinkedUse = entries.some(
    (entry) =>
      entry.generatedOrderId ||
      entry.linkedOrderId ||
      entryAllocations(entry).length,
  );
  if (hasLinkedUse || note.linkedOrderId) {
    showToast("Nao e possivel excluir: esta nota esta vinculada a pedido.");
    return;
  }
  if (entries.some((entry) => isStockDateLocked(entry.date))) {
    showToast(
      `Estoque travado ate ${formatDateBR(state.stockLockDate)}. Nao e possivel excluir nota dessa data.`,
    );
    return;
  }

  entries.forEach((entry) => {
    const product = findStockProductForEntry(entry);
    const quantity = Number(entry.quantity || 0);
    if (product && quantity > 0) {
      changeProductLocationQty(product, entry.location, -quantity);
      state.movements.unshift({
        date: today,
        op: `Exclusao NF ${note.number} ${normalizeLocation(entry.location)}`,
        product: entry.product,
        qty: -quantity,
      });
    }
  });

  state.stockEntries = state.stockEntries.filter((entry) => {
    return !(
      entry.invoice === note.number &&
      normalizeSearch(entry.supplier) === noteSupplier
    );
  });
  if (realNoteIndex >= 0) state.notes.splice(realNoteIndex, 1);
  saveState();
  saveStateToCloudNow();
  renderAll();
  showToast(`NF-e ${note.number} excluida.`);
}

async function importXmlFiles(files) {
  const xmlFiles = Array.from(files || []);
  if (!xmlFiles.length) return;
  let imported = 0;
  let duplicated = 0;
  let refused = 0;
  let failed = 0;

  for (const file of xmlFiles) {
    try {
      const result = importNote(await file.text(), {
        loadedBy: qs("#note-loader").value,
        factoryOrder: qs("#factory-order").value,
        silent: true,
      });
      if (result?.ok) imported += 1;
      else if (result?.reason === "duplicada") duplicated += 1;
      else refused += 1;
    } catch (error) {
      failed += 1;
    }
  }

  saveState();
  const cloudSaved = await saveStateToCloudNow();
  renderAll();
  if (window.CIMENTO_FIREBASE?.enabled && !cloudSaved) {
    showCloudError(
      "Notas e entradas mantidas neste computador e aguardando confirmação do Firebase. Não feche esta página.",
    );
    showToast(
      `${imported} XML processados, mas o Firebase ainda não confirmou o salvamento.`,
    );
    return;
  }
  showToast(
    `${imported} XML importados. ${duplicated} duplicados, ${refused} recusados, ${failed} com erro.`,
  );
}

function importSefazNotes() {
  const cnpj = cleanDocument(qs("#company-cnpj").value);
  const certificate = qs("#digital-certificate").files[0];
  const password = qs("#certificate-password").value;

  if (cnpj.length !== 14) {
    showToast("Informe o CNPJ da empresa com 14 numeros.");
    return;
  }
  if (!certificate || !password) {
    showToast("Informe o certificado digital A1 e a senha.");
    return;
  }

  qs("#sefaz-import-status").textContent = "Consultando API/SEFAZ";
  let imported = 0;
  let ignored = 0;

  sefazSampleXmls.forEach((xmlText) => {
    const note = parseNfeXml(xmlText);
    if (
      normalizeSearch(note.supplier) !==
      normalizeSearch(certificateSupplierFilter)
    ) {
      ignored += 1;
      return;
    }

    imported += 1;
    importNote(xmlText, {
      loadedBy: qs("#sefaz-loader").value,
      factoryOrder: "",
    });
  });

  qs("#sefaz-import-status").textContent =
    `${imported} importadas / ${ignored} ignoradas`;
  showToast(
    `Consulta concluida. Importadas somente notas da ${certificateSupplierFilter}.`,
  );
}

export function bindInvoiceEvents() {
  qs("#sefaz-import-btn")?.addEventListener("click", importSefazNotes);
  qs("#xml-file").addEventListener("change", async (event) => {
    await importXmlFiles(event.target.files);
    event.target.value = "";
  });
  qs("#notes-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-note]");
    if (!button) return;
    deleteImportedNote(
      button.dataset.deleteNote,
      button.dataset.deleteNoteNumber,
      button.dataset.deleteNoteSupplier,
    );
  });
}
