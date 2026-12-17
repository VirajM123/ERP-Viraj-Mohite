// Keep parser, router and database exceptions out of public responses.
export const apiErrorHandler = (error, req, res, next) => {
  const requestPath = String(req?.originalUrl || req?.path || "").split("?")[0].replace(/\/+$/, "");
  if (requestPath === "/api/settle-load/save") {
    const frames = String(error?.stack || "").split("\n").slice(1, 5)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[MONGODB_URI]").replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "[REDACTED]").slice(0, 300));
    const message = String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[MONGODB_URI]").replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "[REDACTED]").slice(0, 500);
    console.error(JSON.stringify({
      event: "settlement.save.failure",
      requestId: req.id || req.requestId || res.getHeader("X-Request-Id"),
      operationId: req.get?.("Idempotency-Key"),
      executionStage: "global-error-handler",
      transactionOutcome: "unknown",
      exceptionName: error?.name || "Error",
      sanitizedExceptionMessage: message,
      frames,
    }));
  }
  if (res.headersSent) return next(error);
  const failures = {
    "entity.parse.failed": [400, "INVALID_JSON", "Request body must contain valid JSON."],
    "entity.too.large": [413, "PAYLOAD_TOO_LARGE", "Request body is too large."],
    "CORS_ORIGIN_DENIED": [403, "CORS_ORIGIN_DENIED", "This website origin is not allowed."],
  };
  const [status, code, message] = failures[error?.type] || failures[error?.code] ||
    (error?.code === 11000
      ? [409, "DUPLICATE_RECORD", "This record already exists."]
      : [500, "INTERNAL_ERROR", "The request could not be completed."]);
  return res.status(status).json({ success: false, code, message });
};
