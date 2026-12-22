const numeric = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const currency = (value) => Math.round((numeric(value) + Number.EPSILON) * 100) / 100;

const text = (value) => String(value ?? "").trim();

export function buildPurchaseOrderOutput(record, firmName) {
  const lines = (Array.isArray(record.lines) ? record.lines : []).map((line, index) => {
    const orderedQuantity = numeric(line.orderedQuantity);
    const factor = numeric(line.unitFactor) || 1;
    const convertedQuantity = numeric(line.convertedPaidQuantity ?? line.convertedQuantity) / factor;
    const convertedFreeQuantity = numeric(line.convertedFreeQuantity) / factor;
    const purchaseRate = numeric(line.purchaseRate);
    const discountPercent = numeric(line.discountPercent);
    const gstRate = numeric(line.gstRate);
    const grossAmount = currency(orderedQuantity * purchaseRate);
    const discountAmount = currency(grossAmount * discountPercent / 100);
    const taxableAmount = currency(grossAmount - discountAmount);
    const taxAmount = currency(taxableAmount * gstRate / 100);

    return {
      "Sl. No.": index + 1,
      "Product Code": text(line.productCode),
      Product: text(line.productName),
      Unit: text(line.unit),
      Pack: text(line.pack),
      "Stock Units / Order Unit": factor,
      "Batch Reference": text(line.batchNo),
      MRP: currency(line.mrp),
      "Ordered Qty": orderedQuantity,
      "Free Qty": numeric(line.freeQuantity),
      "Purchased Qty": convertedQuantity,
      "Purchased Free Qty": convertedFreeQuantity,
      "Pending Qty": Math.max(0, orderedQuantity - convertedQuantity),
      "Pending Free Qty": Math.max(0, numeric(line.freeQuantity) - convertedFreeQuantity),
      "Purchase Rate": currency(purchaseRate),
      "Discount %": discountPercent,
      "Discount Amount": discountAmount,
      "GST %": gstRate,
      "Taxable Amount": taxableAmount,
      "Estimated GST": taxAmount,
      "Estimated Amount": currency(taxableAmount + taxAmount),
    };
  });
  const total = (key) => lines.reduce((sum, line) => sum + numeric(line[key]), 0);
  const poNumber = `${text(record.poSeries) || "PO"}/${text(record.poNumber)}`;
  const details = [
    ["Document Type", "PURCHASE ORDER"],
    ["PO Number", poNumber],
    ["Date", text(record.poDate)],
    ["Firm", text(firmName)],
    ["Supplier", text(record.supplierName)],
    ["Company", text(record.companyName)],
    ["Godown", text(record.godownName)],
    ["Expected Delivery", text(record.expectedDeliveryDate)],
    ["Approval Status", text(record.approvalStatus)],
    ["Fulfillment Status", text(record.fulfillmentStatus)],
    ["Narration", text(record.narration)],
    ["Ordered Quantity", total("Ordered Qty")],
    ["Ordered Free Quantity", total("Free Qty")],
    ["Purchased Quantity", total("Purchased Qty")],
    ["Purchased Free Quantity", total("Purchased Free Qty")],
    ["Pending Quantity", total("Pending Qty")],
    ["Pending Free Quantity", total("Pending Free Qty")],
    ["Gross Amount", currency(total("Taxable Amount") + total("Discount Amount"))],
    ["Discount Amount", currency(total("Discount Amount"))],
    ["Taxable Amount", currency(total("Taxable Amount"))],
    ["Estimated GST", currency(total("Estimated GST"))],
    ["Estimated Order Total", currency(total("Estimated Amount"))],
  ];
  const filename = `Purchase_Order_${poNumber}`.replace(/[<>:"/\\|?*]+/g, "_");

  return { title: "PURCHASE ORDER", poNumber, details, lines, filename };
}

export async function createPurchaseOrderExcel(output) {
  const module = await import("xlsx-js-style");
  const XLSX = module.default ?? module;
  const workbook = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet([["PURCHASE ORDER"], ["Field", "Value"], ...output.details]);
  const lines = XLSX.utils.json_to_sheet(output.lines);
  const headerStyle = {
    font: { bold: true, color: { rgb: "27445D" } },
    fill: { patternType: "solid", fgColor: { rgb: "DCEBF5" } },
    alignment: { horizontal: "center", vertical: "center", wrapText: true },
  };
  for (const sheet of [summary, lines]) {
    const range = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : null;
    if (!range) continue;
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c: column })];
      if (cell) cell.s = headerStyle;
    }
  }
  XLSX.utils.book_append_sheet(workbook, summary, "Purchase Order");
  XLSX.utils.book_append_sheet(workbook, lines, "Order Lines");
  return XLSX.write(workbook, { type: "array", bookType: "xlsx", cellStyles: true });
}

