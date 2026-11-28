import { normalizeSalespersonName } from "../configuracoes/configuracoes.js";
import { freightRateFor } from "../fretes/fretes.js";
import { cityFromOrder, orderItems } from "../pedidos/pedidos.js";
import { qs, qsa, showToast } from "../shared/dom.js";
import {
  escapeAttr,
  escapeHtml,
  formatDateBR,
  formatQty,
  money,
  normalizeSearch,
  plainCustomerText,
  today,
} from "../shared/format.js";
import { state } from "../shared/state.js";

let activeSalesCompositionIndicator = "";

function reportMonths() {
  const base = new Date(`${today.slice(0, 7)}-01T00:00:00`);
  return [2, 1, 0].map((offset) => {
    const date = new Date(base);
    date.setMonth(base.getMonth() - offset);
    const key = date.toISOString().slice(0, 7);
    const label = date
      .toLocaleDateString("pt-BR", { month: "short", year: "2-digit" })
      .replace(".", "");
    return { key, label };
  });
}

function excelCell(value, className = "") {
  let displayValue = value ?? "";
  let finalClassName = className;
  if (className === "excel-money") {
    const numericValue = Number(value || 0);
    return `<td class="text-right" x:num="${numericValue}" style="mso-number-format:'R$ #,##0.00';">${numericValue}</td>`;
  } else if (className === "excel-number") {
    const numericValue = Number(value || 0);
    return `<td class="text-right" x:num="${numericValue}" style="mso-number-format:'0.00';">${numericValue}</td>`;
  } else if (className === "money") {
    displayValue = money.format(Number(value || 0));
    finalClassName = "text-right";
  } else if (className === "number") {
    displayValue = Number(value || 0).toLocaleString("pt-BR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    finalClassName = "text-right";
  } else if (className === "integer") {
    displayValue = Number(value || 0).toLocaleString("pt-BR", {
      maximumFractionDigits: 0,
    });
    finalClassName = "text-right";
  }
  return `<td class="${finalClassName}">${escapeHtml(displayValue)}</td>`;
}

function downloadExcelWorkbook(filename, sheets) {
  const safeSheets = sheets.filter((sheet) => sheet.rows?.length);
  if (!safeSheets.length) {
    showToast("Nenhum dado encontrado para exportar.");
    return;
  }
  const content = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:x="urn:schemas-microsoft-com:office:excel"
      xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <style>
          table { border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px; }
          th, td { border: 1px solid #9aa89f; padding: 6px; mso-number-format:"\\@"; }
          th { background: #e8efe9; font-weight: 700; }
          .text-right { text-align: right; }
          .number { text-align: right; }
          .integer { text-align: right; }
          .money { text-align: right; }
          .date { mso-number-format:"dd/mm/yyyy"; }
          h2 { font-family: Arial, sans-serif; }
        </style>
      </head>
      <body>
        ${safeSheets
          .map(
            (sheet) => `
          <h2>${escapeHtml(sheet.name)}</h2>
          <table>
            <thead>
              <tr>${sheet.headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr>
            </thead>
            <tbody>
              ${sheet.rows.map((row) => `<tr>${row.map((cell) => excelCell(cell.value, cell.className || "")).join("")}</tr>`).join("")}
            </tbody>
          </table>
          <br>
        `,
          )
          .join("")}
      </body>
    </html>`;
  const blob = new Blob([content], {
    type: "application/vnd.ms-excel;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.endsWith(".xls") ? filename : `${filename}.xls`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function salesReportFilteredOrders() {
  const product = normalizeSearch(
    qs("#sales-report-product-filter")?.value || "",
  );
  return state.orders
    .map((order) => {
      const items = orderItems(order);
      const reportItems = product
        ? items.filter(
            (item) => normalizeSearch(item.product || "") === product,
          )
        : items;
      if (product && !reportItems.length) return null;
      const reportQty = product
        ? reportItems.reduce((sum, item) => sum + Number(item.qty || 0), 0)
        : Number(order.qty || 0);
      const reportValue = product
        ? reportItems.reduce(
            (sum, item) =>
              sum +
              Number(
                item.value || Number(item.qty || 0) * Number(item.price || 0),
              ),
            0,
          )
        : Number(order.value || 0);
      return { ...order, reportItems, reportQty, reportValue };
    })
    .filter(Boolean);
}

function salesReportData() {
  const months = reportMonths();
  const filteredOrders = salesReportFilteredOrders();
  const monthTotals = months.map((month) => {
    const orders = filteredOrders.filter(
      (order) => String(order.date || "").slice(0, 7) === month.key,
    );
    const salesOrders = orders.filter((order) => order.pickupOrder !== true);
    const pickupOrders = orders.filter((order) => order.pickupOrder === true);
    const value = salesOrders.reduce(
      (sum, order) => sum + Number(order.reportValue || 0),
      0,
    );
    const pickupValue = pickupOrders.reduce(
      (sum, order) => sum + Number(order.reportValue || 0),
      0,
    );
    const bags = salesOrders.reduce(
      (sum, order) => sum + Number(order.reportQty || 0),
      0,
    );
    const pickupBags = pickupOrders.reduce(
      (sum, order) => sum + Number(order.reportQty || 0),
      0,
    );
    return {
      month,
      orders: salesOrders.length,
      pickupOrders: pickupOrders.length,
      value,
      pickupValue,
      bags,
      pickupBags,
      average: bags ? value / bags : 0,
    };
  });
  return { months, monthTotals };
}

function sellerReportMonths() {
  const startInput = qs("#seller-report-start-filter");
  const endInput = qs("#seller-report-end-filter");
  if (startInput && !startInput.value) {
    const start = new Date(`${today.slice(0, 7)}-01T00:00:00`);
    start.setMonth(start.getMonth() - 2);
    startInput.value = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-01`;
  }
  if (endInput && !endInput.value) endInput.value = today;
  const startText = startInput?.value || `${today.slice(0, 7)}-01`;
  const endText = endInput?.value || today;
  if (startText > endText) return [];
  const cursor = new Date(`${startText.slice(0, 7)}-01T00:00:00`);
  const end = new Date(`${endText.slice(0, 7)}-01T00:00:00`);
  const months = [];
  while (cursor <= end) {
    months.push({
      key: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`,
      label: cursor.toLocaleDateString("pt-BR", {
        month: "long",
        year: "numeric",
      }),
    });
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
}

function registeredProductNames() {
  const products = new Map();
  state.stock.forEach((item) => {
    const product = plainCustomerText(item.product || "");
    const key = normalizeSearch(product);
    if (key && !products.has(key)) products.set(key, product);
  });
  return Array.from(products.values()).sort((a, b) =>
    a.localeCompare(b, "pt-BR"),
  );
}

function sellerReportData() {
  const months = sellerReportMonths();
  const start = qs("#seller-report-start-filter")?.value || "";
  const end = qs("#seller-report-end-filter")?.value || "";
  const productFilter = normalizeSearch(
    qs("#seller-report-product-filter")?.value || "",
  );
  const productOptions = registeredProductNames();
  const productSelect = qs("#seller-report-product-filter");
  if (productSelect) {
    const currentProduct = productSelect.value || "";
    productSelect.innerHTML = [
      `<option value="">Todos os produtos</option>`,
      ...productOptions.map(
        (product) =>
          `<option value="${escapeAttr(product)}">${escapeHtml(product)}</option>`,
      ),
    ].join("");
    productSelect.value =
      productOptions.find(
        (product) =>
          normalizeSearch(product) === normalizeSearch(currentProduct),
      ) || "";
  }
  const reportOrders = state.orders
    .filter((order) => !start || String(order.date || "") >= start)
    .filter((order) => !end || String(order.date || "") <= end)
    .map((order) => {
      if (!productFilter) {
        return {
          ...order,
          reportQty: Number(order.qty || 0),
          reportValue: Number(order.value || 0),
        };
      }
      const matchingItems = orderItems(order).filter(
        (item) => normalizeSearch(item.product || "") === productFilter,
      );
      if (!matchingItems.length) return null;
      return {
        ...order,
        reportQty: matchingItems.reduce(
          (sum, item) => sum + Number(item.qty || 0),
          0,
        ),
        reportValue: matchingItems.reduce(
          (sum, item) =>
            sum +
            Number(
              item.value || Number(item.qty || 0) * Number(item.price || 0),
            ),
          0,
        ),
      };
    })
    .filter(Boolean);
  const sellerGroups = new Map();
  reportOrders.forEach((order) => {
    const key = reportSellerKey(order.salesperson);
    if (!sellerGroups.has(key))
      sellerGroups.set(key, reportSellerLabel(order.salesperson));
  });
  const rows = Array.from(sellerGroups, ([key, label]) => ({ key, label }))
    .map((seller) => {
      const orders = reportOrders.filter(
        (order) => reportSellerKey(order.salesperson) === seller.key,
      );
      const monthStats = months.map((month) => {
        const monthOrders = orders.filter(
          (order) => String(order.date || "").slice(0, 7) === month.key,
        );
        const value = monthOrders.reduce(
          (sum, order) => sum + Number(order.reportValue || 0),
          0,
        );
        const bags = monthOrders.reduce(
          (sum, order) => sum + Number(order.reportQty || 0),
          0,
        );
        return {
          month,
          value,
          bags,
          orders: monthOrders.length,
          average: bags ? value / bags : 0,
        };
      });
      const bags = orders.reduce(
        (sum, order) => sum + Number(order.reportQty || 0),
        0,
      );
      const total = orders.reduce(
        (sum, order) => sum + Number(order.reportValue || 0),
        0,
      );
      return {
        seller: seller.label,
        monthStats,
        bags,
        orders: orders.length,
        total,
        average: bags ? total / bags : 0,
      };
    })
    .sort((a, b) => b.total - a.total);
  return { months, rows };
}

function freightValueForWeightedRow(row) {
  const rate = freightRateFor(row.freightType || "entrega", row.city);
  return rate ? Number(rate.value || 0) : 0;
}

function weightedAverageSummaryRows(rows = weightedAverageOrders()) {
  const grouped = new Map();
  rows.forEach((row) => {
    const key = `${normalizeSearch(row.city)}|${normalizeSearch(row.product)}`;
    const item = grouped.get(key) || {
      city: row.city,
      product: row.product,
      qty: 0,
      total: 0,
      freight: 0,
    };
    item.qty += row.qty;
    item.total += row.total;
    item.freight = item.freight || row.freight || 0;
    grouped.set(key, item);
  });
  return Array.from(grouped.values())
    .map((row) => ({ ...row, average: row.qty ? row.total / row.qty : 0 }))
    .sort(
      (a, b) =>
        a.city.localeCompare(b.city, "pt-BR") ||
        a.product.localeCompare(b.product, "pt-BR"),
    );
}

function exportSalesReportExcel() {
  const { sellerFilter, months, monthTotals } = salesReportData();
  const totalValue = monthTotals.reduce((sum, item) => sum + item.value, 0);
  const totalPickupValue = monthTotals.reduce(
    (sum, item) => sum + item.pickupValue,
    0,
  );
  const totalBags = monthTotals.reduce((sum, item) => sum + item.bags, 0);
  const totalPickupBags = monthTotals.reduce(
    (sum, item) => sum + item.pickupBags,
    0,
  );
  const totalOrders = monthTotals.reduce((sum, item) => sum + item.orders, 0);
  const totalPickupOrders = monthTotals.reduce(
    (sum, item) => sum + item.pickupOrders,
    0,
  );
  downloadExcelWorkbook(`relatorio-vendas-${today}.xls`, [
    {
      name: sellerFilter
        ? `Relatorio de vendas - ${sellerFilter}`
        : "Relatorio de vendas",
      headers: ["Indicador", ...months.map((month) => month.label), "Total"],
      rows: [
        [
          { value: "Saldo de vendas" },
          ...monthTotals.map((item) => ({
            value: item.value,
            className: "money",
          })),
          { value: totalValue, className: "money" },
        ],
        [
          { value: "Quantidade de sacos das vendas" },
          ...monthTotals.map((item) => ({
            value: item.bags,
            className: "number",
          })),
          { value: totalBags, className: "number" },
        ],
        [
          { value: "Preco medio por saco" },
          ...monthTotals.map((item) => ({
            value: item.average,
            className: "money",
          })),
          { value: totalBags ? totalValue / totalBags : 0, className: "money" },
        ],
        [
          { value: "Quantidade de pedidos de venda" },
          ...monthTotals.map((item) => ({
            value: item.orders,
            className: "integer",
          })),
          { value: totalOrders, className: "integer" },
        ],
        [
          { value: "Valor da Retira" },
          ...monthTotals.map((item) => ({
            value: item.pickupValue,
            className: "money",
          })),
          { value: totalPickupValue, className: "money" },
        ],
        [
          { value: "Quantidade de sacos da Retira" },
          ...monthTotals.map((item) => ({
            value: item.pickupBags,
            className: "number",
          })),
          { value: totalPickupBags, className: "number" },
        ],
        [
          { value: "Quantidade de pedidos Retira" },
          ...monthTotals.map((item) => ({
            value: item.pickupOrders,
            className: "integer",
          })),
          { value: totalPickupOrders, className: "integer" },
        ],
      ],
    },
  ]);
}

const salesCompositionIndicators = {
  salesValue: { label: "Saldo de vendas", pickup: false },
  salesBags: { label: "Quantidade de sacos das vendas", pickup: false },
  salesAverage: { label: "Preço médio por saco das vendas", pickup: false },
  pickupValue: { label: "Valor da Retira", pickup: true },
  pickupBags: { label: "Quantidade de sacos da Retira", pickup: true },
  salesOrders: { label: "Quantidade de pedidos de venda", pickup: false },
  pickupOrders: { label: "Quantidade de pedidos Retira", pickup: true },
};

function salesCompositionRows(indicator = activeSalesCompositionIndicator) {
  const config = salesCompositionIndicators[indicator];
  if (!config) return [];
  const monthKeys = new Set(reportMonths().map((month) => month.key));
  return salesReportFilteredOrders()
    .filter((order) => monthKeys.has(String(order.date || "").slice(0, 7)))
    .filter((order) => (order.pickupOrder === true) === config.pickup)
    .flatMap((order) =>
      (order.reportItems || orderItems(order)).map((item) => {
        const qty = Number(item.qty || 0);
        const value = Number(item.value || qty * Number(item.price || 0) || 0);
        return {
          date: order.date || "",
          orderId: order.id || "",
          customer: order.customer || "-",
          product: item.product || order.product || "-",
          seller: order.salesperson || "",
          qty,
          value,
        };
      }),
    )
    .sort(
      (a, b) =>
        String(a.date).localeCompare(String(b.date)) ||
        String(a.orderId).localeCompare(String(b.orderId)),
    );
}

function filteredSalesCompositionRows(
  indicator = activeSalesCompositionIndicator,
) {
  const start = qs("#sales-composition-start-filter")?.value || "";
  const end = qs("#sales-composition-end-filter")?.value || "";
  const order = normalizeSearch(
    qs("#sales-composition-order-filter")?.value || "",
  );
  const customer = normalizeSearch(
    qs("#sales-composition-customer-filter")?.value || "",
  );
  const product = normalizeSearch(
    qs("#sales-composition-product-filter")?.value || "",
  );
  const seller = normalizeSearch(
    qs("#sales-composition-seller-filter")?.value || "",
  );
  return salesCompositionRows(indicator).filter((row) => {
    if (start && row.date < start) return false;
    if (end && row.date > end) return false;
    if (order && !normalizeSearch(row.orderId).includes(order)) return false;
    if (customer && !normalizeSearch(row.customer).includes(customer))
      return false;
    if (product && normalizeSearch(row.product) !== product) return false;
    if (seller && normalizeSearch(row.seller) !== seller) return false;
    return true;
  });
}

function renderSalesComposition(indicator = activeSalesCompositionIndicator) {
  const panel = qs("#sales-composition-panel");
  const config = salesCompositionIndicators[indicator];
  if (!panel || !config) {
    if (panel) panel.hidden = true;
    return;
  }
  activeSalesCompositionIndicator = indicator;
  const productSelect = qs("#sales-composition-product-filter");
  if (productSelect) {
    const currentProduct = productSelect.value || "";
    const products = registeredProductNames();
    productSelect.innerHTML = [
      `<option value="">Todos os produtos</option>`,
      ...products.map(
        (product) =>
          `<option value="${escapeAttr(product)}">${escapeHtml(product)}</option>`,
      ),
    ].join("");
    productSelect.value =
      products.find(
        (product) =>
          normalizeSearch(product) === normalizeSearch(currentProduct),
      ) || "";
  }
  const sellerSelect = qs("#sales-composition-seller-filter");
  if (sellerSelect) {
    const currentSeller = sellerSelect.value || "";
    const sellers = Array.from(
      new Map(
        (state.salespeople || [])
          .filter(Boolean)
          .map((seller) => [normalizeSearch(seller), seller]),
      ).values(),
    ).sort((a, b) => a.localeCompare(b, "pt-BR"));
    sellerSelect.innerHTML = [
      `<option value="">Todos os vendedores</option>`,
      ...sellers.map(
        (seller) =>
          `<option value="${escapeAttr(seller)}">${escapeHtml(seller)}</option>`,
      ),
    ].join("");
    sellerSelect.value =
      sellers.find(
        (seller) => normalizeSearch(seller) === normalizeSearch(currentSeller),
      ) || "";
  }
  const rows = filteredSalesCompositionRows(indicator);
  const totalQty = rows.reduce((sum, row) => sum + row.qty, 0);
  const totalValue = rows.reduce((sum, row) => sum + row.value, 0);
  panel.hidden = false;
  qs("#sales-composition-title").textContent = `Composição: ${config.label}`;
  qs("#sales-composition-subtitle").textContent =
    `Período e filtros selecionados no relatório de vendas.`;
  qs("#sales-composition-count").textContent = `${rows.length} registros`;
  qs("#sales-composition-qty-total").textContent = formatQty(totalQty);
  qs("#sales-composition-value-total").textContent = money.format(totalValue);
  qs("#sales-composition-table").innerHTML = rows.length
    ? rows
        .map(
          (row) => `
    <tr>
      <td>${formatDateBR(row.date)}</td>
      <td><strong>${escapeHtml(row.orderId)}</strong></td>
      <td>${escapeHtml(row.customer)}</td>
      <td>${escapeHtml(row.product)}</td>
      <td class="right">${formatQty(row.qty)}</td>
      <td class="right">${money.format(row.value)}</td>
    </tr>
  `,
        )
        .join("")
    : `<tr><td colspan="6" class="center muted">Nenhum lançamento encontrado.</td></tr>`;
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function exportSalesCompositionExcel() {
  const config = salesCompositionIndicators[activeSalesCompositionIndicator];
  if (!config) return;
  const rows = filteredSalesCompositionRows(activeSalesCompositionIndicator);
  downloadExcelWorkbook(
    `composicao-${normalizeSearch(config.label).replace(/\s+/g, "-")}-${today}.xls`,
    [
      {
        name: config.label,
        headers: [
          "Data",
          "Pedido",
          "Cliente",
          "Produto",
          "Quantidade",
          "Valor",
        ],
        rows: rows.map((row) => [
          { value: formatDateBR(row.date), className: "date" },
          { value: row.orderId },
          { value: row.customer },
          { value: row.product },
          { value: row.qty, className: "excel-number" },
          { value: row.value, className: "excel-money" },
        ]),
      },
    ],
  );
}

function exportSellerReportExcel() {
  const { months, rows } = sellerReportData();
  const monthSheets = months.map((month, monthIndex) => ({
    name: month.label.slice(0, 31),
    headers: [
      "Vendedor",
      "Valor vendido",
      "Sacos",
      "Pedidos",
      "Preço médio por saco",
    ],
    rows: rows.map((row) => {
      const stats = row.monthStats[monthIndex];
      return [
        { value: row.seller },
        { value: stats.value, className: "money" },
        { value: stats.bags, className: "integer" },
        { value: stats.orders, className: "integer" },
        { value: stats.average, className: "money" },
      ];
    }),
  }));
  const totalSheet = {
    name: "Total do período",
    headers: [
      "Vendedor",
      "Valor vendido",
      "Sacos",
      "Pedidos",
      "Preço médio por saco",
    ],
    rows: rows.map((row) => [
      { value: row.seller },
      { value: row.total, className: "money" },
      { value: row.bags, className: "integer" },
      { value: row.orders, className: "integer" },
      { value: row.average, className: "money" },
    ]),
  };
  downloadExcelWorkbook(`vendas-por-vendedor-${today}.xls`, [
    ...monthSheets,
    totalSheet,
  ]);
}

function exportWeightedReportExcel() {
  const detailRows = weightedAverageOrders().sort(
    (a, b) =>
      String(a.date || "").localeCompare(String(b.date || "")) ||
      a.city.localeCompare(b.city, "pt-BR"),
  );
  const summaryRows = weightedAverageSummaryRows(detailRows);
  downloadExcelWorkbook(`media-ponderada-${today}.xls`, [
    {
      name: "Media ponderada",
      headers: [
        "Cidade",
        "Produto",
        "Quantidade",
        "Valor total",
        "Frete unitario",
        "Preco medio",
      ],
      rows: summaryRows.map((row) => [
        { value: row.city },
        { value: row.product },
        { value: row.qty, className: "integer" },
        { value: row.total, className: "money" },
        { value: row.freight, className: "money" },
        { value: row.average, className: "money" },
      ]),
    },
    {
      name: "Conferencia das vendas",
      headers: [
        "Data",
        "Cidade",
        "Produto",
        "Quantidade",
        "Preco unitario",
        "Valor total",
        "Frete unitario",
      ],
      rows: detailRows.map((row) => [
        { value: formatDateBR(row.date), className: "date" },
        { value: row.city },
        { value: row.product },
        { value: row.qty, className: "integer" },
        { value: row.unitPrice, className: "money" },
        { value: row.total, className: "money" },
        { value: row.freight, className: "money" },
      ]),
    },
  ]);
}

function reportSellerKey(salesperson) {
  return normalizeSearch(salesperson || "NAO INFORMADO") || "nao informado";
}

function reportSellerLabel(salesperson) {
  return (
    normalizeSalespersonName(salesperson) ||
    plainCustomerText(salesperson || "NAO INFORMADO") ||
    "NAO INFORMADO"
  );
}

export function renderSalesReport() {
  const productSelect = qs("#sales-report-product-filter");
  if (productSelect) {
    const currentProduct = productSelect.value || "";
    const products = registeredProductNames();
    productSelect.innerHTML = [
      `<option value="">Todos os produtos</option>`,
      ...products.map(
        (product) =>
          `<option value="${escapeAttr(product)}">${escapeHtml(product)}</option>`,
      ),
    ].join("");
    productSelect.value =
      products.find(
        (product) =>
          normalizeSearch(product) === normalizeSearch(currentProduct),
      ) || "";
  }

  const { months, monthTotals } = salesReportData();
  qs("#sales-report-head").innerHTML = `
    <th>Indicador</th>
    ${months.map((month) => `<th class="right">${escapeHtml(month.label)}</th>`).join("")}
    <th class="right">Total</th>`;
  const totalSales = monthTotals.reduce((sum, item) => sum + item.value, 0);
  const totalPickupSales = monthTotals.reduce(
    (sum, item) => sum + item.pickupValue,
    0,
  );
  const totalCementBags = monthTotals.reduce((sum, item) => sum + item.bags, 0);
  const totalPickupBags = monthTotals.reduce(
    (sum, item) => sum + item.pickupBags,
    0,
  );
  const totalOrders = monthTotals.reduce((sum, item) => sum + item.orders, 0);
  const totalPickupOrders = monthTotals.reduce(
    (sum, item) => sum + item.pickupOrders,
    0,
  );

  const indicatorLabel = (label, indicator) => `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
      <strong>${label}</strong>
      <button class="print-btn" type="button" data-sales-composition="${indicator}">Visualizar</button>
    </div>`;

  qs("#sales-report-table").innerHTML = `
    <tr><td colspan="${months.length + 2}" style="background:#edf4ee;"><strong>INDICADORES DE VENDAS</strong></td></tr>
    <tr>
      <td>${indicatorLabel("Saldo de vendas", "salesValue")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${money.format(item.value)}</strong></td>`).join("")}
      <td class="right"><strong>${money.format(totalSales)}</strong></td>
    </tr>
    <tr>
      <td>${indicatorLabel("Quantidade de sacos das vendas", "salesBags")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${formatQty(item.bags)}</strong></td>`).join("")}
      <td class="right"><strong>${formatQty(totalCementBags)}</strong></td>
    </tr>
    <tr>
      <td>${indicatorLabel("Preço médio por saco das vendas", "salesAverage")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${money.format(item.average)}</strong></td>`).join("")}
      <td class="right"><strong>${money.format(totalCementBags ? totalSales / totalCementBags : 0)}</strong></td>
    </tr>
    <tr>
      <td>${indicatorLabel("Quantidade de pedidos de venda", "salesOrders")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${item.orders.toLocaleString("pt-BR")}</strong></td>`).join("")}
      <td class="right"><strong>${totalOrders.toLocaleString("pt-BR")}</strong></td>
    </tr>
    <tr><td colspan="${months.length + 2}" style="background:#f7f1e8;"><strong>INDICADORES DE RETIRA</strong></td></tr>
    <tr>
      <td>${indicatorLabel("Valor da Retira", "pickupValue")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${money.format(item.pickupValue)}</strong></td>`).join("")}
      <td class="right"><strong>${money.format(totalPickupSales)}</strong></td>
    </tr>
    <tr>
      <td>${indicatorLabel("Quantidade de sacos da Retira", "pickupBags")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${formatQty(item.pickupBags)}</strong></td>`).join("")}
      <td class="right"><strong>${formatQty(totalPickupBags)}</strong></td>
    </tr>
    <tr>
      <td>${indicatorLabel("Quantidade de pedidos Retira", "pickupOrders")}</td>
      ${monthTotals.map((item) => `<td class="right"><strong>${item.pickupOrders.toLocaleString("pt-BR")}</strong></td>`).join("")}
      <td class="right"><strong>${totalPickupOrders.toLocaleString("pt-BR")}</strong></td>
    </tr>
  `;

  if (activeSalesCompositionIndicator)
    renderSalesComposition(activeSalesCompositionIndicator);

  renderSellerReport();
}

function sellerReportTable(title, rows, statsSelector, total = false) {
  const tableRows = rows
    .map((row) => {
      const stats = statsSelector(row);
      return `
      <tr>
        <td><strong>${escapeHtml(row.seller)}</strong></td>
        <td class="right"><strong>${money.format(stats.value)}</strong></td>
        <td class="right">${formatQty(stats.bags)}</td>
        <td class="right">${stats.orders.toLocaleString("pt-BR")}</td>
        <td class="right"><strong>${money.format(stats.average)}</strong></td>
      </tr>`;
    })
    .join("");
  return `
    <section style="border:1px solid #d9e2da; border-radius:12px; overflow:hidden; margin:0 0 18px; background:#fff;">
      <h3 style="margin:0; padding:14px 16px; background:${total ? "#dfece2" : "#edf4ee"};">${escapeHtml(title)}</h3>
      <div class="table-scroll">
        <table class="report-table">
          <thead><tr><th>Vendedor</th><th class="right">Valor vendido</th><th class="right">Sacos</th><th class="right">Pedidos</th><th class="right">Preço médio por saco</th></tr></thead>
          <tbody>${tableRows || `<tr><td colspan="5" class="center muted">Nenhuma venda encontrada no período.</td></tr>`}</tbody>
        </table>
      </div>
    </section>`;
}

function renderSellerReport() {
  const container = qs("#seller-monthly-report");
  if (!container) return;
  const { months, rows } = sellerReportData();
  qs("#seller-sales-count").textContent = `${rows.length} vendedores`;
  const monthBlocks = months
    .map((month, index) =>
      sellerReportTable(month.label, rows, (row) => row.monthStats[index]),
    )
    .join("");
  const totalBlock = sellerReportTable(
    "Total do período",
    rows,
    (row) => ({
      value: row.total,
      bags: row.bags,
      orders: row.orders,
      average: row.average,
    }),
    true,
  );
  container.innerHTML = months.length
    ? `${monthBlocks}${totalBlock}`
    : `<p class="muted">A data inicial deve ser anterior à data final.</p>`;
}

function setSellerReportPeriod(period) {
  const startInput = qs("#seller-report-start-filter");
  const endInput = qs("#seller-report-end-filter");
  if (!startInput || !endInput) return;
  const start = new Date(`${today.slice(0, 7)}-01T00:00:00`);
  if (period === "year") start.setMonth(0);
  else start.setMonth(start.getMonth() - Math.max(0, Number(period || 3) - 1));
  startInput.value = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-01`;
  endInput.value = today;
  renderSellerReport();
}

function showReportTab(tabName) {
  qsa("[data-report-tab-button]").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.reportTabButton === tabName,
    );
  });
  qsa("[data-report-tab-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.reportTabPanel !== tabName;
  });
}

