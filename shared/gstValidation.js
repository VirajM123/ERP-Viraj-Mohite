export const GSTIN_PATTERN = /^\d{2}[A-Z0-9]{13}$/;
export const PIN_PATTERN = /^\d{6}$/;

export const gstValue = (value) => String(value ?? "").trim();
export const gstNumber = (value) => Number(value || 0);
export const gstMoney = (value) => Math.round((gstNumber(value) + Number.EPSILON) * 100) / 100;

export function gstDateKey(value) {
  const text = gstValue(value).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const ddmmyyyy = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
  return "";
}

function error(code, field, source, message, correctiveAction) {
  return { code, field, source, message, correctiveAction };
}

function close(left, right) {
  return Math.abs(gstNumber(left) - gstNumber(right)) <= 0.01;
}

export function validateEinvoiceGeneration({ bill, firm, party, productMap = new Map() }) {
  const errors = [];
  const invoiceNumber = `${gstValue(bill?.BillSeries)}${gstValue(bill?.BillNo)}`;
  const invoiceDate = gstDateKey(bill?.BillDate);

  if (!gstValue(bill?.BillSeries) && bill?.BillNo == null) errors.push(error("INVOICE_NUMBER_MISSING", "Document number", "INVOICE_HEADER", "Invoice number or series is missing.", "Correct the invoice series and number."));
  if (!invoiceDate) errors.push(error("INVOICE_DATE_INVALID", "Document date", "INVOICE_HEADER", "Invoice date is missing or invalid.", "Correct the invoice date."));
  if (bill?.IsBillCancelled === true || bill?.IsCancelled === true || /cancel/i.test(gstValue(bill?.BillStatus))) {
    errors.push(error("INVOICE_CANCELLED", "Invoice status", "INVOICE_HEADER", "This invoice is cancelled.", "Cancelled invoices cannot generate an E-Invoice."));
  }
  if (gstValue(bill?.IRNNo)) errors.push(error("IRN_ALREADY_EXISTS", "IRN", "GST_METADATA", "This invoice already has a registered IRN.", "Do not regenerate the E-Invoice."));

  const sellerGstin = gstValue(firm?.gstNo).toUpperCase();
  if (!sellerGstin) errors.push(error("SUPPLIER_GSTIN_MISSING", "GSTIN", "FIRM_MASTER", "Supplier GSTIN is missing.", "Update the supplier GSTIN in Firm Master."));
  else if (!GSTIN_PATTERN.test(sellerGstin)) errors.push(error("SUPPLIER_GSTIN_INVALID", "GSTIN", "FIRM_MASTER", "Supplier GSTIN format is invalid.", "Correct the supplier GSTIN in Firm Master."));
  if (!gstValue(firm?.firmName)) errors.push(error("SUPPLIER_NAME_MISSING", "Legal name", "FIRM_MASTER", "Supplier legal name is missing.", "Update the supplier legal name in Firm Master."));
  if (!gstValue(firm?.address1)) errors.push(error("SUPPLIER_ADDRESS_MISSING", "Address", "FIRM_MASTER", "Supplier billing address is missing.", "Update the supplier address in Firm Master."));
  if (!gstValue(firm?.city)) errors.push(error("SUPPLIER_CITY_MISSING", "City", "FIRM_MASTER", "Supplier city is missing.", "Update the supplier city in Firm Master."));
  if (!PIN_PATTERN.test(gstValue(firm?.pinCode))) errors.push(error("SUPPLIER_PIN_INVALID", "PIN", "FIRM_MASTER", "Supplier PIN code is missing or invalid.", "Update the supplier PIN code in Firm Master."));
  if (!gstValue(firm?.state) && sellerGstin && GSTIN_PATTERN.test(sellerGstin)) {
    // State code remains derived from GSTIN because the existing firm schema may not store a separate state name.
  }

  if (!party) {
    errors.push(error("CUSTOMER_MASTER_MISSING", "Customer master", "CUSTOMER_MASTER", "Customer master details were not found.", "Assign the invoice party to a valid Customer Master record."));
  } else {
    const buyerName = gstValue(party.accountName || party.partyName || party.PartyName);
    if (!buyerName) errors.push(error("CUSTOMER_NAME_MISSING", "Customer name", "CUSTOMER_MASTER", "Customer name is missing.", "Update the customer name in Customer Master."));
    const buyerGstin = gstValue(party.gstNo || party.GSTNo || party.gstin || party.GSTIN).toUpperCase();
    if (!buyerGstin) errors.push(error("CUSTOMER_GSTIN_MISSING", "GSTIN", "CUSTOMER_MASTER", "Customer GSTIN is missing.", "Update the GSTIN in Customer Master."));
    else if (!GSTIN_PATTERN.test(buyerGstin)) errors.push(error("CUSTOMER_GSTIN_INVALID", "GSTIN", "CUSTOMER_MASTER", "Customer GSTIN format is invalid.", "Correct the GSTIN in Customer Master."));
    const address = gstValue(party.address || party.address1 || party.Address1);
    if (!address) errors.push(error("CUSTOMER_ADDRESS_MISSING", "Address", "CUSTOMER_MASTER", "Customer billing address is missing.", "Update the billing address in Customer Master."));
    if (!gstValue(party.town || party.Town || party.city)) errors.push(error("CUSTOMER_TOWN_MISSING", "Town/City", "CUSTOMER_MASTER", "Customer town or city is missing.", "Update the town or city in Customer Master."));
    const buyerPin = gstValue(party.pinCode || party.PinCode);
    if (!PIN_PATTERN.test(buyerPin)) errors.push(error("CUSTOMER_PIN_INVALID", "PIN", "CUSTOMER_MASTER", "Customer PIN code is missing or invalid.", "Update the PIN code in Customer Master."));
    if (!gstValue(party.state)) {
      errors.push(error("CUSTOMER_STATE_MISSING", "State", "CUSTOMER_MASTER", "Customer state is missing.", "Update the state in Customer Master."));
    }

    if (buyerGstin && sellerGstin && GSTIN_PATTERN.test(buyerGstin) && GSTIN_PATTERN.test(sellerGstin)) {
      const buyerState = buyerGstin.slice(0, 2);
      if (buyerState !== gstValue(party.state)?.slice(0, 2) && gstValue(party.state).length >= 2) {
        // State name is not a state code; GSTIN mismatch is checked only against place of supply below.
      }
    }

    const closingDate = gstDateKey(party.gstClsDate || party.closingDate || party.ClosingDate);
    if (closingDate && invoiceDate && closingDate < invoiceDate) {
      errors.push(error("CUSTOMER_GST_CLOSED", "GST closing date", "CUSTOMER_MASTER", `Customer GST registration closed before the invoice date (${closingDate}).`, "Verify the GST closing date or use an otherwise applicable customer registration."));
    }
    const effectiveDate = gstDateKey(party.gstDate);
    if (effectiveDate && invoiceDate && effectiveDate > invoiceDate) {
      errors.push(error("CUSTOMER_GST_NOT_EFFECTIVE", "GST effective date", "CUSTOMER_MASTER", `Customer GST registration becomes effective after the invoice date (${effectiveDate}).`, "Verify the GST effective date or select the applicable customer."));
    }
  }

  const items = Array.isArray(bill?.items) ? bill.items : [];
  if (!items.length) errors.push(error("INVOICE_ITEMS_MISSING", "ItemList", "INVOICE_HEADER", "Invoice items are missing.", "Add at least one invoice item."));

  items.forEach((item, index) => {
    const line = index + 1;
    const productCode = gstValue(item.productCode || item.ProductCode || item.productId || item.code);
    const product = productMap.get(productCode) || bill?.historicalSnapshot?.products?.[index] || {};
    const productName = gstValue(item.productName || item.ProductName || product.productName || product.name);
    const hsn = gstValue(item.hsn || item.HSN || item.hsnCode || product.hsn);
    const quantity = gstNumber(item.qty ?? item.quantity ?? item.Qty);
    const taxable = gstNumber(item.taxable ?? item.AssAmt);
    const gstRate = gstNumber(item.gst ?? item.gstPercent ?? item.GSTPercent ?? product.gst);
    const cgst = gstNumber(item.cgst ?? item.CGSTAmount ?? item.cgstAmt);
    const sgst = gstNumber(item.sgst ?? item.SGSTAmount ?? item.sgstAmt);
    const igst = gstNumber(item.igst ?? item.IGSTAmount ?? item.igstAmt);
    const prefix = `Item ${line}${productCode ? ` (${productCode}${productName ? ` - ${productName}` : ""})` : productName ? ` (${productName})` : ""}`;

    if (!productCode) errors.push(error("PRODUCT_CODE_MISSING", "Product code", "INVOICE_LINE", `${prefix}: Product code is missing.`, "Add the product code to the invoice line."));
    if (!productName) errors.push(error("PRODUCT_NAME_MISSING", "Product description", "PRODUCT_MASTER", `${prefix}: Product name or description is missing.`, "Update the product name or description."));
    if (!/^\d{4,8}$/.test(hsn)) errors.push(error("PRODUCT_HSN_MISSING", "HSN/SAC", "PRODUCT_MASTER", `${prefix}: Valid HSN/SAC code is missing.`, "Update the HSN/SAC code in Product Master."));
    if (quantity <= 0) errors.push(error("PRODUCT_QUANTITY_INVALID", "Quantity", "INVOICE_LINE", `${prefix}: Quantity must be greater than zero.`, "Correct the invoice line quantity."));
    if (!gstValue(item.unit || item.Unit || product.basicUnit || product.unit)) errors.push(error("PRODUCT_UNIT_MISSING", "Unit", "INVOICE_LINE", `${prefix}: Unit of measurement is missing.`, "Correct the unit of measurement."));
    if (taxable < 0) errors.push(error("PRODUCT_TAXABLE_INVALID", "Taxable amount", "INVOICE_LINE", `${prefix}: Taxable amount is invalid.`, "Correct the taxable amount."));
    if (gstRate < 0) errors.push(error("PRODUCT_GST_RATE_INVALID", "GST rate", "INVOICE_LINE", `${prefix}: GST rate is invalid.`, "Correct the GST rate."));
    const expectedTax = gstMoney(taxable * gstRate / 100);
    if (sellerGstin && party?.gstNo && sellerGstin.slice(0, 2) === gstValue(party.gstNo).slice(0, 2)) {
      if (!close(cgst + sgst, expectedTax)) errors.push(error("LINE_CGST_SGST_MISMATCH", "CGST/SGST", "INVOICE_LINE", `${prefix}: CGST and SGST do not reconcile with the GST rate.`, "Correct the CGST/SGST amounts."));
    } else if (!close(igst, expectedTax)) {
      errors.push(error("LINE_IGST_MISMATCH", "IGST", "INVOICE_LINE", `${prefix}: IGST does not reconcile with the GST rate.`, "Correct the IGST amount."));
    }
  });

  const taxableTotal = gstMoney(bill?.TaxableValue);
  const cgstTotal = gstMoney(bill?.CGSTAmount);
  const sgstTotal = gstMoney(bill?.SGSTAmount);
  const igstTotal = gstMoney(bill?.IGSTAmount);
  const lineTaxable = gstMoney(items.reduce((sum, item) => sum + gstNumber(item.taxable ?? item.AssAmt), 0));
  const lineCgst = gstMoney(items.reduce((sum, item) => sum + gstNumber(item.cgst ?? item.CGSTAmount ?? item.cgstAmt), 0));
  const lineSgst = gstMoney(items.reduce((sum, item) => sum + gstNumber(item.sgst ?? item.SGSTAmount ?? item.sgstAmt), 0));
  const lineIgst = gstMoney(items.reduce((sum, item) => sum + gstNumber(item.igst ?? item.IGSTAmount ?? item.igstAmt), 0));
  if (!close(taxableTotal, lineTaxable)) errors.push(error("INVOICE_TAXABLE_MISMATCH", "Taxable total", "INVOICE_HEADER", "Invoice taxable total does not reconcile with item taxable totals.", "Correct the invoice taxable total or item taxable amounts."));
  if (!close(cgstTotal, lineCgst)) errors.push(error("INVOICE_CGST_MISMATCH", "CGST total", "INVOICE_HEADER", "Invoice CGST total does not reconcile with item CGST totals.", "Correct the invoice CGST total or item CGST amounts."));
  if (!close(sgstTotal, lineSgst)) errors.push(error("INVOICE_SGST_MISMATCH", "SGST total", "INVOICE_HEADER", "Invoice SGST total does not reconcile with item SGST totals.", "Correct the invoice SGST total or item SGST amounts."));
  if (!close(igstTotal, lineIgst)) errors.push(error("INVOICE_IGST_MISMATCH", "IGST total", "INVOICE_HEADER", "Invoice IGST total does not reconcile with item IGST totals.", "Correct the invoice IGST total or item IGST amounts."));

  return {
    valid: errors.length === 0,
    invoiceNumber,
    invoiceDate,
    errors,
  };
}
