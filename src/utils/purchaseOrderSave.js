const unconfirmedMessage =
  "The Purchase save could not be confirmed. Your entries are unchanged. Retry the same submission to recover it.";

export async function submitPurchaseOrderConversion({ fetch, apiUrl, storage, scope, body }) {
  const storageKey = `erp:purchase-order-save:pending:${JSON.stringify(scope)}`;
  let payload;
  let fingerprint;
  try {
    payload = JSON.stringify(body);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
    fingerprint = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  } catch (error) {
    console.error("Could not fingerprint the Purchase conversion:", error);
    return { success: false, message: "The Purchase submission could not be safely identified." };
  }

  let pending;
  try {
    pending = JSON.parse(storage.getItem(storageKey) || "null");
  } catch (error) {
    console.error("Could not read the pending Purchase conversion:", error);
    return {
      success: false,
      message: "The previous Purchase submission cannot be verified in this browser. Check the Purchase list before continuing.",
    };
  }

  let operationId = pending?.operationId;
  const clearOperation = () => {
    try {
      if (JSON.parse(storage.getItem(storageKey) || "null")?.operationId === operationId) {
        storage.removeItem(storageKey);
      }
    } catch (error) {
      console.error("Could not clear the completed Purchase operation:", error);
    }
  };
  const persistOperation = (nextOperationId) => {
    try {
      storage.setItem(storageKey, JSON.stringify({
        operationId: nextOperationId,
        fingerprint,
      }));
      operationId = nextOperationId;
      return true;
    } catch (error) {
      console.error("Could not persist the pending Purchase operation:", error);
      return false;
    }
  };
  const checkStatus = async () => {
    const response = await fetch(
      `${apiUrl}/purchase/save-status/${encodeURIComponent(operationId)}`,
      { cache: "no-store", signal: AbortSignal.timeout(10_000) }
    );
    if ([401, 403].includes(response.status)) {
      throw new Error("Sign in again or check your Purchase permissions to verify the previous save.");
    }
    if (!response.ok) throw new Error(unconfirmedMessage);
    const result = await response.json();
    if (!result.success || typeof result.committed !== "boolean") {
      throw new Error(unconfirmedMessage);
    }
    return result;
  };
  const recoveredResult = (status) => ({
    success: true,
    message: "The previous Purchase save was recovered.",
    data: status.data,
    nextVouNo: status.nextVouNo,
    duplicate: true,
  });
  const committedWithDifferentPayload = (status) => {
    clearOperation();
    return {
      success: false,
      committed: true,
      data: status.data,
      message: "A previous Purchase for this PO was committed. This changed submission was not sent; review the Purchase list before saving it as a new operation.",
    };
  };

  if (pending) {
    if (typeof operationId !== "string" || !operationId || typeof pending.fingerprint !== "string") {
      return {
        success: false,
        message: "The previous Purchase submission has incomplete recovery data. Check the Purchase list before continuing.",
      };
    }
    let status;
    try {
      status = await checkStatus();
    } catch (error) {
      return {
        success: false,
        message: error instanceof TypeError ? unconfirmedMessage : error.message,
      };
    }
    if (status.committed) {
      if (pending.fingerprint !== fingerprint || status.payloadFingerprint !== fingerprint) {
        return committedWithDifferentPayload(status);
      }
      clearOperation();
      return recoveredResult(status);
    }
    if (pending.fingerprint !== fingerprint) {
      return {
        success: false,
        message: "The previous Purchase is still unconfirmed. Restore its exact entries before retrying it.",
      };
    }
  } else {
    try {
      operationId = crypto.randomUUID();
    } catch (error) {
      console.error("Could not create a Purchase operation ID:", error);
      return { success: false, message: "The Purchase submission could not be safely identified." };
    }
    if (!persistOperation(operationId)) {
      return {
        success: false,
        message: "The Purchase was not sent because this browser could not preserve its operation ID.",
      };
    }
  }

  try {
    const response = await fetch(`${apiUrl}/purchase`, {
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
    if (result.outcome === "rejected") {
      clearOperation();
      return { success: false, message: result.message || "Purchase save was rejected." };
    }
    if (result.outcome === "conflict") {
      return { success: false, message: result.message || "The Purchase operation ID conflicts with a previous submission." };
    }
    if ([401, 403].includes(response.status)) {
      return {
        success: false,
        message: "Your session or Purchase permissions changed. Verify the previous save before retrying.",
      };
    }
  } catch {
    // The request may have committed even if its response was lost.
  }

  try {
    const status = await checkStatus();
    if (status.committed) {
      if (status.payloadFingerprint === fingerprint) {
        clearOperation();
        return recoveredResult(status);
      }
      return committedWithDifferentPayload(status);
    }
  } catch {
    // Keep the operation ID so the next attempt can check the same save.
  }
  return { success: false, message: unconfirmedMessage };
}
