// Writes the Excel file piece by piece, so that a report of 100,000 lines never
// exists as one huge text in memory. Runs in excel.worker.js, away from the screen.
import { Zip, ZipDeflate, strToU8 } from "fflate";
import { sanitizeSpreadsheetCell } from "../../../shared/spreadsheetSafety.js";
import { exportLines, labelColumn } from "./exportLayout.js";
import { bridgeLines, isRight, showCell, showNumber } from "./format.js";

const MAX_ROWS = 1_048_576;
const HEAD = 5; // Title, firm, period, other criteria, column headings.
const WIDE = 1.2;
const BLUE = "FF24549A";
const MONEY = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;#,##0.00';
const FORMATS = { money: MONEY, rate: "#,##0.00##", qty: "#,##0.###", int: "#,##0", serial: "0", percent: '0.00"%"', date: "dd-mm-yyyy" };
const FORMAT_IDS = Object.fromEntries(Object.keys(FORMATS).map((name, index) => [name, 170 + index]));
const FONTS = {
  body: '<sz val="10"/><name val="Calibri"/>', bold: '<b/><sz val="10"/><name val="Calibri"/>', firm: '<b/><sz val="11"/><name val="Calibri"/>', title: `<b/><sz val="14"/><color rgb="${BLUE}"/><name val="Calibri"/>`,
  head: '<b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/>', group: `<b/><sz val="10"/><color rgb="${BLUE}"/><name val="Calibri"/>`,
};
const FILLS = { none: "", grey: "", head: BLUE, group: "FFDCE8F8", subtotal: "FFEDF4FC", total: "FFC9DDF5" };
const ROW_FONT = { row: "body", strong: "bold", group: "group", subtotal: "bold", total: "bold" };

// Characters that XML cannot hold are left out.
const xml = (text) => String(text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const letters = (index) => { let name = ""; for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26)) name = String.fromCharCode(65 + ((left - 1) % 26)) + name; return name; };
const dayNumber = (value) => Math.round(Date.parse(`${value}T00:00:00Z`) / 86_400_000) + 25_569;
const isFormulaLike = (value) => sanitizeSpreadsheetCell(String(value)) !== String(value);
const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Column widths from what the columns hold; long names wrap instead of widening the sheet. */
const measure = ({ data, columns }) => {
  const place = Array.isArray(data.rows[0]) ? new Map(data.keys.map((key, index) => [key, index])) : null;
  return columns.map((column) => {
    const at = place ? place.get(column.key) : column.key; let longest = 0; let largest = data.totals[column.key] || 0;
    for (const row of data.rows) { const value = row[at]; if (typeof value === "number") { if (Math.abs(value) > Math.abs(largest)) largest = value; } else if (value && String(value).length > longest) longest = String(value).length; }
    // Capital letters are wider than the figures that Excel measures a width in.
    longest = Math.ceil(longest * WIDE);
    const figures = showCell(column, largest).length; const heading = Math.max(...column.label.split(" ").map((word) => word.length), Math.ceil(column.label.length / 2));
    const most = column.wide ? 42 : column.medium ? 26 : 18;
    return Math.max(column.type === "serial" ? 7 : 9, heading + (isRight(column) ? 2 : 4), Math.min(most, Math.max(figures, column.type === "date" ? 10 : longest) + 2));
  });
};

