import { isBoxLikeSalesUnit, salesLineQuantities } from "../shared/salesBillingRules.js";
import { purchaseUnitFactor } from "../shared/purchaseUnits.js";
import { nearestWholeRupee, roundMoney, wholeRupeeRounding } from "../shared/moneyRounding.js";

export { roundMoney, wholeRupeeRounding };

const number = (value, label, negative = false) => {
  const result = Number(value ?? 0);
  if (!Number.isFinite(result) || (!negative && result < 0)) throw new Error(`${label} must be a valid number`);
  return result;
};
const percent = (value, label) => {
  const result = number(value, label);
  if (result > 100) throw new Error(`${label} cannot exceed 100`);
  return result;
};
/** Sales bill totals in whole rupees; the taxes and lines are not changed. A bill
 * already received in full at its exact amount keeps that amount. */
export const wholeRupeeSale = (sale, creditNoteAmount = 0, received = 0) => {
  const creditNote = roundMoney(creditNoteAmount || 0);
  const exact = roundMoney(Math.max(0, sale.OriginalNetAmount - creditNote));
  const net = creditNote > 0
    ? nearestWholeRupee(exact)
    : roundMoney(exact + wholeRupeeRounding(exact));
  if (Number(received) > net && Number(received) <= exact) return sale;
  const rounding = roundMoney(net - exact);
  return {
    ...sale,
    OriginalNetAmount: roundMoney(net + creditNote),
    NetAmount: net,
    RoundingAmount: rounding,
    Rounding: rounding,
  };
};

/** Credit note total in whole rupees. Rounding up never exceeds the bill balance. */
export const wholeRupeeCreditNote = (amount, billBalance) => {
  const net = roundMoney(amount + wholeRupeeRounding(amount));
  const balance = roundMoney(billBalance ?? 0);
  return balance > 0 && net > balance && amount < balance + 1 ? balance : net;
};

const taxableBase = ({ gross, tpr, scheme, star, cash }, mode) => {
  switch (String(mode || "GROSS_AMOUNT").toUpperCase()) {
    case "NET_AMOUNT": return Math.max(0, gross - tpr - scheme - star - cash);
    case "GROSS_SCHEME": return Math.max(0, gross - tpr - scheme);
    case "GROSS_SCHEME_STAR": return Math.max(0, gross - tpr - scheme - star);
    case "GROSS_SCHEME_CASH": return Math.max(0, gross - tpr - scheme - cash);
    case "GROSS_CASH": return Math.max(0, gross - tpr - cash);
    default: return gross;
  }
};

