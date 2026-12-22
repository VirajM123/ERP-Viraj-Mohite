import express from "express";
import mongoose from "mongoose";
import crypto from "node:crypto";
import { nextDocumentNumber } from "./counters.js";
import { businessDateIST, financialYearFor } from "./businessDate.js";
import { purchaseUnitFactor } from "../shared/purchaseUnits.js";
import { isPurchaseOrderExpired } from "../shared/purchaseOrderExpiry.js";

const clean = value => String(value ?? "").trim();
const number = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const poCollection = () => mongoose.connection.collection("T_PurchaseOrder");
const allocationCollection = () => mongoose.connection.collection("T_PurchaseOrderAllocation");
const saveOperationCollection = () => mongoose.connection.collection("T_PurchaseOrderSaveOperation");
const numberClaimCollection = () => mongoose.connection.collection("T_PurchaseOrderNumberClaim");
const operationKey = (req, id) => JSON.stringify([req.auth.distributorId, req.auth.firmId, id]);
const validOperationId = value => typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

const tenantScope = (req, extra = {}) => ({
  distributorId: req.auth.distributorId,
  firmId: req.auth.firmId,
  ...extra,
});

const purchaseOrderConversionEnabled = () => {
  const setting = String(process.env.PURCHASE_ORDER_CONVERSION_ENABLED ?? "").trim().toLowerCase();
  return ["true", "1", "on", "yes", "enabled"].includes(setting);
};

const badRequest = message => Object.assign(new Error(message), { statusCode: 400 });
const purchaseOrderExpiredMessage = "This Purchase Order has expired based on its Expected Delivery date and is no longer available for conversion.";
const missingMrpMessage = "No valid MRP is configured for this product. Please configure its MRP through the authorized master-data workflow before continuing.";
const invalidMrpMessage = "Select a valid MRP configured for this product before continuing.";
const normalizeIdentity = value => clean(value).toUpperCase();
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const finiteConfiguredNumber = (...values) => {
  for (const value of values) {
    if (value === undefined || value === null || (typeof value === "string" && !value.trim())) continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};
const configuredMrps = (product, batches) => [...new Set([
  finiteConfiguredNumber(product.MRP),
  finiteConfiguredNumber(product.mrp),
  ...batches.map(batch => finiteConfiguredNumber(batch.MRP, batch.mrp)),
].filter(value => value !== null && value > 0).map(value => Number(value.toFixed(6))))].sort((a, b) => a - b);
const validOptionalDate = (value, label) => {
  const date = clean(value);
  if (!date) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)) ||
      new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) {
    throw badRequest(`${label} must be a valid date.`);
  }
  return date;
};
const quantity = (value, label, { optional = false, positive = false } = {}) => {
  if (optional && (value === undefined || value === null || value === "")) return 0;
  if (typeof value === "boolean" || value === undefined || value === null || String(value).trim() === "") throw badRequest(`${label} is required.`);
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0 || (positive && result <= 0) || !Number.isFinite(result * 1e8)) throw badRequest(`${label} must be a valid non-negative number.`);
  return result;
};
const closeEnough = (a, b) => Math.abs(a - b) <= 0.000001;
const remainingPaid = line => Math.max(0, number(line.orderedBasicQuantity ?? line.orderedQuantity) - number(line.convertedPaidQuantity ?? line.convertedQuantity));
const remainingFree = line => Math.max(0, number(line.freeBasicQuantity ?? line.freeQuantity) - number(line.convertedFreeQuantity));
const purchaseBasicAmounts = (item, line) => {
  const basicUnit = clean(line.basicUnit || line.unit).toUpperCase();
  const factor = purchaseUnitFactor(item.unitId || item.unit || basicUnit, basicUnit, line);
  const basis = item.purchaseUnitBasis;
  if (basis?.basicQuantity !== undefined) {
    const paid = quantity(basis.basicQuantity, "Purchase paid basic quantity", { optional: true });
    const free = quantity(basis.freeBasicQuantity, "Purchase free basic quantity", { optional: true });
    if (!closeEnough(paid, quantity(basis.enteredQuantity, "Purchase entered paid quantity", { optional: true }) * factor) ||
        !closeEnough(free, quantity(basis.enteredFreeQuantity, "Purchase entered free quantity", { optional: true }) * factor)) {
      throw badRequest("Purchase packing does not match the approved Purchase Order.");
    }
    return { paid, free };
  }
  return {
    paid: quantity(item.quantity ?? item.qty ?? item.Qty, "Purchase paid quantity", { optional: true }) * factor,
    free: quantity(item.free ?? item.Free, "Purchase free quantity", { optional: true }) * factor,
  };
};

export const authorizeLinkedPurchaseOrderConversion = (securityRouter) => (req, res, next) => {
  if (!clean(req.body?.poId)) return next();
  if (clean(req.body?.distributorId) !== clean(req.auth?.distributorId) ||
      clean(req.body?.firmId) !== clean(req.auth?.firmId)) {
    return res.status(403).json({ success: false, message: "Purchase Order conversion must use the authenticated distributor and firm." });
  }
  return securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_CONVERT", "add")(req, res, next);
};

