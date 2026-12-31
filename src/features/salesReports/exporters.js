import { csvCell } from "../../../shared/spreadsheetSafety.js";
import { exportLayout } from "./exportLayout.js";
import { NUMERIC, bridgeText, isRight, showCell, showNumber } from "./format.js";

export { exportLayout };

export const fileName = (report, filters, extension) => `${report.title.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}_${filters.fromDate}_to_${filters.toDate}.${extension}`;

export const buildCsv = (layout) => {
  const plain = (column, value) => {
    if (value === null || value === "") return "";
    if (typeof value === "number") return column.type === "money" ? value.toFixed(2) : String(value);
    return csvCell(column.type === "date" || column.type === "month" ? showCell(column, value) : value);
  };
  const row = (line) => (line.kind === "group" ? csvCell(line.text) : line.values.map((value, index) => plain(layout.columns[index], value)).join(","));
  return `\uFEFF${[
    csvCell(layout.title), csvCell(layout.firm), ...layout.about.map(csvCell), "", layout.columns.map((column) => csvCell(column.label)).join(","), ...layout.lines.map(row),
    ...(layout.reconciliation.length ? ["", ...layout.reconciliation.map(([label, amount]) => `${csvCell(label)},${amount.toFixed(2)}`)] : []),
  ].join("\r\n")}\r\n`;
};

// The PDF's built-in font has Latin letters only.
export const pdfCanShow = (layout) => ![layout.firm, ...layout.about, ...layout.lines.flatMap((line) => line.values || [line.text])].some((value) => typeof value === "string" && /[^\u0000-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D]/.test(value));

export const buildPdf = (JsPdf, autoTable, layout) => {
  const { columns } = layout; const large = columns.length > 15;
  const pdf = new JsPdf({ orientation: columns.length > 7 ? "landscape" : "portrait", unit: "mm", format: large ? "a3" : "a4", compress: true });
  const width = pdf.internal.pageSize.getWidth(); const height = pdf.internal.pageSize.getHeight();
  pdf.setFont("helvetica", "bold").setFontSize(14).setTextColor(36, 84, 154).text(layout.title, 8, 11);
  pdf.setFontSize(10).setTextColor(20).text(layout.firm, 8, 16);
  pdf.setFont("helvetica", "normal").setFontSize(8);
  const about = pdf.splitTextToSize(layout.about.join("   |   "), width - 16).slice(0, 8); pdf.text(about, 8, 21);
  autoTable(pdf, {
    startY: 21 + about.length * 3.4, margin: { left: 8, right: 8, top: 10, bottom: 11 }, theme: "grid", showHead: "everyPage",
    head: [columns.map((column) => column.label)],
    body: layout.lines.map((line) => (line.kind === "group"
      ? [{ content: line.text, colSpan: columns.length, styles: { fontStyle: "bold", fillColor: [237, 244, 252], halign: "left" } }]
      : line.values.map((value, index) => ({ content: showCell(columns[index], value), ...(line.kind === "row" ? (line.strong?.[index] ? { styles: { fontStyle: "bold" } } : {}) : { styles: { fontStyle: "bold", fillColor: line.kind === "total" ? [217, 231, 248] : [237, 244, 252] } }) })))),
    styles: { fontSize: columns.length > 22 ? 5.5 : columns.length > 11 ? 6.5 : 8, cellPadding: 1, overflow: "linebreak", lineColor: [203, 213, 225], lineWidth: 0.1, textColor: 20 },
    headStyles: { fillColor: [36, 84, 154], textColor: 255 },
    // Figures keep to one line; names take the room that is left and wrap.
    columnStyles: Object.fromEntries(columns.map((column, index) => [index, { halign: isRight(column) ? "right" : "left", ...(column.wide ? { minCellWidth: 30 } : {}) }])),
    didParseCell: ({ section, column, cell }) => { if (section === "head") { if (isRight(columns[column.index])) cell.styles.halign = "right"; } else if (NUMERIC.has(columns[column.index]?.type) && cell.colSpan === 1 && !/[A-Za-z]/.test(cell.text.join(""))) cell.styles.overflow = "visible"; },
  });
  if (layout.reconciliation.length) {
    let y = pdf.lastAutoTable.finalY + 6; if (y > height - 14) { pdf.addPage(); y = 14; }
    pdf.setFontSize(8).setTextColor(20).text(pdf.splitTextToSize(bridgeText(layout.reconciliation).replaceAll("−", "-"), width - 16), 8, y);
  }
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) { pdf.setPage(page); pdf.setFontSize(7).setTextColor(100).text(`${layout.title}  |  ${layout.firm}`, 8, height - 5).text(`Page ${page} of ${pages}`, width - 8, height - 5, { align: "right" }); }
  return pdf;
};

