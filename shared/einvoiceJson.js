export const number = (value) => Number(value || 0);
export const money = (value) => Math.round((number(value) + Number.EPSILON) * 100) / 100;
export const dateKey = (value) => {
  const raw = String(value || "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const match = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
};
export const displayDate = (value) => {
  const key = dateKey(value);
  return key ? `${key.slice(8)}/${key.slice(5, 7)}/${key.slice(0, 4)}` : "";
};
export const gstin = (value) => String(value || "").trim().toUpperCase();
export const pin = (value) => Number(String(value || "").trim());
export const missing = (value) => !String(value ?? "").trim();

export function buildEInvoiceJson(bill, firm, party) {
  if (!firm) throw new Error("Firm master details were not found for this invoice.");
  if (!party) throw new Error(`${bill.BillSeries || ""}${bill.BillNo ?? ""}: Customer master details were not found.`);
  const sellerGstin = gstin(firm?.gstNo);
  const buyerGstin = gstin(party?.gstNo);
  const date = displayDate(bill.BillDate);
  const no = `${bill.BillSeries || ""}${bill.BillNo ?? ""}`;
  const items = Array.isArray(bill.items) ? bill.items : [];
  const required = [
    [sellerGstin, "seller GSTIN"], [firm?.firmName, "seller name"], [firm?.address1, "seller address"],
    [firm?.city, "seller city"], [firm?.pinCode, "seller PIN"],
    [buyerGstin, "buyer GSTIN"], [party?.accountName, "buyer name"], [party?.address, "buyer address"],
    [party?.town, "buyer city"], [party?.pinCode, "buyer PIN"], [date, "bill date"], [no, "bill number"],
  ];
  const absent = required.filter(([value]) => missing(value)).map(([, label]) => label);
  if (!/^\d{2}[A-Z0-9]{13}$/.test(sellerGstin)) absent.push("valid seller GSTIN");
  if (!/^\d{2}[A-Z0-9]{13}$/.test(buyerGstin)) absent.push("valid buyer GSTIN");
  if (!/^\d{6}$/.test(String(firm?.pinCode || ""))) absent.push("valid seller PIN");
  if (!/^\d{6}$/.test(String(party?.pinCode || ""))) absent.push("valid buyer PIN");
  if (!items.length) absent.push("invoice items");
  items.forEach((item, index) => {
    const product = bill.historicalSnapshot?.products?.[index];
    if (missing(item.hsn || item.HSN || bill.historicalSnapshot?.products?.[index]?.hsn)) absent.push(`item ${index + 1} HSN`);
    if (number(item.qty ?? item.quantity ?? item.Qty) <= 0) absent.push(`item ${index + 1} quantity`);
    if (item.taxable == null || (item.gst ?? item.gstPercent ?? item.GSTPercent ?? product?.gstRate) == null || item.cgst == null || item.sgst == null || item.igst == null) absent.push(`item ${index + 1} tax values`);
    if (missing(item.productName || bill.historicalSnapshot?.products?.[index]?.name || item.product)) absent.push(`item ${index + 1} description`);
  });
  if (absent.length) throw new Error(`${no}: Missing or invalid ${[...new Set(absent)].join(", ")}.`);

  const itemList = items.map((item, index) => {
    const qty = number(item.qty ?? item.quantity ?? item.Qty);
    const freeQty = number(item.free ?? item.Free ?? item.freeQty ?? item.FreeQty);
    const taxable = money(item.taxable);
    const cgst = money(item.cgst);
    const sgst = money(item.sgst);
    const igst = money(item.igst);
    const product = bill.historicalSnapshot?.products?.[index];
    const gross = money(qty * number(item.rate ?? item.salesRate ?? item.SRate));
    const mapped = {
      SlNo: String(index + 1), PrdDesc: item.productName || product?.name || item.product || "",
      IsServc: "N", HsnCd: String(item.hsn || item.HSN || product?.hsn),
      Qty: qty, Unit: String(item.unit || product?.unit || "UNT").toUpperCase(),
      UnitPrice: money(item.rate ?? item.salesRate ?? item.SRate), TotAmt: gross,
      Discount: money(Math.max(0, gross - taxable)), PreTaxVal: 0, AssAmt: taxable,
      GstRt: number(item.gst ?? item.gstPercent ?? item.GSTPercent ?? product?.gstRate), IgstAmt: igst, CgstAmt: cgst, SgstAmt: sgst,
      CesRt: 0, CesAmt: 0, CesNonAdvlAmt: 0, StateCesRt: 0, StateCesAmt: 0,
      StateCesNonAdvlAmt: 0, OthChrg: 0, TotItemVal: money(item.amount || taxable + cgst + sgst + igst),
    };
    if (freeQty > 0) mapped.FreeQty = freeQty;
    return mapped;
  });
  const stateCode = (value) => gstin(value).slice(0, 2);
  const sellerState = stateCode(sellerGstin);
  const buyerState = stateCode(buyerGstin);
  const discount = money(number(bill.GrossAmount) - number(bill.TaxableValue));
  const otherCharge = money(bill.AddLessAmount);
  const rounding = money(number(bill.NetAmount) - number(bill.TaxableValue) - number(bill.IGSTAmount) - number(bill.CGSTAmount) - number(bill.SGSTAmount) - otherCharge + discount);
  const sellerTradeName = firm.tradeName || firm.TrdNm || firm.firmName;
  const buyerTradeName = party.tradeName || party.TrdNm || party.accountName;
  const buyerAddress2 = party.add2 || party.address2 || null;
  return {
    Version: "1.1",
    TranDtls: { TaxSch: "GST", SupTyp: buyerGstin ? "B2B" : "B2C", IgstOnIntra: sellerState !== buyerState ? "Y" : "N", RegRev: null, EcmGstin: null },
    DocDtls: { Typ: "INV", No: no, Dt: date },
    SellerDtls: { Gstin: sellerGstin, LglNm: firm.legalName || firm.firmName, TrdNm: sellerTradeName, Addr1: firm.address1, Addr2: firm.address2 || null, Loc: firm.city, Pin: pin(firm.pinCode), Stcd: sellerState, Ph: firm.phoneNo || firm.mobileNo || null, Em: firm.email || null },
    BuyerDtls: { Gstin: buyerGstin, LglNm: party.accountName, TrdNm: buyerTradeName, Pos: buyerState, Addr1: party.address, Addr2: buyerAddress2, Loc: party.town, Pin: pin(party.pinCode), Stcd: buyerState, Ph: party.phoneNo || party.mobileNo || null, Em: party.emailId || null },
    ValDtls: { AssVal: money(bill.TaxableValue), IgstVal: money(bill.IGSTAmount), CgstVal: money(bill.CGSTAmount), SgstVal: money(bill.SGSTAmount), CesVal: 0, StCesVal: 0, Discount: Math.max(0, discount), OthChrg: otherCharge, RndOffAmt: rounding, TotInvVal: money(bill.NetAmount) },
    ItemList: itemList,
  };
}