function weightedAverageOrders() {
  const cityFilter = normalizeSearch(qs("#weighted-city-filter")?.value || "");
  const productFilters = String(qs("#weighted-product-filter")?.value || "")
    .split(/[;,]/)
    .map((item) => normalizeSearch(item))
    .filter(Boolean);
  const startFilter = qs("#weighted-start-filter")?.value || "";
  const endFilter = qs("#weighted-end-filter")?.value || "";
  return state.orders
    .filter((order) => order.pickupOrder !== true)
    .flatMap((order) => {
      const orderCity = cityFromOrder(order);
      return orderItems(order).map((item) => {
        const qty = Number(item.qty || 0);
        const unitPrice = Number(item.price || 0);
        const total = Number(item.value || qty * unitPrice || 0);
        return {
          date: order.date || "",
          city: orderCity,
          product: item.product || order.product || "-",
          qty,
          unitPrice: unitPrice || (qty ? total / qty : 0),
          total,
          freightType: order.freightType || "entrega",
          freight: 0,
        };
      });
    })
    .map((row) => ({ ...row, freight: freightValueForWeightedRow(row) }))
    .filter((row) => row.qty > 0)
    .filter((row) => !startFilter || row.date >= startFilter)
    .filter((row) => !endFilter || row.date <= endFilter)
    .filter(
      (row) => !cityFilter || normalizeSearch(row.city).includes(cityFilter),
    )
    .filter(
      (row) =>
        !productFilters.length ||
        productFilters.some(
          (productFilter) => normalizeSearch(row.product) === productFilter,
        ),
    );
}