export const calculateSalesFinancials = (body, rows, { vatMode = "GROSS_AMOUNT", allowZeroQuantityItems = false, salesUnitConversion = false } = {}) => {
  if (!Array.isArray(rows) || !rows.length) throw new Error("At least one product is required");
  const totals = { gross: 0, tpr: 0, scheme: 0, star: 0, cash: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, qty: 0, free: 0 };
  const headerIgst = ["Y", "YES", "TRUE", "1", "IGST"].includes(String(body.isIgst || body.taxType || "").toUpperCase());
  const items = rows.map((row, index) => {
    const { salesUnitBasis, ...line } = row;
    const basis = salesUnitConversion ? salesUnitBasis : undefined;
    const qty = number(row.qty ?? row.quantity ?? row.Qty, `Item ${index + 1} quantity`);
    const free = number(row.free ?? row.Free ?? row.freeQty, `Item ${index + 1} free quantity`);
    const boxPack = number(row.boxPack ?? row.BoxPack ?? 1, `Item ${index + 1} box pack`);
    const quantities = basis ? salesLineQuantities(row, basis) : null;
    const factor = quantities?.factor;
    if (basis && !["BASIC", "SELECTED"].includes(basis.rateBasis)) {
      throw Object.assign(new Error("Invalid sales rate basis."), { statusCode: 400 });
    }
    const basicQuantity = basis ? number(quantities.basic, `Item ${index + 1} basic quantity`)
      : isBoxLikeSalesUnit(row.units ?? row.unit) ? qty * (boxPack || 1) : qty;
    const billedQty = quantities?.billed ?? basicQuantity;
    const freeBasicQuantity = basis ? number(quantities.freeBasic, `Item ${index + 1} free quantity`) : free;
    const chargedQty = basicQuantity + freeBasicQuantity;
    if (chargedQty <= 0 && !(allowZeroQuantityItems && chargedQty === 0)) throw new Error(`Item ${index + 1} quantity must be positive`);
    const rate = number(row.rate ?? row.salesRate ?? row.SRate, `Item ${index + 1} rate`);
    const gross = roundMoney(billedQty * rate);
    const discount = (amountKeys, percentKeys, label) => {
      const pct = percentKeys.map((key) => row[key]).find((value) => value !== undefined && value !== null && value !== "");
      const amount = amountKeys.map((key) => row[key]).find((value) => value !== undefined && value !== null && value !== "");
      const result = roundMoney(pct !== undefined ? gross * percent(pct, `${label} percent`) / 100 : number(amount || 0, `${label} amount`));
      if (result > gross) throw new Error(`${label} cannot exceed gross amount`);
      return result;
    };
    const tpr = discount(["tprAmt", "tprAmount"], ["tprPct", "tprPercent"], "TPR");
    const scheme = discount(["schemeAmt", "schemeAmount"], ["schemePct", "schemePercent"], "Scheme");
    const star = discount(["starAmt", "starAmount"], ["starPct", "starPercent"], "Star discount");
    const cash = discount(["cdAmt", "cashDiscountAmount"], ["cdPct", "cashDiscountPercent"], "Cash discount");
    if (roundMoney(tpr + scheme + star + cash) > gross) throw new Error(`Item ${index + 1} combined discounts cannot exceed gross amount`);
    const commercialNet = roundMoney(Math.max(0, gross - tpr - scheme - star - cash));
    const taxable = roundMoney(taxableBase({ gross, tpr, scheme, star, cash }, vatMode));
    const gstPercent = percent(row.gst ?? row.gstPercent ?? row.GSTPercent ?? 0, `Item ${index + 1} GST`);
    const gst = roundMoney(taxable * gstPercent / 100);
    const igstMode = headerIgst || row.useIgst === true || row.igstApplicable === true || String(row.taxType || "").toUpperCase() === "IGST";
    const cgst = igstMode ? 0 : roundMoney(gst / 2), sgst = igstMode ? 0 : roundMoney(gst - cgst), igst = igstMode ? gst : 0;
    for (const [key, value] of Object.entries({ gross, tpr, scheme, star, cash, taxable, cgst, sgst, igst })) totals[key] = roundMoney(totals[key] + value);
    totals.qty += chargedQty; totals.free += free;
    return { ...line, ...(basis ? { salesUnitBasis: {
      basicUnit: basis.basicUnit, rateBasis: basis.rateBasis, factor, basicQuantity,
      basicRate: basis.rateBasis === "SELECTED" ? rate / factor : rate,
      freeBasicQuantity,
    } } : {}), grossAmt: gross, tprAmt: tpr, schemeAmt: scheme, starAmt: star, cdAmt: cash, taxable, cgst, sgst, igst, commercialNet, amount: roundMoney(commercialNet + gst) };
  });
  const display = number(body.DisplayAmount || 0, "Display amount"), coupon = number(body.CouponAmount || 0, "Coupon amount");
  const addLess = number(body.AddLessAmount || 0, "Add/Less amount", true), creditNote = number(body.CreditNoteAmount || 0, "Credit note amount");
  const originalNet = roundMoney(items.reduce((sum, item) => sum + item.commercialNet, 0) + totals.cgst + totals.sgst + totals.igst - display - coupon + addLess);
  if (creditNote > Math.max(originalNet, Math.round(originalNet))) throw new Error("Credit note amount cannot exceed invoice value");
  return { items, GrossAmount: totals.gross, TPRAmount: totals.tpr, SchemeAmount: totals.scheme, StarDiscountAmount: totals.star, CashDiscountAmount: totals.cash, TaxableValue: totals.taxable, CGSTAmount: totals.cgst, SGSTAmount: totals.sgst, IGSTAmount: totals.igst, OriginalNetAmount: originalNet, NetAmount: roundMoney(Math.max(0, originalNet - creditNote)), TotalQty: totals.qty, TotalFreeQty: totals.free, TotalItems: items.length };
};