export const authorizeLinkedPurchaseOrderMutation = async (req, res, next) => {
  const purchaseId = clean(req.params?.id);
  if (!mongoose.Types.ObjectId.isValid(purchaseId)) return next();
  try {
    const purchase = await mongoose.connection.collection("T_Pur_Header").findOne({
      _id: new mongoose.Types.ObjectId(purchaseId),
      distributorId: clean(req.auth?.distributorId),
      firmId: clean(req.auth?.firmId),
    });
    if (!purchase) return res.status(404).json({ success: false, message: "Purchase not found." });
    const requestedPoId = clean(req.body?.poId);
    const requestedGrnId = clean(req.body?.grnId);
    if (!purchase.poId && requestedPoId) {
      return res.status(409).json({ success: false, message: "An existing Purchase cannot be linked to a new Purchase Order." });
    }
    if (!purchase.grnId && requestedGrnId) {
      return res.status(409).json({ success: false, message: "An existing Purchase cannot be linked to a new GRN." });
    }
    if (!purchase.poId && !purchase.grnId) return next();
    if (clean(req.body?.distributorId) !== clean(req.auth?.distributorId) ||
        clean(req.body?.firmId) !== clean(req.auth?.firmId) ||
        (requestedPoId && requestedPoId !== clean(purchase.poId)) ||
        (requestedGrnId && requestedGrnId !== clean(purchase.grnId))) {
      return res.status(403).json({ success: false, message: "Linked Purchase mutations must use the authenticated tenant and recorded Purchase Order and GRN." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

const calculateEstimatedAmount = line => {
  const gross = number(line.orderedQuantity) * number(line.purchaseRate);
  const discounted = gross * (1 - number(line.discountPercent) / 100);
  return Math.round((discounted * (1 + number(line.gstRate) / 100) + Number.EPSILON) * 100) / 100;
};

const normalizeLine = (line, index) => {
  const orderedQuantity = quantity(line.orderedQuantity ?? line.quantity ?? line.qty, `Product line ${index + 1} ordered quantity`, { positive: true });
  const freeQuantity = quantity(line.freeQuantity ?? line.freeQty ?? line.free, `Product line ${index + 1} free quantity`, { optional: true });
  const purchaseRate = quantity(line.purchaseRate ?? line.purRate ?? line.rate, `Product line ${index + 1} purchase rate`);
  const discountPercent = quantity(line.discountPercent ?? line.discount, `Product line ${index + 1} discount`, { optional: true });
  const gstRate = quantity(line.gstRate ?? line.gst, `Product line ${index + 1} GST`, { optional: true });
  const mrp = quantity(line.mrp, `Product line ${index + 1} MRP`, { optional: true });
  const productId = clean(line.productId);
  const batchId = clean(line.batchId);
  if (!clean(line.productCode) || orderedQuantity <= 0 || freeQuantity < 0 || purchaseRate < 0) {
    throw badRequest(`Product line ${index + 1} requires a product code, positive ordered quantity and a valid purchase rate.`);
  }
  if ((productId && !mongoose.Types.ObjectId.isValid(productId)) ||
      (batchId && !mongoose.Types.ObjectId.isValid(batchId))) {
    throw badRequest(`Product line ${index + 1} has an invalid product or batch reference.`);
  }
  const mfgDate = validOptionalDate(line.mfgDate, `Product line ${index + 1} manufacturing date`);
  const expiryDate = validOptionalDate(line.expiryDate, `Product line ${index + 1} expiry date`);
  if (mfgDate && expiryDate && mfgDate > expiryDate) {
    throw badRequest(`Product line ${index + 1} expiry date cannot be before its manufacturing date.`);
  }
  if (discountPercent < 0 || discountPercent > 100 || gstRate < 0 || gstRate > 100) {
    throw badRequest(`Product line ${index + 1} has an invalid discount or GST rate.`);
  }
  return {
    poLineId: new mongoose.Types.ObjectId().toString(),
    productId,
    productCode: clean(line.productCode),
    productName: clean(line.productName),
    batchNo: clean(line.batchNo),
    batchId,
    batchReferenceOnly: Boolean(clean(line.batchNo) && clean(line.batchNo) !== "."),
    mfgDate,
    expiryDate,
    unit: clean(line.unit) || "PCS",
    pack: clean(line.pack),
    mrp,
    orderedQuantity,
    freeQuantity,
    purchaseRate,
    discountPercent,
    gstRate,
    estimatedAmount: 0,
    convertedQuantity: 0,
    convertedPaidQuantity: 0,
    convertedFreeQuantity: 0,
  };
};

const deriveFulfillment = (lines) => {
  const converted = lines.reduce((sum, line) => sum + number(line.convertedPaidQuantity ?? line.convertedQuantity) + number(line.convertedFreeQuantity), 0);
  if (converted <= 0) return "Not Purchased";
  if (lines.every(line => remainingPaid(line) <= 0.000001 && remainingFree(line) <= 0.000001)) return "Fully Purchased";
  return "Partially Purchased";
};

async function validateProducts(lines, company, req, session, godownCode, applyDerivedFields = true) {
  const db = mongoose.connection;
  const nameCount = company.companyName
    ? await db.collection("Mas_Company").countDocuments({
      ...tenantScope(req),
      isActive: { $ne: false },
      companyName: company.companyName,
    }, { session })
    : 0;
  const companyValues = new Set([
    clean(company.companyCode),
    String(company._id || ""),
    ...(nameCount === 1 ? [clean(company.companyName)] : []),
  ].map(normalizeIdentity).filter(Boolean));
  for (const line of lines) {
    const productFilter = line.productId
      ? { _id: new mongoose.Types.ObjectId(line.productId) }
      : { $or: [{ productCode: line.productCode }, { ProdCode: line.productCode }] };
    const productMatches = await db.collection("Mas_Product").find(
      { ...tenantScope(req), isActive: { $ne: false }, active: { $ne: false }, ...productFilter },
      { session },
    ).limit(2).toArray();
    if (productMatches.length !== 1) throw badRequest(`Invalid, inactive or ambiguous product: ${line.productCode}.`);
    const product = productMatches[0];
    const canonicalProductCode = clean(product.productCode || product.ProdCode);
    if (!canonicalProductCode || canonicalProductCode !== line.productCode) {
      throw badRequest(`Product identity does not match product code ${line.productCode}.`);
    }
    if (line.productId && String(product._id) !== line.productId) {
      throw badRequest(`Product identity does not match product code ${line.productCode}.`);
    }
    const productCompanyValues = [
      product.companyCode,
      product.CompanyCode,
      product.companyName,
      product.CompanyName,
      product.companyId,
      product.company,
    ].map(clean).filter(Boolean).map(value => value.toLowerCase());
    if (!productCompanyValues.length || productCompanyValues.every(value => !companyValues.has(value.toUpperCase()))) {
      throw badRequest(`Product ${line.productCode} does not belong to the selected company.`);
    }

    const basicUnit = clean(product.basicUnit || product.DefaultUnit).toUpperCase();
    if (!basicUnit) throw badRequest(`Product ${line.productCode} has no basic unit.`);
    const selectedUnit = clean(line.unit || basicUnit).toUpperCase();
    const productBatches = await db.collection("Mas_Stock").find({
      ...tenantScope(req),
      GDCode: clean(godownCode),
      $or: [
        { ProdCode: canonicalProductCode },
        { productCode: canonicalProductCode },
        { prodCode: canonicalProductCode },
      ],
    }, { session }).project({
      Batch: 1, batchNo: 1, BatchNo: 1, MRP: 1, mrp: 1,
      PRate: 1, purchaseRate: 1, BoxPack: 1, InBoxPack: 1, MfgDt: 1, ExpDt: 1, _id: 1,
    }).limit(2000).toArray();
    const mrpOptions = configuredMrps(product, productBatches);
    if (!mrpOptions.length) throw badRequest(missingMrpMessage);
    if (!(Number.isFinite(Number(line.mrp)) && Number(line.mrp) > 0)) throw badRequest(invalidMrpMessage);
    const mrp = Number(line.mrp);
    if (!mrpOptions.some(value => closeEnough(value, mrp))) {
      throw badRequest(`MRP ${line.mrp} is not configured for product ${line.productCode}.`);
    }
    let existingBatch = null;
    if (line.batchId) {
      existingBatch = productBatches.find(batch => String(batch._id) === line.batchId) || null;
      if (!existingBatch) throw badRequest(`The selected batch does not belong to product ${line.productCode} and godown ${godownCode}.`);
    } else if (line.batchNo) {
      const batchIdentity = normalizeIdentity(line.batchNo);
      const sameBatch = productBatches.filter(batch =>
        normalizeIdentity(batch.Batch || batch.batchNo || batch.BatchNo || ".") === batchIdentity
      );
      existingBatch = sameBatch.find(batch => closeEnough(number(batch.MRP ?? batch.mrp), mrp)) || null;
      if (sameBatch.length && !existingBatch) {
        throw badRequest(`MRP does not match batch ${line.batchNo} for product ${line.productCode}.`);
      }
    }
    if (existingBatch && !closeEnough(number(existingBatch.MRP ?? existingBatch.mrp), mrp)) {
      throw badRequest(`MRP does not match the selected batch for product ${line.productCode}.`);
    }
    const packing = {
      boxPack: existingBatch?.BoxPack ?? product.boxPack ?? product.BoxPack,
      inboxPack: existingBatch?.InBoxPack ?? product.inboxPack ?? product.InBoxPack,
      weight: product.weight ?? product.Weight,
    };
    const factor = purchaseUnitFactor(selectedUnit, basicUnit, packing);
    if (line.pack && number(line.pack) !== number(packing.boxPack)) throw badRequest(`Product ${line.productCode} packing does not match Product Master.`);
    const lineMfgDate = existingBatch?.MfgDt || existingBatch?.mfgDate || line.mfgDate;
    const lineExpiryDate = existingBatch?.ExpDt || existingBatch?.expDate || line.expiryDate;
    if (lineMfgDate && lineExpiryDate) {
      const mfgDate = validOptionalDate(lineMfgDate, `Product ${line.productCode} manufacturing date`);
      const expiryDate = validOptionalDate(lineExpiryDate, `Product ${line.productCode} expiry date`);
      if (mfgDate && expiryDate && mfgDate > expiryDate) {
        throw badRequest(`Product ${line.productCode} expiry date cannot be before its manufacturing date.`);
      }
    }
    if (applyDerivedFields) {
      Object.assign(line, {
        productId: String(product._id),
        productName: clean(product.productName || product.ProdName),
        batchId: existingBatch ? String(existingBatch._id) : "",
        mfgDate: clean(lineMfgDate),
        expiryDate: clean(lineExpiryDate),
        unit: selectedUnit,
        basicUnit,
        boxPack: number(packing.boxPack) || 1,
        inboxPack: number(packing.inboxPack) || 1,
        weight: number(packing.weight),
        unitFactor: factor,
        orderedBasicQuantity: line.orderedQuantity * factor,
        freeBasicQuantity: line.freeQuantity * factor,
        pack: String(number(packing.boxPack) || 1),
        ...(product.gst !== undefined ? { gstRate: number(product.gst) } : {}),
      });
    }
  }
}

export async function validatePurchaseOrderMasterData(po, req, session) {
  const company = await mongoose.connection.collection("Mas_Company").findOne({
    ...tenantScope(req),
    isActive: { $ne: false },
    companyCode: clean(po.companyCode),
  }, { session });
  if (!company) throw badRequest("The Purchase Order company is no longer available.");
  const lines = (po.lines || []).map(line => ({ ...line }));
  await validateProducts(lines, company, req, session, po.godownCode, false);
  return true;
}

const companyProductFilter = async (company, req, session) => {
  const nameCount = company.companyName
    ? await mongoose.connection.collection("Mas_Company").countDocuments({
      ...tenantScope(req),
      isActive: { $ne: false },
      companyName: company.companyName,
    }, { session })
    : 0;
  const companyIds = [clean(company.companyCode), String(company._id || "")].filter(Boolean);
  const companyIdValues = [
    ...companyIds,
    ...(mongoose.Types.ObjectId.isValid(String(company._id || "")) ? [new mongoose.Types.ObjectId(String(company._id))] : []),
    ...(nameCount === 1 && company.companyName ? [clean(company.companyName)] : []),
  ];
  const aliases = [
    { companyId: { $in: companyIdValues } },
    { companyCode: { $in: companyIds } },
    { CompanyCode: { $in: companyIds } },
  ];
  if (nameCount === 1 && company.companyName) {
    const exactName = new RegExp(`^${escapeRegex(clean(company.companyName))}$`, "i");
    aliases.push({ companyName: exactName }, { CompanyName: exactName });
  }
  return { $or: aliases };
};

export async function allocatePurchaseOrder({
  req, session, purchaseId, purchaseItems, poId, poRevision, poLineAllocations,
  existingLinkedPurchaseMaintenance = false,
  grnLinkedPurchaseValidated = false,
}) {
  if (!purchaseOrderConversionEnabled() && !existingLinkedPurchaseMaintenance && !grnLinkedPurchaseValidated) {
    throw Object.assign(new Error("Purchase Order conversion is disabled."), { statusCode: 409 });
  }
  if (!mongoose.Types.ObjectId.isValid(clean(poId))) throw badRequest("Invalid Purchase Order reference.");
  const revision = number(poRevision);
  if (revision <= 0) throw badRequest("A valid Purchase Order revision is required.");

  const po = await poCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(poId) }), { session });
  if (!po) throw Object.assign(new Error("Purchase Order not found."), { statusCode: 404 });
  if (!existingLinkedPurchaseMaintenance && !grnLinkedPurchaseValidated) {
    await validatePurchaseOrderMasterData(po, req, session);
  }
  if (!existingLinkedPurchaseMaintenance && !grnLinkedPurchaseValidated &&
      isPurchaseOrderExpired(po.expectedDeliveryDate, businessDateIST())) {
    throw Object.assign(new Error(purchaseOrderExpiredMessage), { statusCode: 409 });
  }
  if (po.approvalStatus !== "Approved") throw Object.assign(new Error("Only approved Purchase Orders can be converted."), { statusCode: 409 });
  if (["Closed", "Cancelled", "Fully Purchased"].includes(po.fulfillmentStatus)) {
    throw Object.assign(new Error("This Purchase Order is no longer available for conversion."), { statusCode: 409 });
  }
  if (number(po.revision) !== revision) throw Object.assign(new Error("The Purchase Order changed. Reload the conversion draft."), { statusCode: 409 });
  if (!po.allocationVersion && (po.lines || []).some(line => number(line.freeQuantity) > 0)) {
    throw Object.assign(new Error("This historical Purchase Order has ambiguous free-quantity allocations and needs reconciliation before conversion."), { statusCode: 409 });
  }
  if (clean(req.body.supplierCode) !== clean(po.supplierCode) ||
      ![clean(po.companyCode), clean(po.companyName)].includes(clean(req.body.company)) ||
      clean(req.body.gdCode) !== clean(po.godownCode)) {
    throw badRequest("Purchase supplier, company and godown must match the Purchase Order.");
  }

  const allocations = Array.isArray(poLineAllocations) ? poLineAllocations : [];
  if (!allocations.length) throw badRequest("Purchase Order line allocations are required.");

  const seen = new Set();
  const allocationRows = [];
  const allocatedByProduct = new Map();
  for (const allocation of allocations) {
    const poLineId = clean(allocation.poLineId);
    const paidBasicQuantity = quantity(allocation.paidBasicQuantity ?? allocation.quantity, "PO paid allocation", { optional: true });
    const freeBasicQuantity = quantity(allocation.freeBasicQuantity, "PO free allocation", { optional: true });
    if (!poLineId || paidBasicQuantity + freeBasicQuantity <= 0) throw badRequest("Every PO allocation requires a line reference and positive quantity.");
    if (seen.has(poLineId)) throw badRequest("Duplicate Purchase Order line allocation.");
    seen.add(poLineId);
    const line = (po.lines || []).find(item => item.poLineId === poLineId);
    if (!line) throw badRequest("A selected Purchase Order line is invalid.");
    if (paidBasicQuantity > remainingPaid(line) + 0.000001 || freeBasicQuantity > remainingFree(line) + 0.000001) {
      throw Object.assign(new Error(`Purchase quantity exceeds the remaining paid or free quantity for ${line.productCode}.`), { statusCode: 409 });
    }
    allocationRows.push({ poLineId, productCode: line.productCode, quantity: paidBasicQuantity, paidBasicQuantity, freeBasicQuantity });
    const total = allocatedByProduct.get(line.productCode) || { paid: 0, free: 0 };
    total.paid += paidBasicQuantity;
    total.free += freeBasicQuantity;
    allocatedByProduct.set(line.productCode, total);
  }

  const purchasedByProduct = new Map();
  const purchasedByLine = new Map();
  for (const item of Array.isArray(purchaseItems) ? purchaseItems : []) {
    const productCode = clean(item.productCode || item.code || item.productId);
    const line = (po.lines || []).find(candidate => candidate.poLineId === clean(item.poLineId)) ||
      (po.lines || []).find(candidate => candidate.productCode === productCode);
    if (!line || line.productCode !== productCode) throw badRequest("Purchase product does not match a Purchase Order line.");
    const { paid, free } = purchaseBasicAmounts(item, line);
    if (paid + free <= 0) throw badRequest("Every Purchase item linked to a Purchase Order requires a positive quantity.");
    const total = purchasedByProduct.get(productCode) || { paid: 0, free: 0 };
    total.paid += paid;
    total.free += free;
    purchasedByProduct.set(productCode, total);
    if (item.poLineId) {
      const lineTotal = purchasedByLine.get(line.poLineId) || { paid: 0, free: 0 };
      lineTotal.paid += paid; lineTotal.free += free;
      purchasedByLine.set(line.poLineId, lineTotal);
    }
  }
  if (purchasedByProduct.size !== allocatedByProduct.size ||
      [...purchasedByProduct].some(([code, totals]) => !closeEnough(totals.paid, allocatedByProduct.get(code)?.paid ?? -1) || !closeEnough(totals.free, allocatedByProduct.get(code)?.free ?? -1))) {
    throw badRequest("Purchase paid and free quantities must exactly match their Purchase Order allocations.");
  }
  if (purchasedByLine.size && (purchasedByLine.size !== allocationRows.length || allocationRows.some(row =>
    !closeEnough(purchasedByLine.get(row.poLineId)?.paid ?? -1, row.paidBasicQuantity) ||
    !closeEnough(purchasedByLine.get(row.poLineId)?.free ?? -1, row.freeBasicQuantity)
  ))) throw badRequest("Purchase line quantities must match the selected Purchase Order lines.");
  if (await allocationCollection().findOne({
    distributorId: req.auth.distributorId,
    firmId: req.auth.firmId,
    purchaseId: new mongoose.Types.ObjectId(String(purchaseId)),
    status: "ACTIVE",
  }, { session })) {
    throw Object.assign(new Error("This Purchase already has an active Purchase Order allocation."), { statusCode: 409 });
  }

  for (const allocation of allocationRows) {
    const lineIndex = (po.lines || []).findIndex(item => item.poLineId === allocation.poLineId);
    const line = po.lines[lineIndex];
    const currentPaid = number(line.convertedPaidQuantity ?? line.convertedQuantity);
    const currentFree = number(line.convertedFreeQuantity);
    const result = await poCollection().updateOne(
      tenantScope(req, {
        _id: po._id,
        revision,
        approvalStatus: "Approved",
        [`lines.${lineIndex}.convertedQuantity`]: currentPaid,
        [`lines.${lineIndex}.convertedFreeQuantity`]: line.convertedFreeQuantity === undefined ? { $exists: false } : currentFree,
      }),
      { $inc: {
        [`lines.${lineIndex}.convertedQuantity`]: allocation.paidBasicQuantity,
        ...(line.convertedPaidQuantity !== undefined ? { [`lines.${lineIndex}.convertedPaidQuantity`]: allocation.paidBasicQuantity } : {}),
        ...(line.convertedFreeQuantity !== undefined ? { [`lines.${lineIndex}.convertedFreeQuantity`]: allocation.freeBasicQuantity } : {}),
      }, $set: { modifiedAt: new Date() } },
      { session },
    );
    if (result.modifiedCount !== 1) throw Object.assign(new Error("Purchase Order quantity changed concurrently. Reload and retry."), { statusCode: 409 });
  }

  await allocationCollection().insertMany(allocationRows.map(allocation => ({
    distributorId: req.auth.distributorId,
    firmId: req.auth.firmId,
    poId: po._id,
    poRevision: revision,
    poLineId: allocation.poLineId,
    purchaseId: new mongoose.Types.ObjectId(String(purchaseId)),
    productCode: allocation.productCode,
    quantity: allocation.quantity,
    paidBasicQuantity: allocation.paidBasicQuantity,
    freeBasicQuantity: allocation.freeBasicQuantity,
    status: "ACTIVE",
    createdAt: new Date(),
  })), { session, ordered: true });

  const updated = await poCollection().findOne(tenantScope(req, { _id: po._id }), { session });
  const fulfillmentUpdate = await poCollection().updateOne(
    tenantScope(req, { _id: po._id }),
    { $set: { fulfillmentStatus: deriveFulfillment(updated.lines || []), modifiedAt: new Date() } },
    { session },
  );
  if (fulfillmentUpdate.matchedCount !== 1) {
    throw Object.assign(new Error("Purchase Order fulfillment could not be updated."), { statusCode: 409 });
  }
}

export async function releasePurchaseOrderAllocation({ req, session, purchaseId }) {
  const purchaseObjectId = new mongoose.Types.ObjectId(String(purchaseId));
  const tenant = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
  const allocations = await allocationCollection().find({
    ...tenant, purchaseId: purchaseObjectId, status: "ACTIVE",
  }, { session }).toArray();
  if (!allocations.length) return null;

  const po = await poCollection().findOne(tenantScope(req, { _id: allocations[0].poId }), { session });
  if (!po || po.approvalStatus !== "Approved" || po.fulfillmentStatus === "Cancelled") {
    throw Object.assign(new Error("The linked Purchase Order is unavailable for allocation reconciliation."), { statusCode: 409 });
  }
  for (const allocation of allocations) {
    if (!allocation.poId.equals(po._id)) throw Object.assign(new Error("Purchase allocation records reference multiple Purchase Orders."), { statusCode: 409 });
    const lineIndex = (po.lines || []).findIndex(line => line.poLineId === allocation.poLineId);
    if (lineIndex < 0) throw Object.assign(new Error("A linked Purchase Order line is missing."), { statusCode: 409 });
    const line = po.lines[lineIndex];
    const currentQuantity = number(line.convertedQuantity);
    const paid = number(allocation.paidBasicQuantity ?? allocation.quantity);
    const free = number(allocation.freeBasicQuantity);
    if (currentQuantity + 0.000001 < paid || number(line.convertedFreeQuantity) + 0.000001 < free) {
      throw Object.assign(new Error("Purchase Order allocated quantity is inconsistent."), { statusCode: 409 });
    }
    const update = await poCollection().updateOne(
      tenantScope(req, {
        _id: po._id,
        revision: po.revision,
        [`lines.${lineIndex}.convertedQuantity`]: currentQuantity,
      }),
      { $inc: {
        [`lines.${lineIndex}.convertedQuantity`]: -paid,
        ...(line.convertedPaidQuantity !== undefined ? { [`lines.${lineIndex}.convertedPaidQuantity`]: -paid } : {}),
        ...(line.convertedFreeQuantity !== undefined ? { [`lines.${lineIndex}.convertedFreeQuantity`]: -free } : {}),
      } },
      { session },
    );
    if (update.modifiedCount !== 1) throw Object.assign(new Error("Purchase Order changed while reversing its allocation."), { statusCode: 409 });
    const reversed = await allocationCollection().updateOne(
      { ...tenant, _id: allocation._id, status: "ACTIVE" },
      { $set: { status: "REVERSED", reversedAt: new Date() } },
      { session },
    );
    if (reversed.modifiedCount !== 1) throw Object.assign(new Error("Purchase allocation was already reversed."), { statusCode: 409 });
    line.convertedQuantity = currentQuantity - paid;
    if (line.convertedPaidQuantity !== undefined) line.convertedPaidQuantity -= paid;
    if (line.convertedFreeQuantity !== undefined) line.convertedFreeQuantity -= free;
  }

  if (!["Closed", "Cancelled"].includes(po.fulfillmentStatus)) {
    const result = await poCollection().updateOne(
      tenantScope(req, { _id: po._id, revision: po.revision }),
      { $set: { fulfillmentStatus: deriveFulfillment(po.lines || []), modifiedAt: new Date() } },
      { session },
    );
    if (result.matchedCount !== 1) throw Object.assign(new Error("Purchase Order fulfillment could not be reconciled."), { statusCode: 409 });
  }
  return po;
}

export async function replacePurchaseOrderAllocation({
  req, session, purchaseId, poId, poRevision, purchaseItems,
}) {
  const purchaseObjectId = new mongoose.Types.ObjectId(String(purchaseId));
  const persistedPurchase = await mongoose.connection.collection("T_Pur_Header").findOne(
    tenantScope(req, { _id: purchaseObjectId }),
    { session, projection: { poId: 1 } },
  );
  if (!persistedPurchase?.poId) {
    throw Object.assign(new Error("The existing Purchase has no recorded Purchase Order link to maintain."), { statusCode: 409 });
  }
  const previous = await allocationCollection().find({
    distributorId: req.auth.distributorId,
    firmId: req.auth.firmId,
    purchaseId: purchaseObjectId,
    status: "ACTIVE",
  }, { session }).toArray();
  if (!previous.length) {
    throw Object.assign(new Error("The linked Purchase has no active Purchase Order allocation to revise."), { statusCode: 409 });
  }
  const linkedPoId = String(previous[0].poId);
  if (String(persistedPurchase.poId) !== linkedPoId ||
      previous.some(allocation => String(allocation.poId) !== linkedPoId) ||
      (poId && String(poId) !== linkedPoId)) {
    throw Object.assign(new Error("The Purchase Order link cannot be changed while editing a Purchase."), { statusCode: 409 });
  }

  await releasePurchaseOrderAllocation({ req, session, purchaseId });
  const po = await poCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(linkedPoId) }), { session });
  if (!po) throw Object.assign(new Error("Purchase Order not found."), { statusCode: 404 });

  const oldLineOrder = new Map(previous.map((allocation, index) => [allocation.poLineId, index]));
  const totals = new Map();
  for (const item of Array.isArray(purchaseItems) ? purchaseItems : []) {
    const productCode = clean(item.productCode || item.code || item.productId);
    const line = (po.lines || []).find(candidate => candidate.poLineId === clean(item.poLineId)) || (po.lines || []).find(candidate => candidate.productCode === productCode);
    if (!line || !productCode) throw badRequest("Every linked Purchase item requires a matching product.");
    const { paid, free } = purchaseBasicAmounts(item, line);
    if (paid + free <= 0) throw badRequest("Every linked Purchase item requires a positive quantity.");
    const current = totals.get(productCode) || { paid: 0, free: 0 };
    current.paid += paid; current.free += free;
    totals.set(productCode, current);
  }

  const allocations = [];
  for (const [productCode, total] of totals) {
    const lines = (po.lines || [])
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.productCode === productCode)
      .sort((left, right) =>
        (oldLineOrder.get(left.line.poLineId) ?? Number.MAX_SAFE_INTEGER) -
        (oldLineOrder.get(right.line.poLineId) ?? Number.MAX_SAFE_INTEGER));
    let remaining = { ...total };
    for (const { line } of lines) {
      const paidBasicQuantity = Math.min(remainingPaid(line), remaining.paid);
      const freeBasicQuantity = Math.min(remainingFree(line), remaining.free);
      if (paidBasicQuantity + freeBasicQuantity > 0) allocations.push({ poLineId: line.poLineId, paidBasicQuantity, freeBasicQuantity });
      remaining.paid -= paidBasicQuantity;
      remaining.free -= freeBasicQuantity;
      if (remaining.paid <= 0.000001 && remaining.free <= 0.000001) break;
    }
    if (remaining.paid > 0.000001 || remaining.free > 0.000001) {
      throw Object.assign(new Error(`Edited Purchase quantity exceeds remaining PO quantity for ${productCode}.`), { statusCode: 409 });
    }
  }
  if (!allocations.length) throw badRequest("Linked Purchase items are required.");
  await allocatePurchaseOrder({
    req, session, purchaseId, purchaseItems, poId: linkedPoId, poRevision: number(po.revision), poLineAllocations: allocations,
    existingLinkedPurchaseMaintenance: true,
  });
}

