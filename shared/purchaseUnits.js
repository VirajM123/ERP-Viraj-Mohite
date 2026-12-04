// Purchase packing fields describe direct quantities in the product's basic unit.
export function purchaseUnitFactor(unit, basicUnit, item) {
  const selected = String(unit || "").trim().toUpperCase();
  const basic = String(basicUnit || "").trim().toUpperCase();
  if (!selected || !basic) throw Object.assign(new Error("Transaction unit and product basic unit are required."), { statusCode: 400 });
  if (selected === basic) return 1;

  if (basic === "BAG") {
    if (selected === "BOX") return 1;
    if (selected === "PCS") {
      const piecesPerBag = Number(item.boxPack ?? item.BoxPack);
      if (!Number.isFinite(piecesPerBag) || piecesPerBag <= 0) {
        throw Object.assign(new Error("A valid BoxPack (PCS per BAG) is required to convert PCS to BAG."), { statusCode: 400 });
      }
      return 1 / piecesPerBag;
    }
    if (selected === "KG") {
      const weightPerBag = Number(item.weight ?? item.Weight);
      if (!Number.isFinite(weightPerBag) || weightPerBag <= 0) {
        throw Object.assign(new Error("A valid product Weight (KG per BAG) is required to convert KG to BAG."), { statusCode: 400 });
      }
      return 1 / weightPerBag;
    }
    if (["CASE", "INBOX", "INNER"].includes(selected)) {
      throw Object.assign(new Error(`No ${selected} to BAG conversion is configured.`), { statusCode: 400 });
    }
  }

  const packing = ["BOX", "BAG", "CASE"].includes(selected) ? item.boxPack ?? item.BoxPack
    : ["INBOX", "INNER"].includes(selected) ? item.inboxPack ?? item.inBoxPack ?? item.InBoxPack : undefined;
  const factor = Number(packing);
  if (!Number.isFinite(factor) || factor <= 0) {
    throw Object.assign(new Error(`No valid transaction packing is configured for ${selected} to ${basic}.`), { statusCode: 400 });
  }
  return factor;
}

export function convertTransactionRate(rate, fromUnit, toUnit, basicUnit, item, rateBasis = "BASIC") {
  const amount = Number(rate);
  const normalizedBasis = String(rateBasis || "").trim().toUpperCase();
  if (!Number.isFinite(amount) || amount < 0 || !["BASIC", "SELECTED"].includes(normalizedBasis)) {
    throw Object.assign(new Error("A valid transaction rate basis is required."), { statusCode: 400 });
  }
  const fromFactor = purchaseUnitFactor(fromUnit, basicUnit, item);
  const toFactor = purchaseUnitFactor(toUnit, basicUnit, item);
  const basicRate = normalizedBasis === "SELECTED" ? amount / fromFactor : amount;
  const nextRateBasis = String(toUnit || "").trim().toUpperCase() === String(basicUnit || "").trim().toUpperCase()
    ? "BASIC"
    : "SELECTED";
  return {
    rate: basicRate * toFactor,
    basicRate,
    factor: toFactor,
    rateBasis: nextRateBasis,
  };
}
