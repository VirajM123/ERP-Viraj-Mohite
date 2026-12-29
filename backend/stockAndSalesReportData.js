const laterMovementStockEffect = {
  SALE: -1,
  PURCHASE: 1,
  CREDIT_NOTE: 1,
  DEBIT_NOTE: -1,
  IN: 1,
  OUT: -1,
  DAMAGE_IN: -1,
  DAMAGE_OUT: 0, // Taken from the damaged stock, never from the saleable stock.
};

export const stockReportLineQuantities = (item = {}) => {
  const basis = item.salesUnitBasis ?? item.purchaseUnitBasis;
  const paid = Number(basis?.basicQuantity ?? item.qty ?? item.Qty ?? item.quantity ?? item.Quantity);
  const free = Number(basis?.freeBasicQuantity ?? item.free ?? item.Free ?? item.freeQty ?? item.FreeQty);
  const explicitTotal = item.totalQty ?? item.TotalQty;
  const paidQuantity = Number.isFinite(paid) ? paid : 0;
  const freeQuantity = Number.isFinite(free) ? free : 0;
  const legacyTotal = Number(explicitTotal);
  return {
    paid: paidQuantity,
    free: freeQuantity,
    total: !basis && explicitTotal != null && explicitTotal !== ""
      ? (Number.isFinite(legacyTotal) ? legacyTotal : 0)
      : paidQuantity + freeQuantity,
  };
};

export const reverseLaterStockMovement = (currentQuantity, movementType, quantity) => {
  const effect = laterMovementStockEffect[String(movementType || "").toUpperCase()];
  if (effect === undefined) {
    throw new Error(`Unsupported stock movement type: ${movementType}`);
  }

  const current = Number(currentQuantity);
  const moved = Number(quantity);
  if (!Number.isFinite(current) || !Number.isFinite(moved)) {
    throw new Error("Stock movement quantities must be finite numbers.");
  }

  return current - effect * moved;
};
