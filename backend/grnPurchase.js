import mongoose from "mongoose";
import { purchaseUnitFactor } from "../shared/purchaseUnits.js";
import { validatePurchaseOrderMasterData } from "./purchaseOrders.js";

const clean = value => String(value ?? "").trim();
const number = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const allocationQuantity = (value, label) => {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return 0;
  if (typeof value !== "number" && typeof value !== "string") {
    throw Object.assign(new Error(`${label} must be a valid non-negative number.`), { statusCode: 400 });
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isFinite(parsed * 1e8)) {
    throw Object.assign(new Error(`${label} must be a valid non-negative number.`), { statusCode: 400 });
  }
  return parsed;
};
const assertGrnPurchaseLineIdentity = (item, poLine, previousItem = null) => {
  const productCode = clean(poLine.productCode).toUpperCase();
  for (const field of ["productCode", "ProdCode", "code"]) {
    if (item[field] !== undefined && clean(item[field]).toUpperCase() !== productCode) {
      throw Object.assign(new Error(`GRN-linked Purchase ${field} does not match the approved Purchase Order.`), { statusCode: 400 });
    }
  }
  const expectedProductId = previousItem?.productId ?? poLine.productId;
  if (item.productId !== undefined &&
      ![clean(expectedProductId), clean(poLine.productCode)].some(value => value && value === clean(item.productId))) {
    throw Object.assign(new Error("GRN-linked Purchase productId does not match the approved Purchase Order."), { statusCode: 400 });
  }
  for (const field of ["unit", "unitId"]) {
    const expectedUnit = previousItem?.[field] ?? previousItem?.unitId ?? previousItem?.unit ?? poLine.unit;
    if (item[field] !== undefined && clean(item[field]).toUpperCase() !== clean(expectedUnit).toUpperCase()) {
      throw Object.assign(new Error(`GRN-linked Purchase ${field} does not match the approved Purchase Order.`), { statusCode: 400 });
    }
  }
  const expectedBatchReference = previousItem?.poBatchReference ?? poLine.batchNo;
  if (item.poBatchReference !== undefined && expectedBatchReference !== undefined &&
      clean(item.poBatchReference) !== clean(expectedBatchReference)) {
    throw Object.assign(new Error("GRN-linked Purchase batch reference does not match the approved Purchase Order."), { statusCode: 400 });
  }
  for (const [fields, expected] of [
    [["mrp", "MRP"], previousItem?.mrp ?? poLine.mrp],
    [["boxPack", "pack", "BoxPack"], previousItem?.boxPack ?? previousItem?.pack ?? poLine.boxPack ?? poLine.pack],
    [["inboxPack", "InBoxPack"], previousItem?.inboxPack ?? poLine.inboxPack],
  ]) {
    for (const field of fields) {
      if (item[field] !== undefined && Math.abs(number(item[field]) - number(expected)) > 0.000001) {
        throw Object.assign(new Error(`GRN-linked Purchase ${field} does not match the approved Purchase Order.`), { statusCode: 400 });
      }
    }
  }
  for (const [field, previousField] of [["batchNo", "batchNo"], ["batchId", "batchId"], ["mfgDate", "mfgDate"], ["expDate", "expDate"]]) {
    if (previousItem?.[previousField] !== undefined && item[field] !== undefined &&
        clean(item[field]) !== clean(previousItem[previousField])) {
      throw Object.assign(new Error(`GRN-linked Purchase ${field} cannot be changed while maintaining the saved Purchase.`), { statusCode: 409 });
    }
  }
};