/** context: { report, data, columns, summary, search, filters, groupBy, sortedBy }. Returns the pieces of the file. */
export const buildWorkbook = (context) => {
  const { report, data, columns, summary, search } = context;
  const grouped = Boolean(data.groupKey);
  if (data.rows.length + 2 * (data.groups?.length || 0) + HEAD + 1 > MAX_ROWS) throw new Error(`Excel holds ${showNumber(MAX_ROWS)} lines in a sheet and this report has more. Narrow the filters, or use CSV.`);
  const pieces = []; let problem = null;
  const zip = new Zip((error, piece) => { if (error) problem = error; else pieces.push(piece); });
  const file = (name) => {
    const entry = new ZipDeflate(name, { level: 3 }); zip.add(entry); let waiting = "";
    return { write(text) { waiting += text; if (waiting.length > 262_144) { entry.push(strToU8(waiting)); waiting = ""; } }, end(text = "") { entry.push(strToU8(waiting + text), true); if (problem) throw problem; } };
  };
  const whole = (name, text) => file(name).end(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`);

  const strings = new Map(); let used = 0;
  const text = (value) => { const whole = String(value); used += 1; let id = strings.get(whole); if (id === undefined) { id = strings.size; strings.set(whole, id); } return id; };
  const styles = new Map(); const fontNames = Object.keys(FONTS); const fillNames = Object.keys(FILLS);
  const style = (font = "body", { fill = "none", format = "", right = false, wrap = false, middle = false, indent = false } = {}) => {
    const xf = `<xf numFmtId="${FORMAT_IDS[format] || 0}" fontId="${fontNames.indexOf(font)}" fillId="${fillNames.indexOf(fill)}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="${right ? "right" : "left"}" vertical="${middle ? "center" : "top"}"${indent && !right ? ' indent="1"' : ""}${wrap ? ' wrapText="1"' : ""}/></xf>`;
    if (!styles.has(xf)) styles.set(xf, styles.size); return styles.get(xf);
  };
  style();
  const names = columns.map((_, index) => letters(index)); const last = names.at(-1);
  // A cell marked as text can never run as a formula, even after it is edited, so no apostrophe has to be shown.
  const quotedStyles = new Map();
  const asText = (s) => { if (!quotedStyles.has(s)) { const xf = [...styles.keys()][s].replace("><alignment", ' quotePrefix="1"><alignment'); if (!styles.has(xf)) styles.set(xf, styles.size); quotedStyles.set(s, styles.get(xf)); } return quotedStyles.get(s); };
  const words = (name, row, value, s) => `<c r="${name}${row}" s="${isFormulaLike(value) ? asText(s) : s}" t="s"><v>${text(value)}</v></c>`;
  const figure = (name, row, value, s) => `<c r="${name}${row}" s="${s}"><v>${value}</v></c>`;

  // --- Report ---
  const widths = measure(context); const label = labelColumn(columns); const frozen = label <= 2 ? label + 1 : 0;
  const sheet = file("xl/worksheets/sheet1.xml"); const corner = `${letters(frozen)}${HEAD + 1}`; const pane = frozen ? "bottomRight" : "bottomLeft";
  sheet.write(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><outlinePr summaryBelow="1"/><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane${frozen ? ` xSplit="${frozen}"` : ""} ySplit="${HEAD}" topLeftCell="${corner}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${corner}" sqref="${corner}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="14.25" customHeight="1"${grouped ? ' outlineLevelRow="1"' : ""}/><cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>`);
  const period = summary.filter(({ name }) => name === "period" || name === "companyCode"); const others = summary.filter((entry) => !period.includes(entry));
  const brief = (entries) => entries.map(({ label: name, text: value }) => `${name}: ${value}`).join("   |   ");
  sheet.write(`<row r="1" ht="21" customHeight="1">${words("A", 1, report.title, style("title"))}</row><row r="2" ht="16.5" customHeight="1">${words("A", 2, data.firmName || "", style("firm"))}</row>`);
  sheet.write(`<row r="3">${words("A", 3, brief(period), style("bold"))}</row><row r="4" ht="18" customHeight="1">${words("A", 4, [brief(others), ...(search ? [`Search: ${search}`] : []), `Rows: ${showNumber(data.count)}`].filter(Boolean).join("   |   "), style())}</row>`);
  sheet.write(`<row r="${HEAD}" ht="30" customHeight="1">${columns.map((column, index) => words(names[index], HEAD, column.label, style("head", { fill: "head", right: isRight(column), wrap: true, middle: true, indent: true }))).join("")}</row>`);
  const wraps = columns.map((column) => !isRight(column) && column.type !== "date");
  const plain = Object.fromEntries(Object.keys(ROW_FONT).map((kind) => [kind, columns.map((column, index) => style(ROW_FONT[kind], { fill: kind === "row" || kind === "strong" ? "none" : kind, format: FORMATS[column.type] ? column.type : "", right: isRight(column), wrap: (kind === "row" || kind === "strong") && wraps[index], indent: true }))]));
  // Excel would write a whole quantity as "1." in the format that allows decimals.
  const wholeQty = Object.fromEntries(Object.keys(ROW_FONT).map((kind) => [kind, style(ROW_FONT[kind], { fill: kind === "row" || kind === "strong" ? "none" : kind, format: "int", right: true })]));
  const beside = Object.fromEntries(Object.keys(ROW_FONT).map((kind) => [kind, style(ROW_FONT[kind], { fill: kind === "row" || kind === "strong" ? "none" : kind, indent: true })]));
  const bold = plain.strong; let at = HEAD;
  for (const line of exportLines(context)) {
    at += 1; const s = plain[line.kind]; let cells = ""; let tall = 1;
    if (line.kind === "group") cells = names.map((name, index) => (index ? `<c r="${name}${at}" s="${beside.group}"/>` : words(name, at, line.text, beside.group))).join("");
    else for (let index = 0; index < columns.length; index += 1) {
      const value = line.values[index]; const column = columns[index]; const own = line.kind === "row" && line.strong?.[index] ? bold[index] : s[index];
      if (value === null || value === "") { if (line.kind !== "row") cells += `<c r="${names[index]}${at}" s="${s[index]}"/>`; }
      else if (typeof value === "number") cells += figure(names[index], at, value, column.type === "qty" && Number.isInteger(value) ? wholeQty[line.kind] : own);
      else if (column.type === "date" && isDay(value)) cells += figure(names[index], at, dayNumber(value), s[index]);
      else {
        const shown = column.type === "month" ? showCell(column, value) : value; cells += words(names[index], at, shown, line.kind === "row" ? own : beside[line.kind]);
        if (line.kind === "row" && wraps[index]) tall = Math.max(tall, Math.ceil((String(shown).length * WIDE) / (widths[index] - 1)));
      }
    }
    // A closed group in Excel leaves its subtotal line, which names the group.
    const level = grouped && (line.kind === "row" || line.kind === "group") ? ' outlineLevel="1"' : "";
    sheet.write(`<row r="${at}"${tall > 1 ? ` ht="${tall * 13.2 + 1.5}" customHeight="1"` : line.kind === "total" ? ' ht="18" customHeight="1"' : ""}${level}>${cells}</row>`);
  }
  sheet.end(`</sheetData><pageMargins left="0.3" right="0.3" top="0.4" bottom="0.5" header="0.2" footer="0.25"/><pageSetup paperSize="${columns.length > 15 ? 8 : 9}" orientation="${columns.length > 7 ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;L${xml(report.title.replaceAll("&", "&&"))}&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter></worksheet>`);

  // --- Report Criteria: everything that was chosen, one value on each line ---
  const about = file("xl/worksheets/sheet2.xml"); let row = 0;
  const add = (cells, height = "") => { row += 1; about.write(`<row r="${row}"${height}>${cells.map((cell, index) => (cell === "" || cell === undefined ? "" : typeof cell === "object" ? figure(letters(index), row, cell.value, style("body", { format: cell.format, right: cell.format === "money" })) : words(letters(index), row, cell, style(index ? "body" : "bold", { wrap: index === 1 })))).join("")}</row>`); };
  about.write('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="14.25"/><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="2" width="58" customWidth="1"/><col min="3" max="3" width="18" customWidth="1"/></cols><sheetData>');
  row += 1; about.write(`<row r="1" ht="21" customHeight="1">${words("A", 1, "Report Criteria", style("title"))}</row>`);
  add(["Report", report.title]); add(["Firm", data.firmName || ""]);
  add(["From Date", { value: dayNumber(context.filters.fromDate), format: "date" }]); add(["To Date", { value: dayNumber(context.filters.toDate), format: "date" }]);
  for (const { name, label: title, full, items } of summary) {
    if (name === "period") continue;
    if (!items?.length) add([title, full]); else items.forEach((item, index) => add([index ? "" : `${title} (${showNumber(items.length)})`, item.name, item.code]));
  }
  if (context.groupBy) add(["Group By", context.groupBy]);
  if (context.sortedBy) add(["Sorted By", context.sortedBy]);
  if (search) add(["Search", search]);
  add(["Rows", showNumber(data.count)]); add(["Generated", new Date(data.generatedAt).toLocaleString("en-IN")]);
  const tally = search ? [] : bridgeLines(data);
  if (tally.length) { row += 1; add(["Tally with invoice total"]); tally.forEach(([title, amount]) => add(["", title, { value: amount, format: "money" }])); }
  if (tally.length && data.bridge.unexplainedCount) add(["Saved total differs from its lines", `${data.bridge.unexplainedDocuments.join(", ")}${data.bridge.unexplainedCount > data.bridge.unexplainedDocuments.length ? ` and ${showNumber(data.bridge.unexplainedCount - data.bridge.unexplainedDocuments.length)} more` : ""}`]);
  about.end('</sheetData><pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>');

  // --- What holds the sheets together ---
  const shared = file("xl/sharedStrings.xml"); shared.write(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${used}" uniqueCount="${strings.size}">`);
  for (const value of strings.keys()) shared.write(`<si><t xml:space="preserve">${xml(value)}</t></si>`); shared.end("</sst>");
  const NS = "http://schemas.openxmlformats.org"; const office = `${NS}/officeDocument/2006/relationships`; const types = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  whole("xl/styles.xml", `<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="${Object.keys(FORMATS).length}">${Object.entries(FORMATS).map(([name, code]) => `<numFmt numFmtId="${FORMAT_IDS[name]}" formatCode="${xml(code)}"/>`).join("")}</numFmts><fonts count="${fontNames.length}">${Object.values(FONTS).map((font) => `<font>${font}</font>`).join("")}</fonts><fills count="${fillNames.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${Object.values(FILLS).filter(Boolean).map((rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.size}">${[...styles.keys()].join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  whole("xl/workbook.xml", `<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${office}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Report" sheetId="1" r:id="rId1"/><sheet name="Report Criteria" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">Report!$${HEAD}:$${HEAD}</definedName></definedNames></workbook>`);
  whole("xl/_rels/workbook.xml.rels", `<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${office}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${office}/styles" Target="styles.xml"/><Relationship Id="rId4" Type="${office}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  whole("_rels/.rels", `<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  whole("[Content_Types].xml", `<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${types}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${types}.sharedStrings+xml"/></Types>`);
  zip.end(); if (problem) throw problem;
  return pieces;
};
