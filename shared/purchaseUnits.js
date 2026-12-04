// Purchase packing fields describe direct quantities in the product's basic unit.
export function purchaseUnitFactor(unit, basicUnit, item) {
  const selected = String(unit || "").trim().toUpperCase();
  const basic = String(basicUnit || "").trim().toUpperCase();
  if (!selected || !basic) throw Object.assign(new Error("Purchase unit and product basic unit are required."), { statusCode: 400 });
  if (selected === basic) return 1;

  const packing = selected === "BOX" ? item.boxPack ?? item.BoxPack
    : ["INBOX", "INNER"].includes(selected) ? item.inboxPack ?? item.inBoxPack ?? item.InBoxPack : undefined;
  const factor = Number(packing);
  if (!Number.isFinite(factor) || factor <= 0) {
    throw Object.assign(new Error(`No valid purchase packing is configured for ${selected} to ${basic}.`), { statusCode: 400 });
  }
  return factor;
}
