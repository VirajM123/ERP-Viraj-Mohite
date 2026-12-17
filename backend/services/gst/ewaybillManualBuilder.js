export class EWayBillManualSchemaBlockedError extends Error {
  constructor() {
    super("Official E-Way Bill manual JSON schema is unavailable. No invented E-Way Bill JSON was generated.");
    this.code = "DOCUMENT_SCHEMA_BLOCKED";
  }
}

const gstinPattern = /^\d{2}[A-Z0-9]{11}[A-Z0-9]{2}$/;
const pinPattern = /^\d{6}$/;
const datePattern = /^\d{2}\/\d{2}\/\d{4}$/;
const number = (value) => Number(value || 0);
const money = (value) => Math.round((number(value) + Number.EPSILON) * 100) / 100;

export function validateManualEWayBillInput({ bill, firm, party, transport = {} }) {
  const errors = [];
  const gstin = (value) => String(value || "").trim().toUpperCase();
  const pin = (value) => String(value || "").trim();
  const sellerGstin = gstin(firm?.gstNo);
  const buyerGstin = gstin(party?.gstNo);
  if (!gstinPattern.test(sellerGstin)) errors.push("Valid seller GSTIN is required.");
  if (!gstinPattern.test(buyerGstin)) errors.push("Valid buyer GSTIN is required.");
  if (!bill?.BillSeries && bill?.BillNo == null) errors.push("Invoice identity is required.");
  if (!datePattern.test(String(bill?.BillDate || ""))) errors.push("Invoice date must use dd/mm/yyyy.");
  if (!pinPattern.test(pin(firm?.pinCode))) errors.push("Valid seller PIN code is required.");
  if (!pinPattern.test(pin(party?.pinCode))) errors.push("Valid buyer PIN code is required.");

  const supplyType = String(transport.supplyType || "O").toUpperCase();
  if (!["O", "I"].includes(supplyType)) errors.push("Supply type must be O or I.");
  const subSupplyType = Number(transport.subSupplyType || 1);
  if (!Number.isInteger(subSupplyType) || subSupplyType < 1 || subSupplyType > 12) errors.push("Invalid sub-supply type.");
  const docType = String(transport.docType || "INV").toUpperCase();
  if (!["INV", "CHL", "BIL", "BOE", "OTH"].includes(docType)) errors.push("Invalid document type.");
  const mapping = {
    "O:1": ["INV", "BIL"], "O:3": ["INV", "BIL"], "O:4": ["CHL"],
    "O:9": ["INV", "BIL", "CHL"], "O:11": ["CHL", "OTH"], "O:5": ["CHL"],
    "O:12": ["CHL"], "O:10": ["CHL"], "O:8": ["CHL", "OTH"],
    "I:1": ["INV", "BIL"], "I:2": ["BOE"], "I:9": ["BOE", "INV", "BIL", "CHL"],
    "I:6": ["CHL"], "I:7": ["CHL"], "I:12": ["CHL"], "I:5": ["CHL"], "I:8": ["CHL", "OTH"],
  };
  if (!mapping[`${supplyType}:${subSupplyType}`]?.includes(docType)) {
    errors.push("Document type is not valid for the selected supply and sub-supply type.");
  }
  const transType = Number(transport.transType || 1);
  if (![1, 2, 3, 4].includes(transType)) errors.push("Invalid transaction type.");

  const docDate = displayDate(bill?.BillDate);
  if (!docDate) errors.push("Invoice date must use dd/mm/yyyy.");
  else {
    const [day, month, year] = docDate.split("/").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const today = new Date();
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const ageDays = Math.floor((todayUtc - date.getTime()) / 86400000);
    if (ageDays < 0 || ageDays > 180) errors.push("Document date must be within 180 days and not in the future.");
  }

  const transMode = Number(transport.transMode || 0);
  if (![1, 2, 3, 4, 5, 6].includes(transMode)) errors.push("Transportation mode is required.");
  const distance = Number(transport.transDistance || 0);
  if (!Number.isFinite(distance) || distance < 1 || distance > 4000) errors.push("Distance must be between 1 and 4000 km.");

  const vehicleNo = String(transport.vehicleNo || "").trim().toUpperCase();
  const transporterId = String(transport.transporterId || "").trim().toUpperCase();
  const transDocNo = String(transport.transDocNo || "").trim();
  const transDocDate = String(transport.transDocDate || "").trim();
  if (transMode === 1) {
    if (!vehicleNo && !transporterId) errors.push("Road transport requires a vehicle number or transporter ID.");
    if (vehicleNo) {
      if (!/^(?:[A-Z]{2}[0-9]{1,2}[A-Z]{0,2}[0-9]{4}|DF[A-Z0-9]{6}|(?:TM|BP|NP)[A-Z0-9]{7,})$/.test(vehicleNo)) errors.push("Vehicle number format is invalid.");
      if (!["R", "O"].includes(String(transport.vehicleType || "R").toUpperCase())) errors.push("Vehicle type must be R or O.");
    }
  } else if (![2, 3, 4, 5, 6].includes(transMode)) {
    errors.push("Invalid transportation mode.");
  } else if (!transDocNo || !datePattern.test(transDocDate)) {
    errors.push("Transport document number and dd/mm/yyyy document date are required for non-road transport.");
  }

  const items = Array.isArray(bill?.items) ? bill.items : [];
  if (!items.length) errors.push("Invoice items are required.");
  items.forEach((item, index) => {
    const hsn = String(item.hsn || item.HSN || bill.historicalSnapshot?.products?.[index]?.hsn || "").trim();
    if (!/^\d{4,8}$/.test(hsn)) errors.push(`Item ${index + 1}: Valid HSN code is required.`);
    if (number(item.qty ?? item.quantity ?? item.Qty) <= 0) errors.push(`Item ${index + 1}: Quantity must be greater than zero.`);
    if (item.taxable == null) errors.push(`Item ${index + 1}: Taxable amount is required.`);
  });
  return { valid: errors.length === 0, errors };
}

