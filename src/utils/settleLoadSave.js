const unconfirmedMessage = "The settlement save could not be confirmed. Your entries are still here. Use Save again to check the previous attempt before retrying.";

export async function submitSettleLoad({ fetch, apiUrl, storage, scope, body }) {
  const storageKey = `erp:settle-load:pending:${JSON.stringify(scope)}`;
  const payload = JSON.stringify(body);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const pending = JSON.parse(storage.getItem(storageKey) || "null");
  const operationId = pending?.operationId || crypto.randomUUID();
  const clearOperation = () => {
    if (JSON.parse(storage.getItem(storageKey) || "null")?.operationId === operationId) {
      storage.removeItem(storageKey);
    }
  };

  const checkStatus = async () => {
    const response = await fetch(`${apiUrl}/settle-load/save-status/${operationId}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if ([401, 403].includes(response.status)) {
      throw new Error("Sign in again or check your permissions to verify the previous settlement attempt.");
    }
    if (!response.ok) throw new Error(unconfirmedMessage);
    const result = await response.json();
    if (!result.success || typeof result.committed !== "boolean") throw new Error(unconfirmedMessage);
    return result.committed;
  };

  if (pending) {
    let committed;
    try {
      committed = await checkStatus();
    } catch (error) {
      return { success: false, message: error instanceof TypeError ? unconfirmedMessage : error.message };
    }
    if (committed) {
      clearOperation();
      if (pending.fingerprint !== fingerprint) {
        return { success: false, message: "The previous settlement was saved. Your current entries differ from that save. Review the saved settlement before applying further changes." };
      }
      return { success: true };
    }
    // Keep the original operation ID for changed entries. If the previous
    // transaction commits meanwhile, the server's operation key and payload
    // hash reject this changed request without posting a second settlement.
  } else {
    storage.setItem(storageKey, JSON.stringify({ operationId, fingerprint }));
  }

  try {
    const response = await fetch(`${apiUrl}/settle-load/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": operationId },
      body: payload,
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    if (response.ok && result.success) {
      clearOperation();
      return result;
    }
    if (result.outcome === "rejected" || (!pending && [400, 401, 403, 413].includes(response.status))) {
      clearOperation();
      return { success: false, message: result.message || "The settlement was rejected. Review your entries and try again." };
    }
    if ([401, 403].includes(response.status)) {
      return { success: false, message: "Your session or permissions changed. Sign in again to verify the previous settlement attempt." };
    }
  } catch {
    // A failed network request can still have committed.
  }

  try {
    if (await checkStatus()) {
      clearOperation();
      return { success: true };
    }
  } catch {
    // Keep the operation ID for the next attempt.
  }
  return { success: false, message: unconfirmedMessage };
}