const escape = (value) => String(value ?? "").replace(/[&<>"]/g, (letter) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[letter]);
export const buildPrintHtml = (layout) => {
  const { columns } = layout; const cells = (line) => line.values.map((value, index) => `<td${isRight(columns[index]) ? ` class="r${line.strong?.[index] ? " b" : ""}"` : line.strong?.[index] ? ' class="b"' : ""}>${escape(showCell(columns[index], value))}</td>`).join("");
  const size = columns.length > 22 ? 5.5 : columns.length > 15 ? 6.5 : columns.length > 10 ? 7.5 : 9;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(layout.title)}</title><style>
@page{size:A4 ${columns.length > 7 ? "landscape" : "portrait"};margin:8mm}*{box-sizing:border-box}body{margin:0;font:${size}pt Arial,"Nirmala UI",sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1{margin:0;font-size:14pt;color:#24549a}h2{margin:2px 0;font-size:10pt}p{margin:2px 0 6px;font-size:8pt}table{width:100%;border-collapse:collapse}thead{display:table-header-group}tr{break-inside:avoid}
th,td{border:.4pt solid #b8c4d6;padding:1.5pt 2.5pt;text-align:left;vertical-align:top;overflow-wrap:break-word}th{background:#24549a;color:#fff}.r{text-align:right;font-variant-numeric:tabular-nums}td.r{white-space:nowrap}
.b{font-weight:700}.group td{font-weight:700;background:#edf4fc;break-after:avoid}.subtotal td{font-weight:700;background:#edf4fc}.total td{font-weight:700;background:#d9e7f8}</style></head><body>
<h1>${escape(layout.title)}</h1><h2>${escape(layout.firm)}</h2><p>${layout.about.map(escape).join(" &nbsp;|&nbsp; ")}</p>
<table><thead><tr>${columns.map((column) => `<th${isRight(column) ? ' class="r"' : ""}>${escape(column.label)}</th>`).join("")}</tr></thead><tbody>${layout.lines.map((line) => (line.kind === "group" ? `<tr class="group"><td colspan="${columns.length}">${escape(line.text)}</td></tr>` : `<tr class="${line.kind}">${cells(line)}</tr>`)).join("")}</tbody></table>
${layout.reconciliation.length ? `<p>${escape(bridgeText(layout.reconciliation))}</p>` : ""}</body></html>`;
};

export const printHtml = (html) => new Promise((resolve, reject) => {
  const frame = document.createElement("iframe"); frame.className = "sr-print-frame"; frame.setAttribute("aria-hidden", "true"); frame.title = "Print";
  Object.assign(frame.style, { position: "fixed", width: "0", height: "0", border: "0", right: "0", bottom: "0" });
  frame.onload = () => { try {
    // The document must stay until the print dialog has finished with it.
    frame.contentWindow.onafterprint = () => setTimeout(() => frame.remove(), 500);
    frame.contentWindow.focus(); frame.contentWindow.print(); resolve();
  } catch (error) { frame.remove(); reject(error); } };
  document.querySelectorAll(".sr-print-frame").forEach((old) => old.remove());
  frame.srcdoc = html; document.body.append(frame);
});

export const download = (content, type, name) => {
  const url = URL.createObjectURL(new Blob([].concat(content), { type })); const link = document.createElement("a");
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

/** Made in a worker: the screen stays usable however long the report is. context.bytes is handed over, not copied. */
export const saveExcel = (context) => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./excel.worker.js", import.meta.url), { type: "module" });
  const finish = (act) => { worker.terminate(); act(); };
  worker.onmessage = ({ data }) => finish(() => {
    if (data.error) { reject(new Error(data.error)); return; }
    download(data.pieces, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName(context.report, context.filters, "xlsx")); resolve();
  });
  worker.onerror = (event) => { event.preventDefault(); finish(() => reject(new Error("The browser could not make the Excel file. Reload the page and try again."))); };
  worker.postMessage(context, context.bytes ? [context.bytes] : []);
});

// Laying out pages is slow work, so very long reports go to Excel or CSV.
export const PAGE_LIMIT = 5000;
export const saveAs = async (format, context) => {
  const { report, data, filters } = context;
  if ((format === "pdf" || format === "print") && data.rows.length > PAGE_LIMIT) throw new Error(`This report has ${showNumber(data.rows.length)} rows. PDF and Print take up to ${showNumber(PAGE_LIMIT)}. Narrow the filters, or use Excel or CSV for all rows.`);
  const layout = exportLayout(context);
  if (format === "csv") return download(buildCsv(layout), "text/csv;charset=utf-8", fileName(report, filters, "csv"));
  if (format === "print") return printHtml(buildPrintHtml(layout));
  if (!pdfCanShow(layout)) throw new Error("This report has names in a script the PDF cannot show. Use Print and choose \u201cSave as PDF\u201d instead.");
  const [{ default: JsPdf }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  return buildPdf(JsPdf, autoTable, layout).save(fileName(report, filters, "pdf"));
};
