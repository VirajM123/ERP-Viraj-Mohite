// Excel and PDF copies of the Payment list. They hold the rows the list is
// showing for the applied search and filters, on all of its pages.
const amount = (value) => Math.round((Number(value) || 0) * 100) / 100;

const columns = [
  { label: "SrNo", width: 6 },
  { label: "Voucher No", width: 14 },
  { label: "Date", width: 12 },
  { label: "Party Name", width: 32 },
  { label: "Payment Type", width: 22 },
  { label: "Cheque No", width: 12 },
  { label: "Cheque Date", width: 12 },
  { label: "Debit Amount", width: 15, amount: true },
  { label: "Credit Amount", width: 15, amount: true },
  { label: "Narration", width: 36 },
];

export const paymentExportTable = (payments) => {
  const rows = payments.map((payment, index) => {
    const header = payment.header || payment || {};
    return [
      index + 1,
      [header.vSeries, header.vNo].filter(Boolean).join("-"),
      header.vDate || "",
      header.partyName || "",
      header.bankCashName || header.bankCash || "",
      header.chqNo || header.chequeNo || "",
      header.chqDate || header.chequeDate || "",
      amount(header.settlementAmount ?? header.drAmt ?? header.amount),
      amount(header.crAmt ?? header.amount),
      header.narr || header.narration || "",
    ];
  });
  const sum = (column) => amount(rows.reduce((total, row) => total + row[column], 0));
  return { labels: columns.map(({ label }) => label), rows, total: ["", "", "", "Total", "", "", "", sum(7), sum(8), ""] };
};

export const writeListExcel = async ({ columns, labels, rows, total }, sheetName, fileName) => {
  const XLSX = await import("xlsx-js-style");
  const sheet = XLSX.utils.aoa_to_sheet([labels, ...rows, total]);
  sheet["!cols"] = columns.map(({ width }) => ({ wch: width }));
  labels.forEach((label, c) => {
    sheet[XLSX.utils.encode_cell({ r: 0, c })].s = {
      font: { bold: true, color: { rgb: "27445D" } },
      fill: { patternType: "solid", fgColor: { rgb: "DCEBF5" } },
      alignment: { horizontal: "center", vertical: "center" },
    };
    for (let r = 1; r <= rows.length + 1; r += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && columns[c].amount) cell.z = "#,##0.00";
      if (cell && r === rows.length + 1) cell.s = { font: { bold: true } };
    }
  });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, sheetName);
  XLSX.writeFile(book, `${fileName}.xlsx`, { cellStyles: true });
};

export const writeListPdf = async ({ columns, labels, rows, total }, title, fileName, firmName = "") => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const print = (row) => row.map((value, index) => (columns[index].amount
    ? value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(value)));
  // Headings and totals sit over the right-aligned amounts.
  const aligned = (row) => row.map((content, index) => (columns[index].amount ? { content, styles: { halign: "right" } } : content));
  const pdf = new jsPDF({ orientation: "landscape" });
  pdf.setFontSize(12);
  pdf.text([title, firmName].filter(Boolean).join(" - "), 14, 14);
  autoTable(pdf, {
    startY: 20,
    head: [aligned(labels)],
    body: rows.map(print),
    foot: [aligned(print(total))],
    showFoot: "lastPage",
    styles: { fontSize: 7 },
    headStyles: { fillColor: [42, 80, 209] },
    footStyles: { fillColor: [220, 235, 245], textColor: 30 },
    columnStyles: Object.fromEntries(columns.flatMap((column, index) => (column.amount ? [[index, { halign: "right" }]] : []))),
  });
  pdf.save(`${fileName}.pdf`);
};

export const exportPaymentsToExcel = (payments, date) =>
  writeListExcel({ columns, ...paymentExportTable(payments) }, "Payments", `Payment_List_${date}`);
export const exportPaymentsToPdf = (payments, date, firmName = "") =>
  writeListPdf({ columns, ...paymentExportTable(payments) }, "Payment List", `Payment_List_${date}`, firmName);
