import { purchaseUnitFactor } from "./purchaseUnits.js";

export const isBoxLikeSalesUnit = (unit) => {
  const value = String(unit || "").toLowerCase();
  return value === "box" || value === "bag";
};

export const salesBillingHeaderError = ({ areaCode, salesmanCode, entryType, desktopImport = false }) => {
  const type = String(entryType || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (desktopImport || type === "COUNTER_SALES") return "";
  if (!String(areaCode || "").trim()) return "Select an area before saving the sales bill.";
  if (!String(salesmanCode || "").trim()) return "Select a salesman before saving the sales bill.";
  return "";
};
export const salesLineQuantities = (item, basis) => {
  const entered = Number(item.qty ?? item.quantity ?? item.Qty ?? 0);
  const free = Number(item.free ?? item.Free ?? item.freeQty ?? 0);
  const factor = purchaseUnitFactor(item.units ?? item.unit, basis.basicUnit, item);
  const basic = entered * factor;
  const freeBasic = free * factor;
  return { factor, basic, freeBasic, stock: basic + freeBasic, billed: basis.rateBasis === "SELECTED" ? entered : basic };
};
