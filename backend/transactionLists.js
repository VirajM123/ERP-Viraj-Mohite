// Server-side search, filters, totals and paging for the Receipt, Payment and
// Journal Voucher lists, so a list never loads every saved voucher.
const text = (value) => String(value ?? "").trim();
const escapeRegex = (value) => text(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const blank = { $in: ["", null] };
const asText = (field) => ({ $ifNull: [{ $convert: { input: field, to: "string", onError: "", onNull: "" } }, ""] });

/** Search across several fields at once, as the screens did in the browser. */
export const searchAcross = (search, fields) => text(search) ? { $expr: { $regexMatch: {
  input: { $concat: fields.flatMap((field) => [asText(field), " "]) }, regex: escapeRegex(text(search).slice(0, 100)), options: "i",
} } } : null;

export const dateRange = (field, { fromDate, toDate }) => text(fromDate) || text(toDate) ? { [field]: {
  ...(text(fromDate) ? { $gte: text(fromDate) } : {}), ...(text(toDate) ? { $lte: text(toDate) } : {}),
} } : null;

export const contains = (field, value) => text(value) ? { [field]: new RegExp(escapeRegex(value), "i") } : null;

// How the money was received decides the type, not the name of the account. A
// receipt saved before the mode was kept is a cash receipt only when it names Cash.
const receivedInCash = { $or: [
  { receiptMode: /^\s*cash/i },
  { receiptMode: blank, paymentMode: /^\s*cash/i },
  { receiptMode: blank, paymentMode: blank, chequeNo: { $in: ["", null, "-", "0"] }, $or: [{ bankCash: /^\s*cash\s*$/i }, { bankCashGroup: /^\s*cash\s+in\s+hand\s*$/i }] },
] };
export const receiptTypeFilter = (value) => {
  const type = text(value).toLowerCase();
  return type === "cash" ? receivedInCash : ["cheque", "bank"].includes(type) ? { $nor: [receivedInCash] } : null;
};
export const receiptIsCash = receivedInCash;

export async function pagedList(Model, { match, query, sort, sums = {}, set = [], after = [], maxLimit = 500 }) {
  const wanted = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || 10));
  // Fields worked out per row (set) and the filters that need them (after).
  const stages = [{ $match: match }, ...(set.length ? set : []), ...(after.length ? [{ $match: { $and: after } }] : [])];
  const [summary = { count: 0 }] = await Model.aggregate([...stages, { $group: { _id: null, count: { $sum: 1 }, ...sums } }]);
  const totalPages = Math.max(1, Math.ceil(summary.count / limit)), page = Math.min(wanted, totalPages);
  const data = summary.count ? await Model.aggregate([...stages, { $sort: { ...sort, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }]) : [];
  const { _id, ...totals } = summary;
  return {
    data, summary: Object.fromEntries(Object.entries(totals).map(([name, value]) => [name, Math.round(Number(value || 0) * 100) / 100])),
    pagination: {
      currentPage: page, page, limit, totalRecords: summary.count, totalPages, hasPreviousPage: page > 1, hasNextPage: page < totalPages,
      startRecord: summary.count ? (page - 1) * limit + 1 : 0, endRecord: Math.min(page * limit, summary.count),
    },
  };
}
export const every = (...conditions) => { const used = conditions.filter(Boolean); return used.length ? { $and: used } : {}; };
export const countWhen = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
