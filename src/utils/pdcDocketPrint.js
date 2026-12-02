const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const amount = value => (Number.parseFloat(value) || 0).toFixed(2);
const joinDetails = (parts, separator = ", ") => parts.filter(Boolean).join(separator);
const rowsPerPage = 50;

export function renderPdcDocketPrint({ docket, firm, bank = {} }) {
  const header = docket.header || docket;
  const rows = docket.cheques || docket.details || [];
  const pageCount = Math.max(1, Math.ceil(rows.length / rowsPerPage));
  const firmTitle = joinDetails([firm.firmCode, firm.firmName], " - ");
  const address = joinDetails([firm.address1, firm.address2, firm.city, firm.state, firm.pinCode]);
  const contact = joinDetails([
    firm.gstNo && `GSTIN ${firm.gstNo}`,
    (firm.phoneNo || firm.mobileNo) && `Tel ${firm.phoneNo || firm.mobileNo}`,
    firm.email,
  ], " · ");
  const heading = `<header>
    <h1>${escapeHtml(firmTitle)}</h1>
    ${address ? `<p>${escapeHtml(address)}</p>` : ""}
    ${contact ? `<p>${escapeHtml(contact)}</p>` : ""}
  </header>`;
  const info = `<div class="info">
    <div>Docket No: ${escapeHtml(header.pdcNo || joinDetails([header.docSeries, header.docVNo], "-") || "-")}</div>
    <div>Deposit Date: ${escapeHtml(header.depositDate || "-")}</div>
    <div>Total Cheques: ${escapeHtml(header.totalCheques ?? rows.length)} · Docket Value: ${amount(header.totalAmount)}</div>
    <div>Bank: ${escapeHtml(header.bankName || header.houseBankName || header.houseBank || bank.accountName || "-")}</div>
    <div>Bank A/C: ${escapeHtml(header.houseBankAccountNo || header.bankAccountNo || header.accountNumber || bank.bankAccountNo || "-")}</div>
    <div>IFSC: ${escapeHtml(header.houseBankIFSC || header.ifscCode || header.ifsc || bank.ifscCode || "-")}
      · Branch: ${escapeHtml(header.houseBankBranch || header.branchName || header.branch || bank.branchName || bank.branch || "-")}</div>
  </div>`;

  const pages = Array.from({ length: pageCount }, (_, index) => {
    const pageRows = rows.slice(index * rowsPerPage, (index + 1) * rowsPerPage);
    return `<section class="sheet">
      ${heading}
      <div class="page-heading"><strong>PDC Docket</strong><span>Page ${index + 1} of ${pageCount}</span></div>
      ${info}
      <table class="${pageRows.length <= 18 ? "spacious-table" : "compact-table"}">
        <colgroup><col style="width:13%"><col style="width:14%"><col style="width:25%"><col style="width:13%"><col style="width:35%"></colgroup>
        <thead><tr><th>Cheque No</th><th>Cheque Date</th><th>Drawee Bank</th><th class="amount">Amount</th><th>Party Name</th></tr></thead>
        <tbody>
          ${pageRows.map(row => `<tr class="cheque-row">
            <td>${escapeHtml(row.chequeNo || row.chqNo || "-")}</td>
            <td>${escapeHtml(row.chequeDate || row.chqDate || "-")}</td>
            <td>${escapeHtml(row.receiptTrnBank || row.drawerBankName || row.bankName || "-")}</td>
            <td class="amount">${amount(row.amount ?? row.chequeAmount)}</td>
            <td>${escapeHtml(row.partyName || "-")}</td>
          </tr>`).join("") || '<tr><td colspan="5">No cheque details</td></tr>'}
        </tbody>
        ${index === pageCount - 1 ? `<tfoot><tr><th colspan="3">Docket Total</th><th class="amount">${amount(header.totalAmount)}</th><td></td></tr></tfoot>` : ""}
      </table>
    </section>`;
  }).join("");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>PDC Docket Print</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 9pt Arial, Helvetica, sans-serif; color: #171c24; }
    header { margin-bottom: 2mm; }
    h1 { font-size: 14pt; margin: 0 0 .6mm; overflow-wrap: anywhere; }
    header p { margin: 0; line-height: 1.25; overflow-wrap: anywhere; }
    .page-heading { display: flex; align-items: baseline; justify-content: space-between; margin: 1.5mm 0; }
    .page-heading strong { font-size: 11pt; }
    .page-heading span { font-size: 8.5pt; }
    .info { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6mm 4mm; margin-bottom: 2mm; overflow-wrap: anywhere; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: .2mm solid #657080; padding: 0 1mm; text-align: left; font-size: 7.5pt; line-height: 2.1mm; overflow-wrap: anywhere; }
    th { padding-block: .8mm; background: #edf1f5; }
    .cheque-row { height: 4.25mm; }
    .spacious-table th, .spacious-table td { font-size: 10pt; line-height: 3.5mm; padding: .5mm 1mm; }
    .spacious-table .cheque-row { height: 6.4mm; }
    .amount { text-align: right; font-variant-numeric: tabular-nums; }
    @media screen {
      body { background: #e2e8f0; padding: 16px; }
      .sheet {
        width: min(100%, 210mm);
        aspect-ratio: 210 / 297;
        margin: 0 auto;
        padding: 7mm;
        background: #fff;
        box-shadow: 0 2px 10px #17203330;
      }
      .sheet + .sheet { margin-top: 16px; }
    }
    @media print {
      /* Leave a physical inset even when print settings replace the page margins. */
      .sheet { width: 100%; padding: 7mm 7mm 0; }
      header { break-inside: avoid; break-after: avoid; }
      .sheet + .sheet { break-before: page; }
    }
  </style></head><body>${pages}</body></html>`;
}