function renderWeightedFilterOptions() {
  const cityDatalist = qs("#weighted-city-options");
  if (!cityDatalist) return;
  const cities = Array.from(
    new Set(
      state.orders
        .filter((order) => order.pickupOrder !== true)
        .map(cityFromOrder)
        .filter((city) => city && city !== "-"),
    ),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));
  if (cityDatalist)
    cityDatalist.innerHTML = cities
      .map((city) => `<option value="${escapeAttr(city)}"></option>`)
      .join("");
}

function weightedFilterProducts() {
  return registeredProductNames();
}

function renderWeightedProductOptions(showAll = false) {
  const input = qs("#weighted-product-filter");
  const options = qs("#weighted-product-options");
  if (!input || !options) return;
  const parts = String(input.value || "").split(/[;,]/);
  const search = showAll ? "" : normalizeSearch(parts[parts.length - 1] || "");
  const selected = new Set(
    parts.slice(0, -1).map(normalizeSearch).filter(Boolean),
  );
  const products = weightedFilterProducts()
    .filter((product) => !selected.has(normalizeSearch(product)))
    .filter((product) => !search || normalizeSearch(product).includes(search));
  options.innerHTML = products.length
    ? products
        .map(
          (product) => `
    <button type="button" data-weighted-product-option="${escapeAttr(product)}" style="display: block; width: 100%; padding: 10px 12px; border: 0; border-bottom: 1px solid #edf1ed; border-radius: 6px; background: #fff; color: #17251d; text-align: left; font: inherit; font-weight: 700; cursor: pointer;">${escapeHtml(product)}</button>
  `,
        )
        .join("")
    : `<span style="display:block; padding:12px; color:#68766d;">Nenhum produto encontrado.</span>`;
  options.hidden = false;
}

