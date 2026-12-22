import { isBoxLikeSalesUnit } from "../shared/salesBillingRules.js";

const pick = (obj, keys, fallback = "") => {
  for (const key of keys) if (obj?.[key] !== undefined && obj[key] !== null && obj[key] !== "") return obj[key];
  return fallback;
};
const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const weightUnit = (value) => {
  const unit = String(value || "").trim().toUpperCase();
  return ({ PIECE: "PCS", PIECES: "PCS", PC: "PCS", BOXES: "BOX", BAGS: "BAG", KGS: "KG", KILOGRAM: "KG", KILOGRAMS: "KG", LITRE: "LTR", LITER: "LTR", LITRES: "LTR", LITERS: "LTR" })[unit] || unit;
};

// Weight is recorded per product basic unit. Free quantities are expressed in
// basic units (the billing screen calls them pieces for piece-based products).
// A box/bag sold against a PCS master uses the existing invoice pack conversion.
// Other differing units have no reliable physical conversion in this schema.
function itemLoadWeight(item, master, pack, includeFree) {
  const weight = Number(pick(master, ["weight", "Weight"], ""));
  const basicUnit = weightUnit(pick(master, ["basicUnit", "BasicUnit"], ""));
  const unit = weightUnit(pick(item, ["units", "unit", "Unit"], ""));
  const qty = Number(pick(item, ["qty", "Qty", "quantity"], 0));
  const free = includeFree ? Number(pick(item, ["free", "Free", "freeQty", "FreeQty"], 0)) : 0;
  if (!Number.isFinite(weight) || weight <= 0 || !basicUnit || !unit ||
      !Number.isFinite(qty) || qty < 0 || !Number.isFinite(free) || free < 0) return null;
  if (item.salesUnitBasis?.basicQuantity != null) return (item.salesUnitBasis.basicQuantity + free) * weight;
  if (unit === basicUnit) return (qty + free) * weight;
  if (basicUnit === "PCS" && isBoxLikeSalesUnit(unit) && Number.isFinite(pack) && pack > 0) {
    return (qty * pack + free) * weight;
  }
  return null;
}
export const loadBillKey = (item) => `${String(pick(item, ["BillSeries", "billSeries", "Series", "series"], "")).trim().toUpperCase()}:${String(pick(item, ["BillNo", "billNo"], "")).trim()}`;

export function calculatePrintLoadTotal(loadBills, salesBills = []) {
  const salesById = new Map(salesBills.filter((bill) => bill._id).map((bill) => [String(bill._id), bill]));
  const salesByKey = new Map(salesBills.map((bill) => [loadBillKey(bill), bill]));
  return loadBills.reduce((total, bill) => {
    const id = String(bill.SalesBillId || bill.salesBillId || "").trim();
    const sale = (id && salesById.get(id)) || salesByKey.get(loadBillKey(bill)) || {};
    return total + number(pick(sale, ["NetAmount", "netAmount", "BillAmount", "billAmount"], pick(bill, ["Amount", "billAmount", "NetAmount"], 0)));
  }, 0);
}

const loadProductMap = (products) => new Map(products.map((p) => [String(p.productCode || "").trim(), p]));

export function buildPrintLoadProductRows(bills, products = [], includeFree = true) {
  return buildLoadProductRows(bills, loadProductMap(products), includeFree);
}

