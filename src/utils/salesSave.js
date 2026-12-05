const unconfirmedMessage =
  "The Sales save could not be confirmed. Your entries are still here. Click Save again to check the previous attempt before retrying.";

export async function submitSalesSave({ fetch, apiUrl, storage, scope, body }) {
  const storageKey = `erp:sales-save:pending:${JSON.stringify(scope)}`;
  const payload = JSON.stringify(body);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  let pending;
  try {
    pending = JSON.parse(storage.getItem(storageKey) || "null");
  } catch (error) {
    console.error("Could not read the pending Sales operation:", error);
    return {
      success: false,
      message: "The previous Sales save cannot be verified in this browser. Do not submit a new invoice until it is checked.",
    };
  }
  const operationId = pending?.operationId || crypto.randomUUID();
  const clearOperation = () => {
    try {
      if (JSON.parse(storage.getItem(storageKey) || "null")?.operationId === operationId) {
        storage.removeItem(storageKey);
      }
    } catch (error) {
      console.error("Could not clear the completed Sales operation:", error);
    }
  };
  const checkStatus = async () => {
    const response = await fetch(`${apiUrl}/sales/save-status/${operationId}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if ([401, 403].includes(response.status)) {
      throw new Error("Sign in again or check your permissions to verify the previous Sales save.");
    }
    if (!response.ok) throw new Error(unconfirmedMessage);
    const result = await response.json();
    if (!result.success || typeof result.committed !== "boolean") {
      throw new Error(unconfirmedMessage);
    }
    return result;
  };
  const confirmedResult = (result) => {
    const { committed: _committed, ...savedResult } = result;
    return savedResult;
  };

  if (pending) {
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
      clearOperation();
      if (pending.fingerprint !== fingerprint) {
        return {
          ...confirmedResult(status),
          success: false,
          message: "The previous Sales save was committed. Review that invoice before saving the changed entries.",
        };
      }
      return confirmedResult(status);
    }
    if (pending.fingerprint !== fingerprint) {
      return {
        success: false,
        message: "The previous Sales save is still unconfirmed. Restore its entries before retrying that operation.",
      };
    }
  } else {
    try {
      storage.setItem(storageKey, JSON.stringify({ operationId, fingerprint }));
    } catch (error) {
      console.error("Could not persist the pending Sales operation:", error);
      return {
        success: false,
        message: "The Sales save was not sent because this browser could not preserve its operation ID.",
      };
    }
  }

  try {
    const response = await fetch(`${apiUrl}/sales`, {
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
      return {
        success: false,
        message: result.message || "The Sales save was rejected. Review your entries and try again.",
      };
    }
    if ([401, 403].includes(response.status)) {
      return {
        success: false,
        message: "Your session or permissions changed. Sign in again to verify the previous Sales save.",
      };
    }
  } catch {
    // A failed network request can still have committed.
  }

  try {
    const status = await checkStatus();
    if (status.committed) {
      clearOperation();
      return confirmedResult(status);
    }
  } catch {
    // Keep the operation ID for the next attempt.
  }
  return { success: false, message: unconfirmedMessage };
}