function selectWeightedProductOption(product) {
  const input = qs("#weighted-product-filter");
  const options = qs("#weighted-product-options");
  if (!input) return;
  const parts = String(input.value || "")
    .split(/[;,]/)
    .map((item) => item.trim());
  parts[parts.length - 1] = product;
  const unique = [];
  const seen = new Set();
  parts.filter(Boolean).forEach((item) => {
    const key = normalizeSearch(item);
    if (!key || seen.has(key)) return;
    seen.add(key);
    unique.push(item);
  });
  input.value = unique.join(", ");
  if (options) options.hidden = true;
  renderWeightedAverageReport();
}

export function renderWeightedAverageReport() {
  const summaryTable = qs("#weighted-average-table");
  const detailTable = qs("#weighted-average-detail-table");
  if (!summaryTable || !detailTable) return;

  renderWeightedFilterOptions();
  const rows = weightedAverageOrders();
  const summary = weightedAverageSummaryRows(rows);

  const counter = qs("#weighted-average-count");
  if (counter) counter.textContent = `${summary.length} medias`;
  const detailCounter = qs("#weighted-detail-count");
  if (detailCounter) detailCounter.textContent = `${rows.length} vendas`;

  summaryTable.innerHTML = summary.length
    ? summary
        .map((row) => {
          const average = row.qty ? row.total / row.qty : 0;
          return `
      <tr>
        <td><strong>${escapeHtml(row.city)}</strong></td>
        <td>${escapeHtml(row.product)}</td>
        <td class="right">${formatQty(row.qty)}</td>
        <td class="right"><strong>${money.format(row.total)}</strong></td>
        <td class="right">${money.format(row.freight)}</td>
        <td class="right"><strong>${money.format(average)}</strong></td>
      </tr>
    `;
        })
        .join("")
    : `
    <tr>
      <td colspan="6">Nenhuma venda encontrada para os filtros selecionados.</td>
    </tr>
  `;

  detailTable.innerHTML = rows.length
    ? rows
        .sort(
          (a, b) =>
            String(a.date || "").localeCompare(String(b.date || "")) ||
            a.city.localeCompare(b.city, "pt-BR"),
        )
        .map(
          (row) => `
      <tr>
        <td>${formatDateBR(row.date)}</td>
        <td>${escapeHtml(row.city)}</td>
        <td>${escapeHtml(row.product)}</td>
        <td class="right">${formatQty(row.qty)}</td>
        <td class="right">${money.format(row.unitPrice)}</td>
        <td class="right"><strong>${money.format(row.total)}</strong></td>
        <td class="right">${money.format(row.freight)}</td>
      </tr>
    `,
        )
        .join("")
    : `
    <tr>
      <td colspan="7">Nenhuma venda encontrada para conferir.</td>
    </tr>
  `;
}