function buildLoadProductRows(bills, masterByCode, includeFree) {
  const rows = new Map();
  for (const bill of bills) for (const item of bill.items || []) {
    const code = String(pick(item, ["productCode", "ProdCode", "code"])).trim();
    const master = masterByCode.get(code) || {};
    const weightBasis = item.loadWeightBasis ?? master;
    const name = pick(item, ["productName", "ProdName", "name", "product"], master.productName || "");
    const mrp = number(pick(item, ["mrp", "MRP"], 0));
    const hsn = pick(item, ["hsnCode", "HSNCode", "hsn"], master.hsn || "");
    const savedPack = number(pick(item, ["boxPack", "BoxPack"], 0));
    const pack = savedPack > 0 ? savedPack : number(pick(item.selectedBatch, ["boxPack", "BoxPack"], master.boxPack));
    const key = JSON.stringify([code, name, mrp, hsn, pack]);
    if (!rows.has(key)) rows.set(key, {
      productCode: code, prodName: name, mrp, hsnCode: hsn, unitQty: pack, boxPack: pack,
      shortCode: pick(item, ["shortCode", "ShortCode"], master.shortCode || ""),
      unitWeight: number(pick(weightBasis, ["weight", "Weight"], 0)), qty: 0, freeQty: 0, totalQty: 0, cases: 0, netAmt: 0, discount: 0, physicalWeight: 0,
    });
    const row = rows.get(key);
    const billed = number(pick(item, ["qty", "Qty", "quantity"], 0));
    const free = number(pick(item, ["free", "Free", "freeQty", "FreeQty"], 0));
    const unit = String(pick(item, ["units", "unit", "Unit"], "")).trim().toUpperCase();
    const itemWeight = itemLoadWeight(item, weightBasis, pack, includeFree);
    if (itemWeight === null) row.unknownWeight = true;
    else row.physicalWeight += itemWeight;
    const pieces = item.salesUnitBasis?.basicQuantity ?? (isBoxLikeSalesUnit(unit) ? (pack > 0 ? billed * pack : null) : billed);
    if (pieces === null) row.unknownQty = true;
    row.qty += pieces ?? 0;
    row.freeQty += free;
    row.totalQty += (pieces ?? 0) + (includeFree ? free : 0);
    row.netAmt += number(pick(item, ["netAmount", "NetAmount", "netAmt", "amount", "Amount", "taxable"], 0));
    row.discount += number(pick(item, ["schemeAmount", "schemeAmt", "SchemeAmount"], 0)) + number(pick(item, ["cashDiscountAmount", "cdAmt", "CashDiscountAmount"], 0));
  }
  return [...rows.values()].map((row, index) => ({
    ...row,
    unitQty: row.unitQty > 0 ? row.unitQty : null,
    boxPack: row.boxPack > 0 ? row.boxPack : null,
    qty: row.unknownQty ? null : row.qty,
    totalQty: row.unknownQty ? null : row.totalQty,
    weight: row.unknownWeight ? null : Number(row.physicalWeight.toFixed(3)),
    cases: !row.unknownQty && row.unitQty > 0 ? Math.floor((row.totalQty + 1e-9) / row.unitQty) : null,
    sr: index + 1,
  }));
}

function calculateBillWeight(bill, masterByCode, includeFree) {
  if (!Array.isArray(bill.items) || bill.items.length === 0) return null;
  const rows = buildLoadProductRows([bill], masterByCode, includeFree);
  if (rows.some((row) => row.weight === null)) return null;
  return Number(rows.reduce((sum, row) => sum + row.weight, 0).toFixed(3));
}

export function calculateLoadBillWeights(bills, products = [], includeFree = true) {
  const masterByCode = loadProductMap(products);
  return bills.map((bill) => calculateBillWeight(bill, masterByCode, includeFree));
}

export function calculateLoadWeight(bills, products = [], includeFree = true) {
  const masterByCode = loadProductMap(products);
  let total = 0;
  for (const bill of bills) {
    const weight = calculateBillWeight(bill, masterByCode, includeFree);
    if (weight === null) return null;
    total += weight;
  }
  return Number(total.toFixed(3));
}

function receiptKind(receipt, settlement) {
  const fallbackMode = receipt.receiptSource === "SETTLE_LOAD" ? settlement?.receiptMode : "";
  const mode = String(pick(receipt, ["receiptMode", "paymentMode", "mode"], fallbackMode || "")).trim().toUpperCase();
  const description = `${mode} ${receipt.bankCashGroup || ""} ${receipt.bankCash || ""} ${receipt.bankCashName || ""}`.toUpperCase();
  if (/UPI|ONLINE|NEFT|IMPS|RTGS/.test(description) || receipt.upiId) return "upi";
  if (/CHEQUE|CHECK/.test(description) || receipt.chequeNo) return "cheque";
  if (/CASH/.test(description)) return "cash";
  return "other";
}

