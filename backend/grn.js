import express from "express";
import mongoose from "mongoose";
import crypto from "node:crypto";
import { nextDocumentNumber } from "./counters.js";
import { businessDateIST } from "./businessDate.js";
import { evaluatePoGrnEligibility } from "./grnEligibility.js";
import { isPurchaseOrderExpired } from "../shared/purchaseOrderExpiry.js";
import { validatePurchaseOrderMasterData } from "./purchaseOrders.js";

const clean = value => String(value ?? "").trim();
const number = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const tenantScope = (req, extra = {}) => ({
  distributorId: req.auth.distributorId,
  firmId: req.auth.firmId,
  ...extra,
});
export const isGrnEnabled = () => ["true", "1", "on", "yes", "enabled"].includes(clean(process.env.GRN_ENABLED).toLowerCase());
const validOperationId = value => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(clean(value));
const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const receiptQuantity = (value, label) => {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return 0;
  if (typeof value !== "number" && typeof value !== "string") {
    throw badRequest(`${label} must be a valid non-negative number.`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isFinite(parsed * 1e8)) {
    throw badRequest(`${label} must be a valid non-negative number.`);
  }
  return parsed;
};
const validReceiptDate = value => {
  const date = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest("A valid Receipt Date is required.");
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) {
    throw badRequest("A valid Receipt Date is required.");
  }
  return date;
};
const hasReceiptCapacity = po => (po?.lines || []).some(line =>
  number(line.orderedBasicQuantity) > number(line.receivedPaidBasicQuantity) + 0.000001 ||
  number(line.freeBasicQuantity) > number(line.receivedFreeBasicQuantity) + 0.000001
);
const purchaseOrderReferenceQuery = value => {
  const reference = clean(value);
  if (!reference || reference.length > 100) throw badRequest("Enter a valid Purchase Order reference.");
  const separator = Math.max(reference.lastIndexOf("/"), reference.lastIndexOf("-"));
  const series = separator > 0 ? clean(reference.slice(0, separator)) : "PO";
  const poNumber = separator > 0 ? clean(reference.slice(separator + 1)) : reference;
  if (!series || !poNumber) throw badRequest("Use a Purchase Order reference such as PO/000125.");
  const numericNumber = /^\d+$/.test(poNumber) ? Number(poNumber) : null;
  return {
    poSeries: series,
    poNumber: { $in: numericNumber === null ? [poNumber] : [poNumber, String(numericNumber), numericNumber] },
  };
};
const matchesMasterFilters = (po, filters) =>
  (!filters.supplierCode || clean(po.supplierCode) === filters.supplierCode) &&
  (!filters.companyCode || clean(po.companyCode) === filters.companyCode) &&
  (!filters.godownCode || clean(po.godownCode) === filters.godownCode);
const assertPoLineIdentity = (input, poLine, label) => {
  const identityFields = [
    ["productCode", poLine.productCode, value => clean(value).toUpperCase()],
    ["productId", poLine.productId, value => clean(value)],
    ["batchId", poLine.batchId, value => clean(value)],
    ["batchNo", poLine.batchNo, value => clean(value)],
    ["unit", poLine.unit, value => clean(value).toUpperCase()],
    ["basicUnit", poLine.basicUnit, value => clean(value).toUpperCase()],
    ["expiryDate", poLine.expiryDate, value => clean(value).slice(0, 10)],
    ["mfgDate", poLine.mfgDate, value => clean(value).slice(0, 10)],
  ];
  for (const [field, expected, normalize] of identityFields) {
    if (input[field] !== undefined && normalize(input[field]) !== normalize(expected)) {
      throw badRequest(`${label} ${field} does not match the approved Purchase Order.`);
    }
  }
  for (const [field, expected] of [
    ["mrp", poLine.mrp],
    ["unitFactor", poLine.unitFactor],
    ["boxPack", poLine.boxPack ?? poLine.pack],
    ["inboxPack", poLine.inboxPack],
  ]) {
    if (input[field] !== undefined && Math.abs(number(input[field]) - number(expected)) > 0.000001) {
      throw badRequest(`${label} ${field} does not match the approved Purchase Order.`);
    }
  }
};