export function bindReportEvents() {
  qs("#sales-report-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-sales-composition]");
    if (button) renderSalesComposition(button.dataset.salesComposition);
  });
  [
    "#sales-composition-start-filter",
    "#sales-composition-end-filter",
    "#sales-composition-order-filter",
    "#sales-composition-customer-filter",
    "#sales-composition-product-filter",
    "#sales-composition-seller-filter",
  ].forEach((selector) => {
    qs(selector).addEventListener("input", () => {
      if (activeSalesCompositionIndicator)
        renderSalesComposition(activeSalesCompositionIndicator);
    });
    qs(selector).addEventListener("change", () => {
      if (activeSalesCompositionIndicator)
        renderSalesComposition(activeSalesCompositionIndicator);
    });
  });
  qs("#clear-sales-composition-filter").addEventListener("click", () => {
    [
      "#sales-composition-start-filter",
      "#sales-composition-end-filter",
      "#sales-composition-order-filter",
      "#sales-composition-customer-filter",
      "#sales-composition-product-filter",
      "#sales-composition-seller-filter",
    ].forEach((selector) => {
      qs(selector).value = "";
    });
    if (activeSalesCompositionIndicator)
      renderSalesComposition(activeSalesCompositionIndicator);
  });
  qs("#export-sales-composition").addEventListener(
    "click",
    exportSalesCompositionExcel,
  );
  qs("#close-sales-composition").addEventListener("click", () => {
    activeSalesCompositionIndicator = "";
    qs("#sales-composition-panel").hidden = true;
  });
  qs("#export-sales-report").addEventListener("click", exportSalesReportExcel);
  qs("#sales-report-product-filter").addEventListener(
    "change",
    renderSalesReport,
  );
  qs("#export-seller-report").addEventListener(
    "click",
    exportSellerReportExcel,
  );
  [
    "#seller-report-start-filter",
    "#seller-report-end-filter",
    "#seller-report-product-filter",
  ].forEach((selector) => {
    qs(selector).addEventListener("input", renderSellerReport);
    qs(selector).addEventListener("change", renderSellerReport);
  });
  qsa("[data-seller-report-period]").forEach((button) => {
    button.addEventListener("click", () =>
      setSellerReportPeriod(button.dataset.sellerReportPeriod),
    );
  });
  qs("#export-weighted-report").addEventListener(
    "click",
    exportWeightedReportExcel,
  );
  qsa("[data-report-tab-button]").forEach((button) => {
    button.addEventListener("click", () =>
      showReportTab(button.dataset.reportTabButton),
    );
  });
  [
    "#weighted-city-filter",
    "#weighted-product-filter",
    "#weighted-start-filter",
    "#weighted-end-filter",
  ].forEach((selector) => {
    qs(selector).addEventListener("input", renderWeightedAverageReport);
    qs(selector).addEventListener("change", renderWeightedAverageReport);
  });
  qs("#weighted-product-filter").addEventListener("focus", () =>
    renderWeightedProductOptions(false),
  );
  qs("#weighted-product-filter").addEventListener("input", () =>
    renderWeightedProductOptions(false),
  );
  qs("#toggle-weighted-product-options").addEventListener("click", () => {
    const options = qs("#weighted-product-options");
    if (!options.hidden) {
      options.hidden = true;
      return;
    }
    renderWeightedProductOptions(true);
  });
  qs("#weighted-product-options").addEventListener("click", (event) => {
    const button = event.target.closest("[data-weighted-product-option]");
    if (button)
      selectWeightedProductOption(button.dataset.weightedProductOption);
  });
  document.addEventListener("click", (event) => {
    if (
      event.target.closest(
        "#weighted-product-filter, #toggle-weighted-product-options, #weighted-product-options",
      )
    )
      return;
    const options = qs("#weighted-product-options");
    if (options) options.hidden = true;
  });
  qs("#clear-weighted-filter").addEventListener("click", () => {
    qs("#weighted-city-filter").value = "";
    qs("#weighted-product-filter").value = "";
    qs("#weighted-start-filter").value = "";
    qs("#weighted-end-filter").value = "";
    renderWeightedAverageReport();
  });
}