export function buildPrintLoadPartyRows(loadBills, salesBills = [], receipts = [], settlements = []) {
  const sales = new Map(salesBills.map((item) => [loadBillKey(item), item]));
  const settled = new Map(settlements.map((item) => [loadBillKey(item), item]));
  const payments = new Map();
  for (const receipt of receipts) {
    if (receipt.status === "REVERSED") continue;
    const allocations = Array.isArray(receipt.receiptBills) ? receipt.receiptBills : [];
    if (allocations.length) {
      for (const allocation of allocations) {
        if (allocation.openingTransactionId || allocation.legacyUnmatched) continue;
        const key = loadBillKey({ BillSeries: allocation.trnSeries, BillNo: allocation.trnNo });
        if (!payments.has(key)) payments.set(key, []);
        const amount = allocation.legacyOverAllocation
          ? number(allocation.appliedAmount)
          : number(allocation.nowAdjust) + number(allocation.discAmt);
        payments.get(key).push({ receipt, amount });
      }
    } else {
      const key = loadBillKey(receipt);
      if (!payments.has(key)) payments.set(key, []);
      payments.get(key).push({ receipt, amount: number(receipt.receiptAmount) });
    }
  }
  return loadBills.map((bill, index) => {
    const key = loadBillKey(bill);
    const sale = sales.get(key) || {};
    const settlement = settled.get(key);
    const amount = number(pick(sale, ["NetAmount", "netAmount", "BillAmount", "billAmount"], pick(bill, ["Amount", "billAmount", "NetAmount"], 0)));
    const billReceipts = payments.get(key) || [];
    const values = { cash: 0, cheque: 0, upi: 0, other: 0 };
    if (billReceipts.length) {
      for (const { receipt, amount: allocatedAmount } of billReceipts) values[receiptKind(receipt, settlement)] += allocatedAmount;
    } else if (settlement && number(settlement.receiptAmount)) {
      values[receiptKind(settlement, settlement)] += number(settlement.receiptAmount);
    } else {
      values.cash = number(pick(bill, ["Cash", "cash"], 0));
      values.cheque = number(pick(bill, ["Cheque", "cheque"], 0));
      values.upi = number(pick(bill, ["UPI", "upi", "Online", "online"], 0));
    }
    const paid = values.cash + values.cheque + values.upi + values.other;
    return {
      sr: index + 1, billSeries: pick(bill, ["BillSeries", "billSeries", "Series"], sale.BillSeries || ""),
      billNo: pick(bill, ["BillNo", "billNo"], sale.BillNo || ""), billDate: pick(bill, ["BillDate", "billDate"], sale.BillDate || ""),
      partyName: pick(bill, ["PartyName", "partyName"], sale.PartyName || ""), partyCode: pick(bill, ["PartyCode", "partyCode"], sale.PartyCode || ""),
      areaName: pick(bill, ["AreaName", "areaName"], sale.AreaName || ""), salesmanName: pick(bill, ["SalesmanName", "salesmanName", "salesman"], sale.SalesmanName || ""),
      companyName: pick(bill, ["CompanyName", "companyName"], sale.CompanyName || ""), billType: pick(bill, ["BillType", "billType"], sale.BillType || ""),
      narration: pick(bill, ["Narration", "narration"], sale.Narration || ""), remark: pick(bill, ["Remark", "remark", "Remarks"], ""),
      gstNo: pick(bill, ["GSTNo", "gstNo", "GSTIN"], ""), compInvNo: pick(bill, ["CompInvNo", "compInvNo"], ""),
      amount, cash: values.cash, cheque: values.cheque, upi: values.upi, unclassifiedPayment: values.other,
      pending: Math.max(0, Math.round((amount - paid) * 100) / 100),
    };
  });
}