export function buildManualEWayBillJson({ bill, firm, party, transport = {} }) {
  const validation = validateManualEWayBillInput({ bill, firm, party, transport });
  if (!validation.valid) throw new Error(`E-Way Bill validation failed: ${validation.errors.join(" ")}`);
  const gstin = (value) => String(value || "").trim().toUpperCase();
  const sellerGstin = gstin(firm.gstNo);
  const buyerGstin = gstin(party.gstin || party.gstNo);
  const items = Array.isArray(bill.items) ? bill.items : [];
  const transMode = Number(transport.transMode);
  const docDate = displayDate(bill.BillDate);

  const itemList = items.map((item, index) => {
    const product = bill.historicalSnapshot?.products?.[index];
    return {
      itemNo: index + 1,
      productName: String(item.productName || product?.name || item.product || "").slice(0, 100),
      productDesc: String(item.productDesc || item.productName || product?.name || item.product || "").slice(0, 100),
      hsnCode: String(item.hsn || item.HSN || product?.hsn || ""),
      quantity: number(item.qty ?? item.quantity ?? item.Qty),
      qtyUnit: String(item.unit || product?.unit || "UNT").slice(0, 3).toUpperCase(),
      taxableAmount: money(item.taxable),
      sgstRate: number(item.gst != null ? number(item.gst) / 2 : item.sgstRate),
      cgstRate: number(item.gst != null ? number(item.gst) / 2 : item.cgstRate),
      igstRate: number(item.igstRate ?? (number(bill.IGSTAmount) > 0 ? item.gst : 0)),
      cessRate: number(item.cessRate || 0),
      cessNonAdvol: money(item.cessNonAdvol || 0),
    };
  });

  const road = transMode === 1;
  return {
    version: "1.0.1118",
    billLists: [{
      userGstin: sellerGstin,
      supplyType: String(transport.supplyType || "O").toUpperCase(),
      subSupplyType: Number(transport.subSupplyType || 1),
      subSupplyDesc: String(transport.subSupplyDesc || "").slice(0, 100),
      docType: String(transport.docType || "INV").toUpperCase(),
      docNo: `${bill.BillSeries || ""}${bill.BillNo ?? ""}`,
      docDate,
      transType: Number(transport.transType || 1),
      fromGstin: sellerGstin,
      fromTrdName: String(firm.firmName || "").slice(0, 100),
      fromAddr1: String(firm.address1 || "").slice(0, 120),
      fromAddr2: String(firm.address2 || "").slice(0, 120),
      fromPlace: String(firm.city || "").slice(0, 50),
      actualFromStateCode: Number(sellerGstin.slice(0, 2)),
      fromPincode: Number(firm.pinCode),
      fromStateCode: Number(sellerGstin.slice(0, 2)),
      toGstin: buyerGstin,
      toTrdName: String(party.accountName || "").slice(0, 100),
      toAddr1: String(party.address || "").slice(0, 120),
      toAddr2: String(party.add2 || "").slice(0, 120),
      toPlace: String(party.town || "").slice(0, 50),
      toPincode: Number(party.pinCode),
      actualToStateCode: Number(buyerGstin.slice(0, 2)),
      toStateCode: Number(buyerGstin.slice(0, 2)),
      totalValue: money(number(bill.TaxableValue) + number(bill.CGSTAmount) + number(bill.SGSTAmount) + number(bill.IGSTAmount) + number(bill.CessAmount || bill.CessValue || 0)),
      cgstValue: money(number(bill.CGSTAmount)),
      sgstValue: money(number(bill.SGSTAmount)),
      igstValue: money(number(bill.IGSTAmount)),
      cessValue: money(number(bill.CessAmount || bill.CessValue || 0)),
      TotNonAdvolVal: 0,
      OthValue: money(number(bill.AddLessAmount || 0)),
      totInvValue: money(number(bill.NetAmount)),
      transMode,
      transDistance: Number(transport.transDistance),
      transporterName: String(transport.transporterName || "").slice(0, 100),
      transporterId: String(transport.transporterId || ""),
      transDocNo: road ? "" : String(transport.transDocNo || "").slice(0, 15),
      transDocDate: road ? "" : String(transport.transDocDate || ""),
      vehicleNo: road ? String(transport.vehicleNo || "").slice(0, 15).toUpperCase() : "",
      vehicleType: road ? String(transport.vehicleType || "R").toUpperCase() : "",
      mainHsnCode: String(items[0]?.hsn || items[0]?.HSN || bill.historicalSnapshot?.products?.[0]?.hsn || ""),
      itemList,
    }],
  };
}

function displayDate(value) {
  const raw = String(value || "").slice(0, 10);
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) return raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw.slice(8)}${"/"}${raw.slice(5, 7)}${"/"}${raw.slice(0, 4)}`;
  return "";
}
