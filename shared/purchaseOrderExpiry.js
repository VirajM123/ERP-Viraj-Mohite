const validDateOnly = (value) => {
  const dateText = String(value ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return "";
  const parsed = new Date(`${dateText}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateText
    ? dateText
    : "";
};

export const isPurchaseOrderExpired = (expectedDeliveryDate, businessDate) => {
  const expectedDate = validDateOnly(expectedDeliveryDate);
  const currentDate = validDateOnly(businessDate);
  return Boolean(expectedDate && currentDate && expectedDate < currentDate);
};