const grnCollection = () => mongoose.connection.collection("T_GRN");
const allocationCollection = () => mongoose.connection.collection("T_GRNReceiptAllocation");
const operationCollection = () => mongoose.connection.collection("T_GRNSaveOperation");

const ensureGrnIndexes = () => {
  if (!isGrnEnabled()) return;
  const create = async () => {
    await grnCollection().createIndex({ distributorId: 1, firmId: 1, grnNo: 1, series: 1 }, { unique: true });
    await grnCollection().createIndex({ distributorId: 1, firmId: 1, poId: 1, status: 1 });
    await allocationCollection().createIndex({ distributorId: 1, firmId: 1, grnId: 1, poLineId: 1 }, { unique: true });
    await allocationCollection().createIndex({ distributorId: 1, firmId: 1, poId: 1, poLineId: 1 });
    await operationCollection().createIndex({ distributorId: 1, firmId: 1, grnId: 1 });
  };
  const reportFailure = error => console.error("GRN index initialization failed.", error);
  if (mongoose.connection.readyState === 1) void create().catch(reportFailure);
  else mongoose.connection.once("open", () => void create().catch(reportFailure));
};

const requireEnabled = (req, res, next) => isGrnEnabled()
  ? next()
  : res.status(404).json({ success: false, code: "GRN_FEATURE_DISABLED", message: "GRN is disabled." });

async function retryTransaction(session, work) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await session.withTransaction(work);
    } catch (error) {
      if (!["TransientTransactionError", "UnknownTransactionCommitResult"].includes(error?.errorLabels?.[0]) &&
          !error?.errorLabels?.includes("TransientTransactionError")) throw error;
    }
  }
  throw new Error("GRN transaction retry limit exceeded.");
}

const loadEligiblePo = async (req, poId, session, { allowExpired = false } = {}) => {
  if (!mongoose.Types.ObjectId.isValid(clean(poId))) throw badRequest("Invalid Purchase Order reference.");
  const po = await mongoose.connection.collection("T_PurchaseOrder").findOne(
    tenantScope(req, { _id: new mongoose.Types.ObjectId(poId) }),
    { session },
  );
  if (po && !allowExpired && isPurchaseOrderExpired(po.expectedDeliveryDate, businessDateIST())) {
    throw Object.assign(new Error("Purchase Order has expired and cannot accept additional physical receipts."), {
      statusCode: 409,
      code: "PO_EXPIRED",
    });
  }
  const eligibility = evaluatePoGrnEligibility(po);
  if (!eligibility.eligible) throw Object.assign(new Error(eligibility.reason), { statusCode: 409 });
  return po;
};