export async function allocateGrnPurchase({ req, session, purchaseId, purchaseItems, grnId, grnLineAllocations, replaceExisting = false }) {
  if (!mongoose.Types.ObjectId.isValid(clean(grnId))) {
    throw Object.assign(new Error("Invalid GRN reference."), { statusCode: 400 });
  }
  const tenant = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
  const grn = await mongoose.connection.collection("T_GRN").findOne({
    ...tenant, _id: new mongoose.Types.ObjectId(grnId),
  }, { session });
  if (!grn) throw Object.assign(new Error("GRN not found."), { statusCode: 404 });
  if (grn.status !== "Approved") throw Object.assign(new Error("Only approved GRNs can be invoiced."), { statusCode: 409 });
  if (clean(req.body.poId) !== String(grn.poId)) {
    throw Object.assign(new Error("GRN and Purchase Order references must match."), { statusCode: 409 });
  }

  const allocations = await mongoose.connection.collection("T_GRNReceiptAllocation").find({
    ...tenant, grnId: grn._id,
  }, { session }).toArray();
  const links = mongoose.connection.collection("T_GRNPurchaseLink");
  const purchaseKey = mongoose.Types.ObjectId.isValid(clean(purchaseId))
    ? new mongoose.Types.ObjectId(clean(purchaseId))
    : purchaseId;
  const existingLink = replaceExisting ? await links.findOne({ ...tenant, purchaseId: purchaseKey }, { session }) : null;
  if (replaceExisting && (!existingLink || String(existingLink.grnId) !== String(grn._id) || existingLink.status === "Cancelled")) {
    throw Object.assign(new Error("The existing GRN Purchase allocation is unavailable."), { statusCode: 409 });
  }
  const previousByLine = new Map((existingLink?.allocations || []).map(row => [clean(row.poLineId), row]));
  const previousPurchase = replaceExisting
    ? await mongoose.connection.collection("T_Pur_Header").findOne(
      { ...tenant, _id: purchaseKey },
      { session, projection: { items: 1 } },
    )
    : null;
  const previousPurchaseByLine = new Map((previousPurchase?.items || [])
    .filter(item => clean(item.poLineId))
    .map(item => [clean(item.poLineId), item]));
  const requested = Array.isArray(grnLineAllocations) ? grnLineAllocations : [];
  if (!requested.length) throw Object.assign(new Error("GRN line allocations are required."), { statusCode: 400 });

  const byLine = new Map(requested.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw Object.assign(new Error(`GRN allocation ${index + 1} must be an object.`), { statusCode: 400 });
    }
    return [clean(row.poLineId), row];
  }));
  if (byLine.size !== requested.length) throw Object.assign(new Error("Duplicate GRN line allocation."), { statusCode: 400 });
  const allocationByLine = new Map(allocations.map(row => [clean(row.poLineId), row]));
  if ([...byLine.keys()].some(lineId => !allocationByLine.has(lineId))) {
    throw Object.assign(new Error("GRN allocation references a line outside this receipt."), { statusCode: 400 });
  }
  if (![...byLine.values()].some(row => number(row.paidBasicQuantity) + number(row.freeBasicQuantity) > 0)) {
    throw Object.assign(new Error("At least one GRN line must have an invoice quantity."), { statusCode: 400 });
  }

  const normalizedAllocations = allocations.map(allocation => {
    const lineId = clean(allocation.poLineId);
    const requestedLine = byLine.get(lineId) || { poLineId: lineId, paidBasicQuantity: 0, freeBasicQuantity: 0 };
    const paid = allocationQuantity(requestedLine.paidBasicQuantity, "GRN paid invoice quantity");
    const free = allocationQuantity(requestedLine.freeBasicQuantity, "GRN free invoice quantity");
    const previous = previousByLine.get(lineId);
    if (paid > number(allocation.paidBasicQuantity) - number(allocation.invoicedPaidBasicQuantity) + number(previous?.paidBasicQuantity) + 0.000001 ||
        free > number(allocation.freeBasicQuantity) - number(allocation.invoicedFreeBasicQuantity) + number(previous?.freeBasicQuantity) + 0.000001) {
      throw Object.assign(new Error("GRN allocation exceeds received uninvoiced quantity."), { statusCode: 409 });
    }
    return { poLineId: lineId, paidBasicQuantity: paid, freeBasicQuantity: free };
  });
  const po = await mongoose.connection.collection("T_PurchaseOrder").findOne({
    ...tenant, _id: grn.poId,
  }, { session });
  if (!po) throw Object.assign(new Error("Purchase Order for this GRN was not found."), { statusCode: 404 });
  if (!replaceExisting) await validatePurchaseOrderMasterData(po, req, session);
  const poLinesById = new Map((po.lines || []).map(line => [clean(line.poLineId), line]));
  const purchaseByLine = new Map();
  for (const item of Array.isArray(purchaseItems) ? purchaseItems : []) {
    const lineId = clean(item.poLineId);
    const poLine = poLinesById.get(lineId);
    if (!poLine) throw Object.assign(new Error("GRN-linked Purchase item has no valid Purchase Order line."), { statusCode: 400 });
    const previousItem = previousPurchaseByLine.get(lineId);
    if (!replaceExisting || previousItem) assertGrnPurchaseLineIdentity(item, poLine, previousItem);
    const batchId = clean(item.batchId || item.selectedBatch?._id || item.selectedBatch?.id);
    if (batchId) {
      if (!mongoose.Types.ObjectId.isValid(batchId)) {
        throw Object.assign(new Error("GRN-linked Purchase has an invalid inventory batch reference."), { statusCode: 400 });
      }
      const batch = await mongoose.connection.collection("Mas_Stock").findOne({
        ...tenant,
        _id: new mongoose.Types.ObjectId(batchId),
        GDCode: clean(po.godownCode),
        $or: [
          { ProdCode: clean(poLine.productCode) },
          { productCode: clean(poLine.productCode) },
          { prodCode: clean(poLine.productCode) },
        ],
      }, { session });
      if (!batch) throw Object.assign(new Error("GRN-linked Purchase batch does not belong to the Purchase Order product and godown."), { statusCode: 400 });
      const batchNumber = clean(batch.Batch || batch.batchNo || batch.BatchNo);
      if ((item.batchNo && clean(item.batchNo) !== batchNumber) ||
          Math.abs(number(batch.MRP ?? batch.mrp) - number(previousItem?.mrp ?? poLine.mrp)) > 0.000001) {
        throw Object.assign(new Error("GRN-linked Purchase batch or MRP does not match the approved Purchase Order."), { statusCode: 400 });
      }
    }
    const basicUnit = clean(poLine.basicUnit || poLine.unit);
    const unit = clean(item.unitId || item.unit || basicUnit);
    const packing = { ...poLine, ...item };
    const factor = purchaseUnitFactor(unit, basicUnit, packing);
    const basis = item.purchaseUnitBasis;
    const enteredPaid = number(item.quantity ?? item.qty ?? item.Qty);
    const enteredFree = number(item.free ?? item.Free);
    const paid = enteredPaid * factor;
    const free = enteredFree * factor;
    if (basis && (
      clean(basis.basicUnit).toUpperCase() !== basicUnit.toUpperCase() ||
      Math.abs(number(basis.enteredQuantity) - enteredPaid) > 0.000001 ||
      Math.abs(number(basis.enteredFreeQuantity) - enteredFree) > 0.000001 ||
      (basis.basicQuantity !== undefined && Math.abs(number(basis.basicQuantity) - paid) > 0.000001) ||
      (basis.freeBasicQuantity !== undefined && Math.abs(number(basis.freeBasicQuantity) - free) > 0.000001)
    )) {
      throw Object.assign(new Error("Purchase unit conversion does not match the GRN allocation."), { statusCode: 400 });
    }
    const previous = purchaseByLine.get(lineId) || { paid: 0, free: 0 };
    purchaseByLine.set(lineId, { paid: previous.paid + paid, free: previous.free + free });
  }
  if ([...purchaseByLine.keys()].some(lineId => !allocationByLine.has(lineId))) {
    throw Object.assign(new Error("GRN-linked Purchase cannot include products outside the receipt."), { statusCode: 400 });
  }
  for (const allocation of normalizedAllocations) {
    const lineId = allocation.poLineId;
    const previous = previousByLine.get(lineId);
    const paidDelta = number(allocation.paidBasicQuantity) - number(previous?.paidBasicQuantity);
    const freeDelta = number(allocation.freeBasicQuantity) - number(previous?.freeBasicQuantity);
    const nextPaid = { $add: [{ $ifNull: ["$invoicedPaidBasicQuantity", 0] }, paidDelta] };
    const nextFree = { $add: [{ $ifNull: ["$invoicedFreeBasicQuantity", 0] }, freeDelta] };
    const update = await mongoose.connection.collection("T_GRNReceiptAllocation").updateOne(
      {
        ...tenant,
        grnId: grn._id,
        poLineId: lineId,
        $expr: {
          $and: [
            { $gte: [nextPaid, -0.000001] },
            { $lte: [nextPaid, { $add: [{ $ifNull: ["$paidBasicQuantity", 0] }, 0.000001] }] },
            { $gte: [nextFree, -0.000001] },
            { $lte: [nextFree, { $add: [{ $ifNull: ["$freeBasicQuantity", 0] }, 0.000001] }] },
          ],
        },
      },
      [{
        $set: {
          invoicedPaidBasicQuantity: nextPaid,
          invoicedFreeBasicQuantity: nextFree,
          updatedAt: new Date(),
        },
      }],
      { session },
    );
    if (!update.matchedCount) {
      throw Object.assign(new Error("GRN invoice quantity changed or exceeds the received amount."), { statusCode: 409 });
    }
  }
  for (const allocation of normalizedAllocations) {
    const purchase = purchaseByLine.get(allocation.poLineId) || { paid: 0, free: 0 };
    if (Math.abs(purchase.paid - allocation.paidBasicQuantity) > 0.000001 ||
        Math.abs(purchase.free - allocation.freeBasicQuantity) > 0.000001) {
      throw Object.assign(new Error("GRN-linked Purchase paid and free quantities must match each GRN allocation in basic units."), { statusCode: 400 });
    }
  }
  if (existingLink) {
    await links.updateOne({ ...tenant, purchaseId: purchaseKey, grnId: grn._id }, {
      $set: { allocations: normalizedAllocations, updatedAt: new Date() },
    }, { session });
  } else {
    await links.insertOne({
      ...tenant,
      grnId: grn._id,
      poId: grn.poId,
      purchaseId,
      allocations: normalizedAllocations,
      createdAt: new Date(),
      status: "Active",
    }, { session });
  }
  return grn;
}

