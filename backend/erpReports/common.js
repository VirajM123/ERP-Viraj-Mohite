// Shared readers for the reports outside Sales Reports. Everything here only reads.
import mongoose from "mongoose";
import { businessDateIST } from "../businessDate.js";
import { compareText, fromUnits, toUnits } from "../../shared/salesReportTable.js";

export { compareText, fromUnits, toUnits };
export const text = (...values) => String(values.find((value) => value !== undefined && value !== null && String(value).trim() !== "") ?? "").trim();
export const pick = (source, ...keys) => { for (const key of keys) { const value = source?.[key]; if (value !== undefined && value !== null && value !== "") return value; } return undefined; };
export const numberOf = (source, ...keys) => { const value = Number(pick(source, ...keys)); return Number.isFinite(value) ? value : 0; };
export const paise = (value) => toUnits("money", value);
export const rupees = (units) => fromUnits("money", units);
/** Quantity x rate in whole paise. Whole numbers are used because 5025 x 243.3210 can fall a hair below half a paisa. */
export const worth = (quantity, rate) => { const parts = BigInt(Math.round((Number(quantity) || 0) * 1e4)) * BigInt(Math.round((Number(rate) || 0) * 1e6)); const size = parts < 0n ? -parts : parts; const units = Number((size + 50_000_000n) / 100_000_000n); return parts < 0n ? -units : units; };
export const refuse = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const collection = (name) => mongoose.connection.collection(name);
export const today = () => businessDateIST();
export const day = (value) => text(value).slice(0, 10);
export const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
// "Before the next day" also keeps older documents that saved a time with the date.
export const within = ({ fromDate, toDate }) => ({ $gte: fromDate, $lt: nextDay(toDate) });
export const upTo = (date) => ({ $lt: nextDay(date) });
export const after = (date) => ({ $gte: nextDay(date) });
export const numbered = (...parts) => parts.map((part) => text(part)).filter(Boolean).join("-");
export const ACTIVE = { isActive: { $ne: false }, Status: { $not: /^cancelled$/i }, status: { $not: /^cancelled$/i } };
export const ACTIVE_BILL = { isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i } };
// Large fields that no report reads.
export const LEAN = { projection: { historicalSnapshot: 0, creditControl: 0, QRCode: 0, SignedQRCode: 0, SignedInvoice: 0 } };

export const column = (key, label, type = "text", extra = {}) => ({ key, label, type, ...extra });
export const money = (key, label, extra) => column(key, label, "money", extra);
export const qty = (key, label, extra) => column(key, label, "qty", extra);
export const NAME = { wide: true, pin: true };
export const OPTIONAL = { optional: true };

// Codes such as 1526 and 01526 compare as equal numbers but are two accounts: their exact text then decides,
// so one party's rows stay together and every request gives the same order.
export const byText = (...keys) => (a, b) => {
  const exact = (key) => { const x = String(a[key] ?? ""); const y = String(b[key] ?? ""); return x < y ? -1 : x > y ? 1 : 0; };
  for (const key of keys) { const order = compareText(a[key], b[key]) || (/code$/i.test(key) ? exact(key) : 0); if (order) return order; }
  for (const key of keys) { const order = exact(key); if (order) return order; } return 0;
};

/** Adds amounts as whole paise and whole parts of a unit, and writes them back as rupees at the end. */
export class Tally {
  constructor(columns) { this.types = new Map(columns.filter((entry) => ["money", "qty", "int"].includes(entry.type)).map((entry) => [entry.key, entry.type])); this.map = new Map(); }
  at(key, describe) { let entry = this.map.get(key); if (!entry) { entry = { row: describe(), units: {}, sets: {} }; this.map.set(key, entry); } return entry; }
  add(entry, values, sign = 1) { for (const [key, type] of this.types) if (values[key]) entry.units[key] = (entry.units[key] || 0) + sign * toUnits(type, values[key]); return entry; }
  /** Counts different documents, however many lines each one has. */
  count(entry, key, id) { (entry.sets[key] ||= new Set()).add(id); }
  rows() {
    return [...this.map.values()].map(({ row, units, sets }) => {
      for (const [key, type] of this.types) if (units[key] !== undefined || row[key] === undefined) row[key] = fromUnits(type, units[key]);
      for (const [key, ids] of Object.entries(sets)) row[key] = ids.size;
      return row;
    });
  }
}

