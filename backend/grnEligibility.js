const clean = value => String(value ?? "").trim();
const finiteNumber = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function evaluatePoGrnEligibility(po) {
  if (!po || typeof po !== "object") {
    return { eligible: false, reason: "Purchase Order is unavailable." };
  }
  if (clean(po.approvalStatus).toLowerCase() !== "approved") {
    return { eligible: false, reason: "Only approved Purchase Orders are eligible for GRN." };
  }
  if (["Closed", "Cancelled", "Fully Purchased"].includes(clean(po.fulfillmentStatus))) {
    return { eligible: false, reason: "Purchase Order is closed, cancelled or fully purchased." };
  }
  if (!po.allocationVersion) {
    return { eligible: false, reason: "Legacy allocation quantities are not canonically established." };
  }

  const lines = Array.isArray(po.lines) ? po.lines : [];
  if (!lines.length) return { eligible: false, reason: "Purchase Order has no lines." };

  for (const [index, line] of lines.entries()) {
    if (!clean(line?.poLineId) || !clean(line?.productCode)) {
      return { eligible: false, reason: `Line ${index + 1} lacks a canonical line or product reference.` };
    }
    if (!clean(line.basicUnit)) {
      return { eligible: false, reason: `Line ${index + 1} lacks a canonical basic unit.` };
    }
    const factor = finiteNumber(line.unitFactor);
    const orderedBasic = finiteNumber(line.orderedBasicQuantity);
    const freeBasic = finiteNumber(line.freeBasicQuantity);
    if (!factor || factor <= 0 || orderedBasic === null || orderedBasic < 0 ||
        freeBasic === null || freeBasic < 0) {
      return { eligible: false, reason: `Line ${index + 1} has ambiguous canonical paid/free quantities.` };
    }
  }

  return { eligible: true, reason: "Canonical allocation quantities are established." };
}