export async function releaseGrnPurchaseAllocation({ req, session, purchaseId }) {
  const tenant = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
  const links = mongoose.connection.collection("T_GRNPurchaseLink");
  const link = await links.findOne({ ...tenant, purchaseId }, { session });
  if (!link || link.status === "Cancelled") {
    throw Object.assign(new Error("The active GRN Purchase allocation is unavailable."), { statusCode: 409 });
  }
  for (const allocation of link.allocations || []) {
    const paid = number(allocation.paidBasicQuantity);
    const free = number(allocation.freeBasicQuantity);
    const filter = { ...tenant, grnId: link.grnId, poLineId: clean(allocation.poLineId) };
    if (paid > 0) filter.invoicedPaidBasicQuantity = { $gte: paid - 0.000001 };
    if (free > 0) filter.invoicedFreeBasicQuantity = { $gte: free - 0.000001 };
    const result = await mongoose.connection.collection("T_GRNReceiptAllocation").updateOne(
      filter,
      { $inc: { invoicedPaidBasicQuantity: -paid, invoicedFreeBasicQuantity: -free } },
      { session },
    );
    if (!result.matchedCount) {
      throw Object.assign(new Error("GRN invoiced quantity no longer matches the Purchase allocation."), { statusCode: 409 });
    }
  }
  const result = await links.updateOne(
    { ...tenant, purchaseId, status: { $ne: "Cancelled" } },
    { $set: { status: "Cancelled", cancelledAt: new Date() } },
    { session },
  );
  if (!result.matchedCount) throw Object.assign(new Error("The active GRN Purchase allocation is unavailable."), { statusCode: 409 });
}