export default function createPurchaseOrdersRouter(securityRouter) {
  const router = express.Router();

  router.get("/purchase-orders/lookups", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    try {
      const scope = { distributorId: req.auth.distributorId, firmId: req.auth.firmId, isActive: { $ne: false } };
      const companyFilter = clean(req.query.companyCode) ? { companyCode: clean(req.query.companyCode) } : {};
      const supplierFilter = clean(req.query.supplierCode) ? { accountCode: clean(req.query.supplierCode) } : {};
      const godownFilter = clean(req.query.godownCode) ? { godownCode: clean(req.query.godownCode) } : {};
      const db = mongoose.connection;
      const [suppliers, companies, godowns] = await Promise.all([
        db.collection("Mas_OtherAccount").find({ ...scope, ...supplierFilter, accountGroup: /^SUNDRY CREDITORS$/i }).project({ accountCode: 1, accountName: 1, accountGroup: 1, invType: 1 }).limit(500).toArray(),
        db.collection("Mas_Company").find({ ...scope, ...companyFilter }).project({ _id: 1, companyCode: 1, companyName: 1 }).limit(500).toArray(),
        db.collection("Mas_Godown").find({ ...scope, ...godownFilter }).project({ godownCode: 1, godownName: 1 }).limit(500).toArray(),
      ]);
      res.json({ success: true, suppliers, companies, godowns, products: [], batches: [] });
    } catch (error) {
      res.status(500).json({ success: false, message: "Unable to load Purchase Order masters." });
    }
  });

  router.get("/purchase-orders/product-lookup", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    try {
      const companyValue = clean(req.query.companyCode);
      const supplierCode = clean(req.query.supplierCode);
      const godownCode = clean(req.query.godownCode);
      const search = clean(req.query.q).slice(0, 100);
      if (!companyValue || !supplierCode || !godownCode) {
        return res.status(400).json({ success: false, message: "Select a Supplier, Company and Godown before searching products." });
      }
      if (search.length < 2) {
        return res.status(400).json({ success: false, message: "Enter at least two characters to search products." });
      }
      const db = mongoose.connection;
      const scope = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
      const companySelector = mongoose.Types.ObjectId.isValid(companyValue)
        ? { $or: [{ companyCode: companyValue }, { _id: new mongoose.Types.ObjectId(companyValue) }] }
        : { companyCode: companyValue };
      const [company, supplier, godown] = await Promise.all([
        db.collection("Mas_Company").findOne({ ...scope, isActive: { $ne: false }, ...companySelector }),
        db.collection("Mas_OtherAccount").findOne({
          ...scope, accountCode: supplierCode, accountGroup: /^SUNDRY CREDITORS$/i, isActive: { $ne: false },
        }),
        db.collection("Mas_Godown").findOne({ ...scope, godownCode, isActive: { $ne: false } }),
      ]);
      if (!company) return res.status(400).json({ success: false, message: "Select a valid active Company." });
      if (!supplier) return res.status(400).json({ success: false, message: "Select a valid active Supplier." });
      if (!godown) return res.status(400).json({ success: false, message: "Select a valid active Godown." });

      const companyFilter = await companyProductFilter(company, req);
      const pattern = new RegExp(escapeRegex(search), "i");
      const products = await db.collection("Mas_Product").find({
        ...scope,
        isActive: true,
        active: { $ne: false },
        $and: [
          companyFilter,
          { $or: [
            { productCode: pattern }, { ProdCode: pattern },
            { productName: pattern }, { ProdName: pattern },
          ] },
        ],
      }).project({
        productCode: 1, ProdCode: 1, productName: 1, ProdName: 1,
        companyId: 1, companyCode: 1, CompanyCode: 1, companyName: 1, CompanyName: 1,
        basicUnit: 1, DefaultUnit: 1, defaultUnit: 1, boxPack: 1, BoxPack: 1,
        inboxPack: 1, InBoxPack: 1, mrp: 1, MRP: 1,
        purchaseRate: 1, PurchaseRate: 1, purRate: 1, PurRate: 1, pRate: 1, PRate: 1, Rate_Per_Unit: 1,
        hsn: 1, gst: 1, GST: 1,
      }).sort({ productName: 1, ProdName: 1, _id: 1 }).limit(50).toArray();
      if (!products.length) return res.json({ success: true, products: [] });

      const productCodes = products.map(product => clean(product.productCode || product.ProdCode)).filter(Boolean);
      const stockRows = await db.collection("Mas_Stock").find({
        ...scope,
        GDCode: godownCode,
        $or: [
          { ProdCode: { $in: productCodes } },
          { productCode: { $in: productCodes } },
          { prodCode: { $in: productCodes } },
        ],
      }).project({
        ProdCode: 1, productCode: 1, prodCode: 1, Batch: 1, batchNo: 1, BatchNo: 1,
        MRP: 1, mrp: 1, PRate: 1, pRate: 1, purchaseRate: 1, SRate: 1,
        MfgDt: 1, mfgDate: 1, ExpDt: 1, expDate: 1, Qty: 1, qty: 1,
        BoxPack: 1, boxPack: 1, InBoxPack: 1, inboxPack: 1, GDCode: 1,
      }).sort({ Batch: 1, MRP: 1 }).limit(3000).toArray();
      const batchesByProduct = new Map();
      for (const batch of stockRows) {
        const code = clean(batch.ProdCode || batch.productCode || batch.prodCode);
        const rows = batchesByProduct.get(code) || [];
        rows.push(batch);
        batchesByProduct.set(code, rows);
      }
      const normalizedProducts = products.map(product => {
        const productCode = clean(product.productCode || product.ProdCode);
        const productName = clean(product.productName || product.ProdName);
        const productRate = finiteConfiguredNumber(
          product.purchaseRate, product.PurchaseRate, product.purRate, product.PurRate,
          product.pRate, product.PRate, product.Rate_Per_Unit,
        );
        const batchOptions = (batchesByProduct.get(productCode) || [])
          .map(batch => {
            const mrp = finiteConfiguredNumber(batch.MRP, batch.mrp);
            if (mrp === null || mrp <= 0) return null;
            return {
              _id: String(batch._id),
              batchId: String(batch._id),
              batchNo: clean(batch.Batch || batch.batchNo || batch.BatchNo || "."),
              mrp,
              mfgDate: batch.MfgDt || batch.mfgDate || "",
              expiryDate: batch.ExpDt || batch.expDate || "",
              stockQty: finiteConfiguredNumber(batch.Qty, batch.qty) ?? 0,
              salesRate: finiteConfiguredNumber(batch.SRate) ,
              purchaseRate: finiteConfiguredNumber(batch.PRate, batch.pRate, batch.purchaseRate) ?? productRate,
              boxPack: finiteConfiguredNumber(batch.BoxPack, batch.boxPack, product.boxPack, product.BoxPack),
              inboxPack: finiteConfiguredNumber(batch.InBoxPack, batch.inboxPack, product.inboxPack, product.InBoxPack),
              godownCode: clean(batch.GDCode || godownCode),
            };
          }).filter(Boolean);
        return {
          _id: String(product._id),
          productId: String(product._id),
          productCode,
          productName,
          companyCode: clean(company.companyCode),
          basicUnit: clean(product.basicUnit || product.DefaultUnit || product.defaultUnit),
          defaultUnit: clean(product.defaultUnit || product.DefaultUnit || product.basicUnit),
          boxPack: finiteConfiguredNumber(product.boxPack, product.BoxPack),
          inboxPack: finiteConfiguredNumber(product.inboxPack, product.InBoxPack),
          hsn: clean(product.hsn),
          gst: finiteConfiguredNumber(product.gst, product.GST),
          purchaseRate: productRate,
          mrpOptions: configuredMrps(product, stockRows.filter(batch =>
            clean(batch.ProdCode || batch.productCode || batch.prodCode) === productCode
          )),
          batchOptions,
        };
      });
      res.json({ success: true, products: normalizedProducts });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message || "Unable to search authorized Purchase Order products." });
    }
  });

  router.get("/purchase-orders", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    try {
      const page = Math.min(1000, Math.max(1, Number(req.query.page || 1)));
      const limit = Math.min(100, Math.max(10, Number(req.query.limit || 10)));
      const scope = tenantScope(req);
      if (clean(req.query.approvalStatus)) scope.approvalStatus = clean(req.query.approvalStatus);
      if (clean(req.query.fulfillmentStatus)) scope.fulfillmentStatus = clean(req.query.fulfillmentStatus);
      if (clean(req.query.supplierCode)) scope.supplierCode = clean(req.query.supplierCode);
      if (clean(req.query.companyCode)) scope.companyCode = clean(req.query.companyCode);
      if (clean(req.query.godownCode)) scope.godownCode = clean(req.query.godownCode);
      if (clean(req.query.fromDate) || clean(req.query.toDate)) {
        scope.poDate = {};
        if (clean(req.query.fromDate)) scope.poDate.$gte = clean(req.query.fromDate);
        if (clean(req.query.toDate)) scope.poDate.$lte = clean(req.query.toDate);
      }
      const search = clean(req.query.search);
      if (search) {
        scope.$or = [
          { poNumber: { $regex: search, $options: "i" } },
          { poSeries: { $regex: search, $options: "i" } },
          { supplierName: { $regex: search, $options: "i" } },
          { supplierReference: { $regex: search, $options: "i" } },
        ];
      }
      const collection = poCollection();
      const [records, total] = await Promise.all([
        collection.find(scope).sort({ poDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
        collection.countDocuments(scope),
      ]);
      res.json({ success: true, records, pagination: { page, limit, totalRecords: total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
    } catch (error) {
      res.status(500).json({ success: false, message: "Unable to load Purchase Orders." });
    }
  });

  router.post("/purchase-orders", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_ADD", "add"), async (req, res) => {
    const operationId = clean(req.get("Idempotency-Key"));
    if (operationId && !validOperationId(operationId)) return res.status(400).json({ success: false, outcome: "rejected", message: "Invalid Purchase Order operation ID." });
    const key = operationId && operationKey(req, operationId);
    const payloadHash = key && crypto.createHash("sha256").update(JSON.stringify(req.body ?? null)).digest("hex");
    const session = await mongoose.startSession();
    try {
      let createdRecord;
      let duplicate = false;
      await session.withTransaction(async () => {
        if (key) {
          const previous = await saveOperationCollection().findOne({ _id: key }, { session });
          if (previous) {
            if (previous.payloadHash !== payloadHash) throw Object.assign(new Error("This Purchase Order operation ID was used with different data."), { statusCode: 409 });
            createdRecord = await poCollection().findOne(tenantScope(req, { _id: previous.poId }), { session });
            if (!createdRecord) throw new Error("Committed Purchase Order is missing.");
            duplicate = true;
            return;
          }
        }
        const lines = (Array.isArray(req.body.lines) ? req.body.lines : []).map(normalizeLine);
        if (!lines.length) throw badRequest("At least one Purchase Order line is required.");
        const supplierCode = clean(req.body.supplierCode);
        if (!supplierCode) throw badRequest("Supplier is required.");
        const scope = tenantScope(req);
        const db = mongoose.connection;
        const supplier = await db.collection("Mas_OtherAccount").findOne(
          { ...scope, accountCode: supplierCode, accountGroup: /^SUNDRY CREDITORS$/i, isActive: { $ne: false } },
          { session },
        );
        const company = await db.collection("Mas_Company").findOne(
          { ...scope, isActive: { $ne: false }, $or: [{ companyCode: clean(req.body.companyCode) }, { companyName: clean(req.body.companyCode) }] },
          { session },
        );
        const godown = await db.collection("Mas_Godown").findOne(
          { ...scope, isActive: { $ne: false }, godownCode: clean(req.body.godownCode) },
          { session },
        );
        if (!supplier) throw badRequest("Invalid supplier.");
        if (!company) throw badRequest("Invalid company.");
        if (!godown) throw badRequest("Invalid godown.");
        await validateProducts(lines, company, req, session, godown.godownCode);
        for (const line of lines) line.estimatedAmount = calculateEstimatedAmount(line);

        const poSeries = clean(req.body.poSeries) || "PO";
        const poDate = clean(req.body.poDate);
        const poNumber = await nextDocumentNumber({ distributorId: req.auth.distributorId, firmId: req.auth.firmId, documentType: "PURCHASE_ORDER", series: poSeries, documentDate: poDate, session });
        const financialYear = financialYearFor(poDate);
        const historicalMatches = await poCollection().find({ ...scope, poSeries, poNumber }).project({ poDate: 1 }).toArray();
        if (historicalMatches.some(row => financialYearFor(row.poDate) === financialYear)) throw Object.assign(new Error("Purchase Order number already exists in this financial year."), { statusCode: 409 });
        await numberClaimCollection().insertOne({ _id: JSON.stringify([scope.distributorId, scope.firmId, financialYear, poSeries, poNumber]), poNumber, poSeries, financialYear, ...scope }, { session });
        const record = {
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          poSeries,
          poNumber,
          financialYear,
          poDate,
          supplierCode,
          supplierName: supplier.accountName,
          supplierId: supplier._id,
          companyCode: company.companyCode,
          companyName: company.companyName,
          godownCode: godown.godownCode,
          godownName: godown.godownName,
          expectedDeliveryDate: clean(req.body.expectedDeliveryDate),
          supplierReference: clean(req.body.supplierReference),
          narration: clean(req.body.narration),
          approvalStatus: "Draft",
          fulfillmentStatus: "Not Purchased",
          allocationVersion: 2,
          revision: 1,
          lines,
          createdBy: req.auth.userId,
          modifiedBy: req.auth.userId,
          createdAt: new Date(),
          modifiedAt: new Date(),
        };
        const result = await poCollection().insertOne(record, { session });
        record._id = result.insertedId;
        if (key) await saveOperationCollection().insertOne({ _id: key, ...scope, operationId, payloadHash, poId: record._id, createdAt: new Date() }, { session });
        createdRecord = record;
      });
      res.status(duplicate ? 200 : 201).json({ success: true, record: createdRecord, duplicate });
    } catch (error) {
      if (key && error.code === 11000) {
        const previous = await saveOperationCollection().findOne({ _id: key });
        if (previous?.payloadHash === payloadHash) {
          const record = await poCollection().findOne(tenantScope(req, { _id: previous.poId }));
          if (record) return res.status(200).json({ success: true, record, duplicate: true });
        }
      }
      res.status(error.statusCode || 500).json({ success: false, message: error.message || "Unable to create Purchase Order." });
    } finally {
      await session.endSession();
    }
  });

  router.get("/purchase-orders/save-status/:operationId", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    if (!validOperationId(req.params.operationId)) return res.status(400).json({ success: false, message: "Invalid Purchase Order operation ID." });
    const operation = await saveOperationCollection().findOne({ _id: operationKey(req, req.params.operationId) });
    if (!operation) return res.json({ success: true, committed: false });
    const record = await poCollection().findOne(tenantScope(req, { _id: operation.poId }));
    if (!record) return res.status(500).json({ success: false, message: "Committed Purchase Order is missing." });
    return res.json({ success: true, committed: true, payloadHash: operation.payloadHash, record });
  });

  router.get("/purchase-orders/:id", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ success: false, message: "Invalid Purchase Order ID." });
    const record = await poCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }));
    if (!record) return res.status(404).json({ success: false, message: "Purchase Order not found." });
    res.json({ success: true, record });
  });

  const purchaseOrderOutput = async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid Purchase Order ID." });
    }
    const scope = tenantScope(req);
    const record = await poCollection().findOne({
      ...scope,
      _id: new mongoose.Types.ObjectId(req.params.id),
    });
    if (!record) return res.status(404).json({ success: false, message: "Purchase Order not found." });
    const firm = await mongoose.connection.collection("Mas_Register").findOne(
      scope,
      { projection: { firmName: 1, firmCode: 1 } },
    );
    res.set("Cache-Control", "private, no-store").json({
      success: true,
      record,
      firmName: clean(firm?.firmName || firm?.firmCode || req.auth.firmId),
    });
  };

  router.get(
    "/purchase-orders/:id/print-data",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_PRINT", "print"),
    purchaseOrderOutput,
  );
  router.get(
    "/purchase-orders/:id/export-data",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_EXPORT", "export"),
    purchaseOrderOutput,
  );

  router.put("/purchase-orders/:id", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_EDIT", "edit"), async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ success: false, message: "Invalid Purchase Order ID." });
    const session = await mongoose.startSession();
    try {
      let updatedRecord;
      await session.withTransaction(async () => {
        const scope = tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) });
        const current = await poCollection().findOne(scope, { session });
        if (!current) throw Object.assign(new Error("Purchase Order not found."), { statusCode: 404 });
        if (!["Draft", "Rejected"].includes(current.approvalStatus)) {
          throw Object.assign(new Error("Only Draft or Rejected Purchase Orders can be revised."), { statusCode: 409 });
        }
        const lines = (Array.isArray(req.body.lines) ? req.body.lines : []).map(normalizeLine);
        if (!lines.length) throw badRequest("At least one Purchase Order line is required.");
        const converted = (current.lines || []).reduce((sum, line) => sum + number(line.convertedQuantity), 0);
        if (converted > 0) throw Object.assign(new Error("A partially purchased Purchase Order cannot be changed here. Cancellation and allocation reconciliation require a separate authorized workflow."), { statusCode: 409 });
        const company = await mongoose.connection.collection("Mas_Company").findOne({
          ...tenantScope(req),
          isActive: { $ne: false },
          $or: [{ companyCode: current.companyCode }, { companyName: current.companyName }],
        }, { session });
        if (!company) throw badRequest("The Purchase Order company is no longer available.");
        await validateProducts(lines, company, req, session, current.godownCode);
        for (const line of lines) line.estimatedAmount = calculateEstimatedAmount(line);
        const result = await poCollection().findOneAndUpdate(
          { ...scope, revision: current.revision, approvalStatus: current.approvalStatus },
          { $set: {
            poDate: clean(req.body.poDate) || current.poDate,
            expectedDeliveryDate: clean(req.body.expectedDeliveryDate),
            supplierReference: clean(req.body.supplierReference),
            narration: clean(req.body.narration),
            lines,
            approvalStatus: "Draft",
            fulfillmentStatus: "Not Purchased",
            revision: number(current.revision) + 1,
            modifiedBy: req.auth.userId,
            modifiedAt: new Date(),
          } },
          { returnDocument: "after", session },
        );
        updatedRecord = result?.value ?? result;
        if (!updatedRecord) throw Object.assign(new Error("Purchase Order changed concurrently. Reload and retry."), { statusCode: 409 });
      });
      res.json({ success: true, record: updatedRecord });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message || "Unable to revise Purchase Order." });
    } finally {
      await session.endSession();
    }
  });

  const actionPermissions = {
    submit: ["PURCHASE_ORDER_SUBMIT", "edit"],
    approve: ["PURCHASE_ORDER_APPROVE", "edit"],
    reject: ["PURCHASE_ORDER_REJECT", "edit"],
    cancel: ["PURCHASE_ORDER_CANCEL", "delete"],
    close: ["PURCHASE_ORDER_CLOSE", "edit"],
  };
  const action = (name) => {
    const [operation, permission] = actionPermissions[name];
    return router.post(
      `/purchase-orders/:id/${name}`,
      securityRouter.authorizeRequest("VOUCHERS", operation, permission),
      async (req, res) => {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ success: false, message: "Invalid Purchase Order ID." });
        const session = await mongoose.startSession();
        try {
          let updatedRecord;
          await session.withTransaction(async () => {
            const scope = tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) });
            const current = await poCollection().findOne(scope, { session });
            if (!current) throw Object.assign(new Error("Purchase Order not found."), { statusCode: 404 });

            const transitions = {
              submit: current.approvalStatus === "Draft" || current.approvalStatus === "Rejected",
              approve: current.approvalStatus === "Pending Approval",
              reject: current.approvalStatus === "Pending Approval",
              cancel: !["Cancelled", "Closed"].includes(current.fulfillmentStatus) && current.approvalStatus !== "Cancelled",
              close: current.approvalStatus === "Approved" && !["Closed", "Cancelled"].includes(current.fulfillmentStatus),
            };
            const actionLabels = { submit: "submitted", approve: "approved", reject: "rejected", cancel: "cancelled", close: "closed" };
            if (!transitions[name]) {
              throw Object.assign(new Error(`Purchase Order cannot be ${actionLabels[name]} from its current state.`), { statusCode: 409 });
            }
            if (name === "cancel") {
              const converted = (current.lines || []).some(line => number(line.convertedQuantity) > 0);
              const activeAllocation = await allocationCollection().findOne(
                { distributorId: req.auth.distributorId, firmId: req.auth.firmId, poId: current._id, status: "ACTIVE" },
                { session, projection: { _id: 1 } },
              );
              if (converted || activeAllocation) throw Object.assign(new Error("A Purchase Order with converted quantities cannot be cancelled."), { statusCode: 409 });
            }
            if (name === "submit" || name === "approve") {
              const company = await mongoose.connection.collection("Mas_Company").findOne({
                ...tenantScope(req),
                isActive: { $ne: false },
                companyCode: clean(current.companyCode),
              }, { session });
              if (!company) throw badRequest("The Purchase Order company is no longer available.");
              await validateProducts(
                (current.lines || []).map(line => ({ ...line })),
                company,
                req,
                session,
                current.godownCode,
                false,
              );
            }
            const now = new Date();
            const set = { modifiedBy: req.auth.userId, modifiedAt: now, revision: number(current.revision) + 1 };
            if (name === "submit") set.approvalStatus = "Pending Approval";
            if (name === "approve") Object.assign(set, { approvalStatus: "Approved", approvedBy: req.auth.userId, approvedAt: now });
            if (name === "reject") Object.assign(set, { approvalStatus: "Rejected", rejectionReason: clean(req.body.reason) });
            if (name === "cancel") Object.assign(set, { approvalStatus: "Cancelled", fulfillmentStatus: "Cancelled", cancelledBy: req.auth.userId, cancelledAt: now });
            if (name === "close") set.fulfillmentStatus = "Closed";
            const result = await poCollection().findOneAndUpdate(
              { ...scope, approvalStatus: current.approvalStatus, revision: current.revision },
              { $set: set },
              { returnDocument: "after", session },
            );
            updatedRecord = result?.value ?? result;
            if (!updatedRecord) throw Object.assign(new Error("Purchase Order changed concurrently. Reload and retry."), { statusCode: 409 });
          });
          res.json({ success: true, record: updatedRecord });
        } catch (error) {
          res.status(error.statusCode || 500).json({ success: false, message: error.message || `Unable to ${name} Purchase Order.` });
        } finally {
          await session.endSession();
        }
      },
    );
  };

  action("submit");
  action("approve");
  action("reject");
  action("cancel");
  action("close");

  router.get(
    "/purchase-orders/:id/conversion-draft",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_CONVERT", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "add"),
    async (req, res) => {
    if (!purchaseOrderConversionEnabled()) {
      return res.status(409).json({ success: false, message: "Purchase Order conversion is disabled." });
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ success: false, message: "Invalid Purchase Order ID." });
    const po = await poCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }));
    if (!po) return res.status(404).json({ success: false, message: "Purchase Order not found." });
    if (isPurchaseOrderExpired(po.expectedDeliveryDate, businessDateIST())) {
      return res.status(409).json({ success: false, message: purchaseOrderExpiredMessage });
    }
    if (po.approvalStatus !== "Approved") return res.status(409).json({ success: false, message: "Only approved Purchase Orders can be converted." });
    if (["Closed", "Cancelled", "Fully Purchased"].includes(po.fulfillmentStatus)) {
      return res.status(409).json({ success: false, message: "This Purchase Order is no longer available for conversion." });
    }
    const remainingLines = (po.lines || []).map(line => ({ ...line, remainingPaidBasicQuantity: remainingPaid(line), remainingFreeBasicQuantity: remainingFree(line), remainingQuantity: remainingPaid(line) / number(line.unitFactor || 1), remainingFreeQuantity: remainingFree(line) / number(line.unitFactor || 1) })).filter(line => line.remainingPaidBasicQuantity + line.remainingFreeBasicQuantity > 0);
    res.json({ success: true, draft: { poId: po._id, poRevision: po.revision, supplierCode: po.supplierCode, supplierName: po.supplierName, companyCode: po.companyCode, godownCode: po.godownCode, lines: remainingLines } });
    },
  );

  router.get(
    "/purchase-orders/by-reference/:reference/conversion-draft",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_CONVERT", "view"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "add"),
    async (req, res) => {
      if (!purchaseOrderConversionEnabled()) {
        return res.status(409).json({ success: false, message: "Purchase Order conversion is disabled." });
      }
      const reference = clean(req.params.reference);
      if (!reference) return res.status(400).json({ success: false, message: "Purchase Order reference is required." });
      let poSeries;
      let poNumber;
      if (reference.includes("/")) {
        [poSeries, poNumber] = reference.split(/[/]/, 2);
      } else if (reference.includes("-")) {
        const separator = reference.lastIndexOf("-");
        poSeries = reference.slice(0, separator);
        poNumber = reference.slice(separator + 1);
      } else {
        poSeries = "PO";
        poNumber = reference;
      }
      poSeries = clean(poSeries);
      poNumber = clean(poNumber);
      if (!poSeries || !poNumber) return res.status(400).json({ success: false, message: "Use a Purchase Order reference such as PO/000125." });
      const numericPoNumber = /^\d+$/.test(poNumber) ? Number(poNumber) : null;
      const poNumberCandidates = numericPoNumber === null ? [poNumber] : [poNumber, String(numericPoNumber), numericPoNumber];
      const po = await poCollection().findOne({
        ...tenantScope(req),
        poSeries,
        poNumber: { $in: poNumberCandidates },
      });
      if (!po) return res.status(404).json({ success: false, message: "Purchase Order not found." });
      if (isPurchaseOrderExpired(po.expectedDeliveryDate, businessDateIST())) {
        return res.status(409).json({ success: false, message: purchaseOrderExpiredMessage });
      }
      if (po.approvalStatus !== "Approved") return res.status(409).json({ success: false, message: "Only approved Purchase Orders can be converted." });
      if (["Closed", "Cancelled", "Fully Purchased"].includes(po.fulfillmentStatus)) {
        return res.status(409).json({ success: false, message: "This Purchase Order is no longer available for conversion." });
      }
      const remainingLines = (po.lines || []).map(line => ({
        ...line,
        remainingPaidBasicQuantity: remainingPaid(line),
        remainingFreeBasicQuantity: remainingFree(line),
        remainingQuantity: remainingPaid(line) / number(line.unitFactor || 1),
        remainingFreeQuantity: remainingFree(line) / number(line.unitFactor || 1),
      })).filter(line => line.remainingPaidBasicQuantity + line.remainingFreeBasicQuantity > 0);
      if (!remainingLines.length) return res.status(409).json({ success: false, message: "This Purchase Order has no pending quantity." });
      res.json({
        success: true,
        record: po,
        draft: {
          poId: po._id,
          poRevision: po.revision,
          supplierCode: po.supplierCode,
          supplierName: po.supplierName,
          companyCode: po.companyCode,
          godownCode: po.godownCode,
          lines: remainingLines,
        },
      });
    },
  );

  return router;
}