/** Company, product and godown names of one firm. */
export async function loadMasters(scope) {
  const [products, companies, godowns] = await Promise.all([
    collection("Mas_Product").find(scope, { projection: { productImage: 0, image: 0 } }).toArray(),
    collection("Mas_Company").find(scope, { projection: { companyCode: 1, companyName: 1 } }).toArray(),
    collection("Mas_Godown").find(scope, { projection: { godownCode: 1, godownName: 1 } }).toArray(),
  ]);
  // A document or product stores its company as a master id, a code or a name.
  const known = new Map();
  for (const company of companies) for (const key of [company.companyName, company._id, company.companyCode]) if (text(key)) known.set(text(key).toLowerCase(), { code: text(company.companyCode), name: text(company.companyName) });
  const company = (...values) => { for (const value of values) { const found = known.get(text(value).toLowerCase()); if (found) return found; } const name = text(...values); return { code: name, name: name || "Unassigned" }; };
  const byCode = new Map();
  for (const product of products) {
    const owner = company(product.companyCode, product.companyId, product.companyName);
    Object.assign(product, { productCode: text(product.productCode), productName: text(product.productName), companyCode: owner.code, companyName: owner.name });
    if (!product.productCode) continue;
    if (!byCode.has(product.productCode)) byCode.set(product.productCode, []);
    byCode.get(product.productCode).push(product);
  }
  const godownNames = new Map(godowns.map((row) => [text(row.godownCode), text(row.godownName, row.godownCode)]));
  return {
    products, companies, company,
    find: (code, companyCode) => { const found = byCode.get(code) || []; return found.find((product) => product.companyCode === companyCode) || (found.length === 1 ? found[0] : undefined); },
    godown: (code, name) => godownNames.get(text(code)) || text(name, code) || "Unassigned",
  };
}

/** Product code and quantities of one saved line of any document. */
export const readItem = (item = {}) => {
  const batch = item.selectedBatch && typeof item.selectedBatch === "object" ? item.selectedBatch : {};
  const combined = text(item.product, item.Product, item.productDisplay); const cut = combined.indexOf(" - ");
  const basis = item.salesUnitBasis ?? item.purchaseUnitBasis;
  const paid = numberOf(item, "quantity", "Quantity", "qty", "Qty", "saleQty"); const free = numberOf(item, "free", "Free", "freeQty", "FreeQty", "freeQuantity", "FrQty", "frQty");
  const basic = Number(basis?.basicQuantity ?? NaN); const freeBasic = Number(basis?.freeBasicQuantity ?? NaN);
  return {
    productCode: text(item.productCode, item.ProductCode, item.prodCode, item.ProdCode, item.code, item.productId) || (cut >= 0 ? combined.slice(0, cut).trim() : ""),
    productName: text(item.productName, item.ProductName, item.prodName, item.ProdName, item.name) || (cut >= 0 ? combined.slice(cut + 3).trim() : combined),
    batch: text(item.batchNo, item.BatchNo, item.batch, item.Batch, batch.batchNo, batch.Batch) || ".",
    mrp: numberOf(item, "mrp", "MRP") || numberOf(batch, "mrp", "MRP"),
    unit: text(item.units, item.unit, item.Unit, item.unitId, basis?.basicUnit), qty: paid, free,
    baseQty: Number.isFinite(basic) ? basic : paid, baseFree: Number.isFinite(freeBasic) ? freeBasic : free,
    damaged: /^dgr$/i.test(text(item.TRN, item.trn)), batchRow: batch, basis,
  };
};
export const itemsOf = (document) => (Array.isArray(document.items) ? document.items : []).filter((item) => item && typeof item === "object");

/** Loads documents by id without repeating the ids in thousands of queries. */
export const byIds = async (name, scope, ids, projection) => {
  const wanted = [...new Set(ids.map(String))].filter((id) => mongoose.isObjectIdOrHexString(id)).map((id) => new mongoose.Types.ObjectId(id));
  const rows = wanted.length ? await collection(name).find({ ...scope, _id: { $in: wanted } }, { projection }).toArray() : [];
  return new Map(rows.map((row) => [String(row._id), row]));
};
