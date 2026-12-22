const pendingPrefix = "erp:purchase-order-draft:pending:";

export async function submitPurchaseOrderDraft({ apiUrl, fetch, storage, scope, body }) {
  const key = `${pendingPrefix}${JSON.stringify(scope)}`;
  const payload = JSON.stringify(body);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  let pending;
  try { pending = JSON.parse(storage.getItem(key) || "null"); }
  catch { throw new Error("The previous PO save cannot be verified. Check the PO list before retrying."); }
  if (pending) {
    if (!pending.operationId || !pending.hash) throw new Error("The previous PO save cannot be verified. Check the PO list before retrying.");
    const response = await fetch(`${apiUrl}/purchase-orders/save-status/${encodeURIComponent(pending.operationId)}`, { cache: "no-store" });
    const status = await response.json();
    if (!response.ok || !status.success) throw new Error("The previous PO save outcome is unknown. Retry verification before saving.");
    if (status.committed) {
      storage.removeItem(key);
      if (status.payloadHash !== hash || pending.hash !== hash) throw new Error("The previous PO was saved with different entries. Review it before making another PO.");
      return { success: true, record: status.record, duplicate: true };
    }
    if (pending.hash !== hash) throw new Error("Restore the previous PO entries before retrying its unconfirmed save.");
  } else {
    pending = { operationId: crypto.randomUUID(), hash };
    storage.setItem(key, JSON.stringify(pending));
  }
  try {
    const response = await fetch(`${apiUrl}/purchase-orders`, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": pending.operationId }, body: payload,
    });
    const result = await response.json();
    if (response.ok && result.success) { storage.removeItem(key); return result; }
    if (response.status >= 400 && response.status < 500 && response.status !== 409) storage.removeItem(key);
    throw new Error(result.message || "Unable to save Purchase Order draft.");
  } catch (error) {
    throw new Error(error.message || "The PO save outcome is unknown. Retry to verify it.");
  }
}