export async function createPurchaseOrderPdf(output) {
  const [pdfModule, autoTableModule] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const jsPDF = pdfModule.jsPDF ?? pdfModule.default?.jsPDF ?? pdfModule.default;
  const autoTable = autoTableModule.autoTable ?? autoTableModule.default;
  const document = new jsPDF({ orientation: "landscape" });
  document.setFontSize(16);
  document.text("PURCHASE ORDER", 148, 14, { align: "center" });
  document.setFontSize(9);
  autoTable(document, {
    head: [["Field", "Value"]],
    body: output.details.slice(1).map(([field, value]) => [field, String(value)]),
    startY: 20,
    theme: "grid",
    styles: { fontSize: 8, cellPadding: 2 },
    headStyles: { fillColor: [39, 68, 93] },
  });
  autoTable(document, {
    head: [Object.keys(output.lines[0] || {})],
    body: output.lines.map((line) => Object.values(line).map(String)),
    startY: document.lastAutoTable.finalY + 8,
    theme: "striped",
    styles: { fontSize: 7, cellPadding: 1.5 },
    headStyles: { fillColor: [39, 68, 93] },
  });
  return document.output("arraybuffer");
}

export function renderPurchaseOrderPrintDocument(printDocument, output) {
  printDocument.open();
  printDocument.write("<!doctype html><html><head><meta charset=\"utf-8\"><title></title><style>body{font:12px Arial,sans-serif;color:#111;margin:24px}h1{text-align:center;font-size:20px;margin:0 0 16px}.details{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin-bottom:18px}.details div{display:flex;gap:8px}.details strong{min-width:145px}table{width:100%;border-collapse:collapse;font-size:10px}th,td{border:1px solid #888;padding:5px;text-align:left}th{background:#e8eef5}.totals{margin-top:16px;text-align:right;font-weight:bold}@media print{body{margin:12mm}}</style></head><body></body></html>");
  printDocument.close();
  printDocument.title = `${output.title} ${output.poNumber}`;
  const heading = printDocument.createElement("h1");
  heading.textContent = output.title;
  printDocument.body.append(heading);

  const details = printDocument.createElement("section");
  details.className = "details";
  for (const [label, value] of output.details.slice(1)) {
    const row = printDocument.createElement("div");
    const name = printDocument.createElement("strong");
    const content = printDocument.createElement("span");
    name.textContent = label;
    content.textContent = String(value ?? "");
    row.append(name, content);
    details.append(row);
  }
  printDocument.body.append(details);

  const table = printDocument.createElement("table");
  const head = printDocument.createElement("thead");
  const header = printDocument.createElement("tr");
  for (const column of Object.keys(output.lines[0] || {})) {
    const cell = printDocument.createElement("th");
    cell.textContent = column;
    header.append(cell);
  }
  head.append(header);
  const body = printDocument.createElement("tbody");
  for (const line of output.lines) {
    const row = printDocument.createElement("tr");
    for (const value of Object.values(line)) {
      const cell = printDocument.createElement("td");
      cell.textContent = String(value ?? "");
      row.append(cell);
    }
    body.append(row);
  }
  table.append(head, body);
  printDocument.body.append(table);

  const total = printDocument.createElement("p");
  total.className = "totals";
  total.textContent = `Estimated Order Total: ${output.details.find(([label]) => label === "Estimated Order Total")?.[1] ?? 0}`;
  printDocument.body.append(total);
}
