import { showToast } from "../shared/dom.js";
import { escapeHtml, money } from "../shared/format.js";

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

export function buildExcelWorkbookHtml(sheets) {
  const safeSheets = sheets.filter((sheet) => sheet.rows?.length);
  if (!safeSheets.length) return "";
  return `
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
}

export function downloadExcelWorkbook(filename, sheets) {
  const content = buildExcelWorkbookHtml(sheets);
  if (!content) {
    showToast("Nenhum dado encontrado para exportar.");
    return;
  }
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

export function downloadCsvFile(filename, csvContent) {
  if (!csvContent) {
    showToast("Nenhum dado encontrado para exportar.");
    return;
  }
  const blob = new Blob([csvContent], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