export default function createGrnRouter(securityRouter) {
  const router = express.Router();
  ensureGrnIndexes();
  router.use("/grns", requireEnabled);

  router.get("/grns", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "view"), async (req, res) => {
    try {
      const records = await grnCollection().find(tenantScope(req)).sort({ createdAt: -1 }).limit(200).toArray();
      if (!records.length) return res.json({ success: true, records: [] });
      const grnIds = records.map(record => record._id);
      const poIds = [...new Map(records.map(record => [String(record.poId), record.poId])).values()];
      const [purchaseOrders, allocations] = await Promise.all([
        mongoose.connection.collection("T_PurchaseOrder").find(
          tenantScope(req, { _id: { $in: poIds } }),
        ).project({ _id: 1, poSeries: 1, poNumber: 1, companyCode: 1, companyName: 1, godownCode: 1, godownName: 1, supplierName: 1 }).toArray(),
        allocationCollection().find(tenantScope(req, { grnId: { $in: grnIds } })).toArray(),
      ]);
      const poById = new Map(purchaseOrders.map(po => [String(po._id), po]));
      const totalsByGrn = new Map();
      for (const allocation of allocations) {
        const total = totalsByGrn.get(String(allocation.grnId)) || { receivedPaid: 0, receivedFree: 0, invoicedPaid: 0, invoicedFree: 0 };
        total.receivedPaid += number(allocation.paidBasicQuantity);
        total.receivedFree += number(allocation.freeBasicQuantity);
        total.invoicedPaid += number(allocation.invoicedPaidBasicQuantity);
        total.invoicedFree += number(allocation.invoicedFreeBasicQuantity);
        totalsByGrn.set(String(allocation.grnId), total);
      }
      const recordsWithSummary = records.map(record => {
        const po = poById.get(String(record.poId));
        const totals = totalsByGrn.get(String(record._id)) || { receivedPaid: 0, receivedFree: 0, invoicedPaid: 0, invoicedFree: 0 };
        const pending = Math.max(0, totals.receivedPaid - totals.invoicedPaid) + Math.max(0, totals.receivedFree - totals.invoicedFree);
        const received = totals.receivedPaid + totals.receivedFree;
        const invoiced = totals.invoicedPaid + totals.invoicedFree;
        return {
          ...record,
          poReference: po ? `${po.poSeries || "PO"}/${po.poNumber}` : String(record.poId),
          companyCode: po?.companyCode || "",
          companyName: po?.companyName || po?.companyCode || "",
          godownCode: po?.godownCode || "",
          godownName: po?.godownName || po?.godownCode || "",
          supplierName: po?.supplierName || record.supplierCode,
          receivedPaidBasicQuantity: totals.receivedPaid,
          receivedFreeBasicQuantity: totals.receivedFree,
          invoicedPaidBasicQuantity: totals.invoicedPaid,
          invoicedFreeBasicQuantity: totals.invoicedFree,
          pendingInvoiceBasicQuantity: pending,
          invoiceStatus: received <= 0 ? "No receipt quantities"
            : pending <= 0.000001 ? "Fully invoiced"
              : invoiced <= 0.000001 ? "Not invoiced" : "Partially invoiced",
        };
      });
      res.json({ success: true, records: recordsWithSummary });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  });

  router.get("/grns/eligible-purchase-orders", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_VIEW", "view"), async (req, res) => {
    try {
      const poId = clean(req.query.poId);
      const reference = clean(req.query.poReference);
      if (poId && reference) throw badRequest("Supply either a Purchase Order ID or reference, not both.");
      if (poId && !mongoose.Types.ObjectId.isValid(poId)) throw badRequest("Invalid Purchase Order reference.");
      const filters = {
        supplierCode: clean(req.query.supplierCode),
        companyCode: clean(req.query.companyCode),
        godownCode: clean(req.query.godownCode),
      };
      const search = clean(req.query.search);
      if (search.length > 100) throw badRequest("Purchase Order search is too long.");
      const candidateQuery = poId
        ? { _id: new mongoose.Types.ObjectId(poId) }
        : reference ? purchaseOrderReferenceQuery(reference) : {};
      const queryParts = [candidateQuery, { approvalStatus: "Approved" }];
      if (filters.supplierCode) queryParts.push({ supplierCode: filters.supplierCode });
      if (filters.companyCode) queryParts.push({ companyCode: filters.companyCode });
      if (filters.godownCode) queryParts.push({ godownCode: filters.godownCode });
      if (search) {
        const searchExpression = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        const searchConditions = [
          { poSeries: searchExpression },
          { poNumber: searchExpression },
          { poDate: searchExpression },
          { expectedDeliveryDate: searchExpression },
          { supplierCode: searchExpression },
          { supplierName: searchExpression },
          { companyCode: searchExpression },
          { companyName: searchExpression },
          { godownCode: searchExpression },
          { godownName: searchExpression },
        ];
        if (/^\d+$/.test(search)) {
          searchConditions.push({ poNumber: search }, { poNumber: Number(search) });
        }
        queryParts.push({ $or: searchConditions });
      }
      const purchaseOrderQuery = queryParts.length === 1 ? queryParts[0] : { $and: queryParts };
      const purchaseOrders = await mongoose.connection.collection("T_PurchaseOrder").find(
        tenantScope(req, purchaseOrderQuery),
      ).sort({ poDate: -1, createdAt: -1 }).limit(500).toArray();
      const records = purchaseOrders.filter(po =>
        evaluatePoGrnEligibility(po).eligible &&
        !isPurchaseOrderExpired(po.expectedDeliveryDate, businessDateIST()) &&
        hasReceiptCapacity(po)
      );
      if ((poId || reference) && !records.length) {
        const candidate = await mongoose.connection.collection("T_PurchaseOrder").findOne(
          tenantScope(req, candidateQuery),
        );
        if (!candidate) {
          return res.status(404).json({ success: false, code: "PO_NOT_FOUND", message: "Purchase Order not found." });
        }
        const eligibility = evaluatePoGrnEligibility(candidate);
        if (!eligibility.eligible) {
          const fulfillment = clean(candidate.fulfillmentStatus).toLowerCase();
          const code = fulfillment === "cancelled" ? "PO_CANCELLED"
            : ["closed", "fully purchased"].includes(fulfillment) ? "PO_CLOSED"
              : clean(candidate.approvalStatus).toLowerCase() !== "approved" ? "PO_NOT_APPROVED"
                : "PO_ALLOCATION_UNAVAILABLE";
          return res.status(409).json({ success: false, code, message: eligibility.reason });
        }
        if (isPurchaseOrderExpired(candidate.expectedDeliveryDate, businessDateIST())) {
          return res.status(409).json({
            success: false,
            code: "PO_EXPIRED",
            message: "Purchase Order has expired and cannot accept additional physical receipts.",
          });
        }
        if (!hasReceiptCapacity(candidate)) {
          return res.status(409).json({
            success: false,
            code: "NO_RECEIPT_CAPACITY",
            message: "Purchase Order has no remaining physical receipt quantity.",
          });
        }
        if (!matchesMasterFilters(candidate, filters)) {
          return res.status(409).json({
            success: false,
            code: "MASTER_FILTER_MISMATCH",
            message: "Purchase Order does not match the selected Supplier, Company or Godown.",
          });
        }
      }
      res.json({ success: true, records });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, code: error.code, message: error.message || "Unable to load eligible Purchase Orders." });
    }
  });

  router.get("/grns/:id", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "view"), async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "GRN not found." });
      const record = await grnCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }));
      if (!record) return res.status(404).json({ success: false, message: "GRN not found." });
      const allocations = await allocationCollection().find(tenantScope(req, { grnId: record._id })).toArray();
      res.json({ success: true, record, allocations });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  });

  router.get(
    "/grns/:id/purchase-draft",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "add"),
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE_ORDER_CONVERT", "view"),
    async (req, res) => {
      try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "GRN not found." });
        const grn = await grnCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }));
        if (!grn) return res.status(404).json({ success: false, message: "GRN not found." });
        if (grn.status !== "Approved") return res.status(409).json({ success: false, message: "Only approved GRNs can be converted to Purchase." });
        const po = await loadEligiblePo(req, grn.poId, undefined, { allowExpired: true });
        if (isPurchaseOrderExpired(po.expectedDeliveryDate, grn.receiptDate)) {
          throw Object.assign(new Error("This GRN was received after its Purchase Order expired and cannot be invoiced."), {
            statusCode: 409,
            code: "GRN_RECEIVED_AFTER_PO_EXPIRY",
          });
        }
        const allocations = await allocationCollection().find(tenantScope(req, { grnId: grn._id })).toArray();
        const lines = allocations.flatMap(allocation => {
          const poLine = (po.lines || []).find(line => clean(line.poLineId) === clean(allocation.poLineId));
          if (!poLine) throw badRequest("GRN allocation line is missing from the Purchase Order.", 409);
          assertPoLineIdentity(allocation, poLine, "GRN allocation");
          const grnPaid = Math.max(0, number(allocation.paidBasicQuantity) - number(allocation.invoicedPaidBasicQuantity));
          const grnFree = Math.max(0, number(allocation.freeBasicQuantity) - number(allocation.invoicedFreeBasicQuantity));
          const poPaid = Math.max(0, number(poLine.orderedBasicQuantity) - number(poLine.convertedPaidQuantity ?? poLine.convertedQuantity));
          const poFree = Math.max(0, number(poLine.freeBasicQuantity) - number(poLine.convertedFreeQuantity));
          const remainingPaidBasicQuantity = Math.min(grnPaid, poPaid);
          const remainingFreeBasicQuantity = Math.min(grnFree, poFree);
          if (remainingPaidBasicQuantity + remainingFreeBasicQuantity <= 0.000001) return [];
          const factor = Math.max(0.000001, number(poLine.unitFactor) || 1);
          return [{
            ...poLine,
            remainingPaidBasicQuantity,
            remainingFreeBasicQuantity,
            remainingQuantity: remainingPaidBasicQuantity / factor,
            remainingFreeQuantity: remainingFreeBasicQuantity / factor,
          }];
        });
        if (!lines.length) return res.status(409).json({ success: false, message: "This GRN has no uninvoiced quantities available on its Purchase Order." });
        res.json({
          success: true,
          record: grn,
          purchaseOrder: po,
          allocations,
          draft: {
            poId: po._id,
            poRevision: po.revision,
            supplierCode: po.supplierCode,
            supplierName: po.supplierName,
            companyCode: po.companyCode,
            godownCode: po.godownCode,
            lines,
          },
        });
      } catch (error) {
        res.status(error.statusCode || 500).json({ success: false, message: error.message || "Unable to prepare GRN Purchase." });
      }
    },
  );

  router.put("/grns/:id", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "edit"), async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "GRN not found." });
    const session = await mongoose.startSession();
    try {
      const record = await retryTransaction(session, async () => {
        const grn = await grnCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }), { session });
        if (!grn) throw badRequest("GRN not found.", 404);
        if (grn.status !== "Draft") throw badRequest("Only Draft GRNs can be edited.", 409);
        if (req.body.poId && String(req.body.poId) !== String(grn.poId)) {
          throw badRequest("A GRN cannot be moved to another Purchase Order.", 409);
        }
        const po = await loadEligiblePo(req, grn.poId, session);
        await validatePurchaseOrderMasterData(po, req, session);
        const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
        if (!lines.length) throw badRequest("At least one receipt line is required.");
        await allocationCollection().deleteMany({ grnId: grn._id, ...tenantScope(req) }, { session });
        const allocations = [];
        const seenLines = new Set();
        for (const [index, input] of lines.entries()) {
          if (!input || typeof input !== "object" || Array.isArray(input)) {
            throw badRequest(`Receipt line ${index + 1} must be an object.`);
          }
          const poLine = (po.lines || []).find(line => clean(line.poLineId) === clean(input.poLineId));
          if (!poLine) throw badRequest(`Receipt line ${index + 1} does not belong to the Purchase Order.`);
          assertPoLineIdentity(input, poLine, `Receipt line ${index + 1}`);
          if (seenLines.has(clean(poLine.poLineId))) throw badRequest(`Receipt line ${index + 1} duplicates an existing PO line.`);
          seenLines.add(clean(poLine.poLineId));
          const paid = receiptQuantity(input.paidBasicQuantity, `Receipt line ${index + 1} paid quantity`);
          const free = receiptQuantity(input.freeBasicQuantity, `Receipt line ${index + 1} free quantity`);
          if (paid + free <= 0) throw badRequest(`Receipt line ${index + 1} must have a positive paid or free quantity.`);
          if (number(poLine.receivedPaidBasicQuantity) + paid > number(poLine.orderedBasicQuantity) + 0.000001 ||
              number(poLine.receivedFreeBasicQuantity) + free > number(poLine.freeBasicQuantity) + 0.000001) {
            throw badRequest(`Receipt line ${index + 1} exceeds ordered quantity.`);
          }
          allocations.push({
            grnId: grn._id, poId: grn.poId, poRevision: number(po.revision),
            poLineId: clean(poLine.poLineId), productCode: clean(poLine.productCode),
            productId: clean(poLine.productId), batchId: clean(poLine.batchId), batchNo: clean(poLine.batchNo),
            mrp: number(poLine.mrp), unit: clean(poLine.unit), basicUnit: clean(poLine.basicUnit),
            unitFactor: number(poLine.unitFactor), boxPack: number(poLine.boxPack ?? poLine.pack),
            inboxPack: number(poLine.inboxPack), mfgDate: clean(poLine.mfgDate), expiryDate: clean(poLine.expiryDate),
            paidBasicQuantity: paid, freeBasicQuantity: free, ...tenantScope(req),
          });
        }
        const receiptDate = req.body.receiptDate === undefined
          ? grn.receiptDate
          : validReceiptDate(req.body.receiptDate);
        await allocationCollection().insertMany(allocations, { session });
        await grnCollection().updateOne({ _id: grn._id, ...tenantScope(req) }, { $set: {
          receiptDate,
          challanNumber: clean(req.body.challanNumber),
          supplierInvoiceNumber: clean(req.body.supplierInvoiceNumber),
          narration: clean(req.body.narration),
          updatedAt: new Date(),
        } }, { session });
        grn.receiptDate = receiptDate;
        grn.challanNumber = clean(req.body.challanNumber);
        grn.supplierInvoiceNumber = clean(req.body.supplierInvoiceNumber);
        grn.narration = clean(req.body.narration);
        return grn;
      });
      res.json({ success: true, record });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
      await session.endSession();
    }
  });

  router.post("/grns", securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "add"), async (req, res) => {
    const operationId = clean(req.get("Idempotency-Key"));
    if (!validOperationId(operationId)) return res.status(400).json({ success: false, message: "A valid Idempotency-Key is required." });
    const session = await mongoose.startSession();
    try {
      const payloadHash = crypto.createHash("sha256").update(JSON.stringify(req.body ?? null)).digest("hex");
      const operationKey = JSON.stringify([req.auth.distributorId, req.auth.firmId, operationId]);
      const result = await retryTransaction(session, async () => {
        const previous = await operationCollection().findOne({ _id: operationKey }, { session });
        if (previous) {
          if (previous.payloadHash !== payloadHash) throw badRequest("This operation ID was used with different request data.", 409);
          return { record: await grnCollection().findOne({ _id: previous.grnId }, { session }), replayed: true };
        }

        const po = await loadEligiblePo(req, req.body.poId, session);
        await validatePurchaseOrderMasterData(po, req, session);
        const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
        if (!lines.length) throw badRequest("At least one receipt line is required.");
        const receiptDate = validReceiptDate(req.body.receiptDate);
        const allocations = [];
        const seenLines = new Set();
        for (const [index, input] of lines.entries()) {
          if (!input || typeof input !== "object" || Array.isArray(input)) {
            throw badRequest(`Receipt line ${index + 1} must be an object.`);
          }
          const poLine = (po.lines || []).find(line => clean(line.poLineId) === clean(input.poLineId));
          if (!poLine) throw badRequest(`Receipt line ${index + 1} does not belong to the Purchase Order.`);
          assertPoLineIdentity(input, poLine, `Receipt line ${index + 1}`);
          if (seenLines.has(clean(poLine.poLineId))) throw badRequest(`Receipt line ${index + 1} duplicates an existing PO line.`);
          seenLines.add(clean(poLine.poLineId));
          const paid = receiptQuantity(input.paidBasicQuantity, `Receipt line ${index + 1} paid quantity`);
          const free = receiptQuantity(input.freeBasicQuantity, `Receipt line ${index + 1} free quantity`);
          if (paid + free <= 0) throw badRequest(`Receipt line ${index + 1} must have a positive paid or free quantity.`);
          const receivedPaid = number(poLine.receivedPaidBasicQuantity);
          const receivedFree = number(poLine.receivedFreeBasicQuantity);
          const orderedPaid = number(poLine.orderedBasicQuantity);
          const orderedFree = number(poLine.freeBasicQuantity);
          if (receivedPaid + paid > orderedPaid + 0.000001 || receivedFree + free > orderedFree + 0.000001) {
            throw badRequest(`Receipt line ${index + 1} exceeds ordered quantity.`);
          }
          allocations.push({
            poLineId: clean(poLine.poLineId),
            productCode: clean(poLine.productCode),
            productId: clean(poLine.productId), batchId: clean(poLine.batchId), batchNo: clean(poLine.batchNo),
            mrp: number(poLine.mrp), unit: clean(poLine.unit), basicUnit: clean(poLine.basicUnit),
            unitFactor: number(poLine.unitFactor), boxPack: number(poLine.boxPack ?? poLine.pack),
            inboxPack: number(poLine.inboxPack), mfgDate: clean(poLine.mfgDate), expiryDate: clean(poLine.expiryDate),
            paidBasicQuantity: paid,
            freeBasicQuantity: free,
          });
        }

        const series = clean(req.body.series || "GRN");
        const lastGrn = await grnCollection().findOne(
          tenantScope(req, { series: { $in: [series, "", null] } }),
          { session, projection: { grnNo: 1 }, sort: { grnNo: -1 } },
        );
        const grnNo = await nextDocumentNumber({
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          documentType: "GRN",
          series,
          documentDate: receiptDate,
          minimumValue: number(lastGrn?.grnNo),
          session,
        });
        const now = new Date();
        const record = {
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          poId: po._id,
          poRevision: number(po.revision),
          grnNo,
          series,
          receiptDate,
          status: "Draft",
          supplierCode: clean(po.supplierCode),
          challanNumber: clean(req.body.challanNumber),
          supplierInvoiceNumber: clean(req.body.supplierInvoiceNumber),
          narration: clean(req.body.narration),
          createdBy: req.auth.userId,
          createdAt: now,
          updatedAt: now,
        };
        const inserted = await grnCollection().insertOne(record, { session });
        record._id = inserted.insertedId;
        await allocationCollection().insertMany(allocations.map(allocation => ({
          ...tenantScope(req),
          grnId: inserted.insertedId,
          poId: po._id,
          poRevision: number(po.revision),
          ...allocation,
        })), { session });
        await operationCollection().insertOne({
          _id: operationKey,
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          payloadHash,
          grnId: inserted.insertedId,
        }, { session });
        return { record, replayed: false };
      });
      res.status(result.replayed ? 200 : 201).json({ success: true, record: result.record });
    } catch (error) {
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
      await session.endSession();
    }
  });

  for (const [path, action] of [["approve", "approve"], ["cancel", "cancel"]]) {
    router.post(`/grns/:id/${path}`, securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "edit"), async (req, res) => {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "GRN not found." });
      const session = await mongoose.startSession();
      try {
        const record = await retryTransaction(session, async () => {
          const grn = await grnCollection().findOne(tenantScope(req, { _id: new mongoose.Types.ObjectId(req.params.id) }), { session });
          if (!grn) throw badRequest("GRN not found.", 404);
          const po = action === "approve"
            ? await loadEligiblePo(req, grn.poId, session)
            : await mongoose.connection.collection("T_PurchaseOrder").findOne(
              tenantScope(req, { _id: grn.poId }),
              { session },
            );
          if (!po) throw badRequest("Purchase Order for this GRN was not found.", 404);
          if (action === "approve") await validatePurchaseOrderMasterData(po, req, session);
          const allocations = await allocationCollection().find(
            tenantScope(req, { grnId: grn._id }),
            { session },
          ).toArray();
          if (action === "approve" && grn.status !== "Draft") throw badRequest("Only Draft GRNs can be approved.", 409);
          if (action === "cancel" && grn.status === "Cancelled") throw badRequest("GRN is already cancelled.", 409);
          if (action === "cancel" && !["Draft", "Approved"].includes(grn.status)) throw badRequest("Only Draft or Approved GRNs can be cancelled.", 409);
          if (action === "approve" && !allocations.length) throw badRequest("A GRN without receipt allocations cannot be approved.", 409);
          if (action === "cancel") {
            const activeLink = await mongoose.connection.collection("T_GRNPurchaseLink").findOne(
              tenantScope(req, { grnId: grn._id, status: { $ne: "Cancelled" } }),
              { session },
            );
            const activePurchase = await mongoose.connection.collection("T_Pur_Header").findOne(
              { ...tenantScope(req), grnId: String(grn._id), isActive: { $ne: false } },
              { session },
            );
            if (activeLink || activePurchase) {
              throw badRequest("Approved GRN cannot be cancelled while an active linked Purchase exists.", 409);
            }
          }
          const previousStatus = grn.status;
          const status = action === "approve" ? "Approved" : "Cancelled";
          await grnCollection().updateOne({ _id: grn._id, ...tenantScope(req) }, { $set: { status, updatedAt: new Date(), ...(action === "cancel" ? { cancelledAt: new Date() } : { approvedAt: new Date() }) } }, { session });
          grn.status = status;
          if (action === "approve") {
            for (const allocation of allocations) {
              const poLine = (po?.lines || []).find(line => clean(line.poLineId) === clean(allocation.poLineId));
              if (!poLine) throw badRequest("GRN allocation line is missing from the Purchase Order.", 409);
              assertPoLineIdentity(allocation, poLine, "GRN allocation");
              const receivedPaid = number(poLine.receivedPaidBasicQuantity);
              const receivedFree = number(poLine.receivedFreeBasicQuantity);
              const nextPaid = receivedPaid + number(allocation.paidBasicQuantity);
              const nextFree = receivedFree + number(allocation.freeBasicQuantity);
              if (nextPaid > number(poLine.orderedBasicQuantity) + 0.000001 ||
                  nextFree > number(poLine.freeBasicQuantity) + 0.000001) {
                throw badRequest("GRN approval exceeds ordered quantity.", 409);
              }
            }
            for (const allocation of allocations) {
              const update = await mongoose.connection.collection("T_PurchaseOrder").updateOne(
                tenantScope(req, { _id: grn.poId, "lines.poLineId": allocation.poLineId }),
                { $inc: {
                  "lines.$[line].receivedPaidBasicQuantity": number(allocation.paidBasicQuantity),
                  "lines.$[line].receivedFreeBasicQuantity": number(allocation.freeBasicQuantity),
                } },
                { session, arrayFilters: [{ "line.poLineId": allocation.poLineId }] },
              );
              if (update.modifiedCount !== 1) throw badRequest("Purchase Order receipt allocation changed during GRN approval.", 409);
            }
          } else if (action === "cancel") {
            // Cancellation only reverses Approved receipts; Draft cancellation has no posted receipt allocation.
            if (previousStatus === "Approved") {
              for (const allocation of allocations) {
                const paid = number(allocation.paidBasicQuantity);
                const free = number(allocation.freeBasicQuantity);
                const receivedFilters = { "line.poLineId": allocation.poLineId };
                if (paid > 0) receivedFilters["line.receivedPaidBasicQuantity"] = { $gte: paid - 0.000001 };
                if (free > 0) receivedFilters["line.receivedFreeBasicQuantity"] = { $gte: free - 0.000001 };
                const update = await mongoose.connection.collection("T_PurchaseOrder").updateOne(
                  tenantScope(req, { _id: grn.poId, "lines.poLineId": allocation.poLineId }),
                  { $inc: {
                    "lines.$[line].receivedPaidBasicQuantity": -paid,
                    "lines.$[line].receivedFreeBasicQuantity": -free,
                  } },
                  { session, arrayFilters: [receivedFilters] },
                );
                if (update.modifiedCount !== 1) throw badRequest("Purchase Order receipt allocation could not be restored.", 409);
              }
            }
          }
          return grn;
        });
        res.json({ success: true, record });
      } catch (error) {
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
      } finally {
        await session.endSession();
      }
    });
  }

  return router;
}