export const calculatePurchaseFinancials = (body, rows, { purchaseUnitConversion = false, paidAmount = 0 } = {}) => {
  if (!Array.isArray(rows) || !rows.length) throw new Error("At least one product is required");
  const igstMode = ["Y", "YES", "TRUE", "1"].includes(String(body.isIgst || "").toUpperCase());
  const totals = { mrp: 0, gross: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, amount: 0 };
  const items = rows.map((row, index) => {
    const basis = purchaseUnitConversion && body._desktopImport !== true ? row.purchaseUnitBasis : null;
    if (basis && [basis.enteredQuantity, basis.enteredRate].some((value) => value == null || value === "")) {
      throw Object.assign(new Error("Purchase unit basis requires the original entered quantity and rate."), { statusCode: 400 });
    }
    const enteredQuantity = number(basis?.enteredQuantity ?? row.quantity ?? row.qty ?? row.Qty, `Item ${index + 1} quantity`);
    const factor = basis ? purchaseUnitFactor(row.unitId ?? row.unit, basis.basicUnit, row) : 1;
    if (basis && !["BASIC", "SELECTED"].includes(basis.rateBasis)) {
      throw Object.assign(new Error("Invalid purchase rate basis."), { statusCode: 400 });
    }
    const qty = number(enteredQuantity * factor, `Item ${index + 1} basic quantity`);
    const freeEntered = number(basis?.enteredFreeQuantity ?? row.free ?? row.Free ?? 0, `Item ${index + 1} free quantity`);
    const free = basis ? number(freeEntered * factor, `Item ${index + 1} basic free quantity`) : freeEntered;
    if (qty + free <= 0) throw new Error(`Item ${index + 1} quantity must be positive`);
    const mrp = number(row.mrp ?? row.MRP, `Item ${index + 1} MRP`);
    const rate = number(basis?.enteredRate ?? row.purRate ?? row.purchaseRate ?? row.PRate ?? row.pRate, `Item ${index + 1} Purchase Rate`);
    if (rate <= 0) throw new Error(`Item ${index + 1} Purchase Rate must be greater than zero`);
    const desktopImport = body._desktopImport === true;
    const submittedDesktopGross = desktopImport
      ? number(row.grossAmount ?? row.GrossAmount ?? 0, `Item ${index + 1} gross amount`)
      : 0;
    const desktopQuantity = desktopImport && String(row.unit ?? row.Unit ?? "").trim().toLowerCase() === "box"
      ? qty * (number(row.boxPack ?? row.BoxPack ?? 1, `Item ${index + 1} box pack`) || 1)
      : qty;
    const billedQuantity = basis?.rateBasis === "SELECTED" ? enteredQuantity : desktopQuantity;
    const gross = submittedDesktopGross > 0 ? roundMoney(submittedDesktopGross) : roundMoney(billedQuantity * rate);
    let taxable = gross;
    for (const key of ["disc1", "disc2", "disc3"]) {
      // Older generated desktop workbooks stored the BV discount amount in
      // `disc1`/`disc2`/`disc3`. Accept that shape so users can retry the same
      // file; newly generated files use the explicit *Amount fields instead.
      const amountValue = row[`${key}Amount`] ?? (desktopImport ? row[key] : undefined);
      if (desktopImport && amountValue !== undefined && amountValue !== null && amountValue !== "") {
        const discountAmount = roundMoney(number(amountValue, `${key} amount`));
        if (discountAmount > taxable) throw new Error(`${key} amount cannot exceed taxable amount`);
        taxable = roundMoney(taxable - discountAmount);
      } else {
        taxable = roundMoney(taxable - taxable * percent(row[key] || 0, `${key} percent`) / 100);
      }
    }
    const gst = roundMoney(taxable * percent(row.tax ?? row.gst ?? row.gstPercent ?? 0, `Item ${index + 1} GST`) / 100);
    const cgst = igstMode ? 0 : roundMoney(gst / 2), sgst = igstMode ? 0 : roundMoney(gst - cgst), igst = igstMode ? gst : 0, amount = roundMoney(taxable + gst);
    totals.mrp = roundMoney(totals.mrp + (qty + free) * mrp); totals.gross = roundMoney(totals.gross + gross); totals.taxable = roundMoney(totals.taxable + taxable); totals.cgst = roundMoney(totals.cgst + cgst); totals.sgst = roundMoney(totals.sgst + sgst); totals.igst = roundMoney(totals.igst + igst); totals.amount = roundMoney(totals.amount + amount);
    return {
      ...row,
      ...(basis ? {
        quantity: qty,
        purRate: basis.rateBasis === "SELECTED" ? rate / factor : rate,
        free,
        purchaseUnitBasis: {
          basicUnit: basis.basicUnit,
          enteredQuantity,
          enteredFreeQuantity: freeEntered,
          enteredRate: rate,
          rateBasis: basis.rateBasis,
          factor,
          basicQuantity: qty,
          freeBasicQuantity: free,
          basicRate: basis.rateBasis === "SELECTED" ? rate / factor : rate,
        },
      } : {}),
      grossAmount: gross, taxable, cgst, sgst, igst, amount,
    };
  });
  const di1 = number(body.diBc1 || 0, "DI/BC 1"), di2 = number(body.diBc2 || 0, "DI/BC 2"), di3 = number(body.diBc3 || 0, "DI/BC 3");
  const tcbAmount = roundMoney(totals.amount * percent(body.tcbPercent || 0, "TCB percent") / 100), qbtAmt = roundMoney(totals.amount - di1 - di2 + tcbAmount);
  const result = { items, mrpTotal: totals.mrp, grossAmount: totals.gross, taxableAmount: totals.taxable, cgstAmt: totals.cgst, sgstAmt: totals.sgst, igstAmt: totals.igst, tcbAmount, qbtAmt, netAmt: roundMoney(Math.max(0, qbtAmt - di3 + number(body.rounding || 0, "Rounding", true))) };
  // The Purchase form asks for a whole-rupee total. Other callers and imports keep
  // the rounding they send, and a bill already paid at its exact amount keeps it.
  if (body.autoRounding !== true || body._desktopImport === true) return result;
  const exact = roundMoney(qbtAmt - di3), rounding = wholeRupeeRounding(exact, body.rounding);
  const netAmt = roundMoney(Math.max(0, exact + rounding));
  return Number(paidAmount) > netAmt && Number(paidAmount) <= result.netAmt ? result : { ...result, rounding, netAmt };
};

export const validateFinancialEnvelope = (body, items, options = {}) => options.type === "purchase" ? calculatePurchaseFinancials(body, items, options) : calculateSalesFinancials(body, items, options);
