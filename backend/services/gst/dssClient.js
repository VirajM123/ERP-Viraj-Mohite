import { dssAuth } from "../../config.js";

const DSS_ALLOWED_HOSTS = new Set(dssAuth.allowedHosts.map((host) => String(host).toLowerCase()));
const DSS_REQUEST_TIMEOUT_MS = 15_000;
const DSS_ENDPOINTS = Object.freeze({
  einvoice: "/api/invoice/create",
  ewaybill: "/api/eWaybill/createEwaybill",
  ewaybillForIrn: "/api/invoice/ewaybill",
});
const GSTIN_PATTERN = /^\d{2}[A-Z0-9]{13}$/;

export class DssUnavailableError extends Error {
  constructor(
    message = "Automatic GST submission is unavailable: the DSS SDK/API contract is missing. Supplier documentation or assembly metadata must provide the exact registration, generation, authentication and lookup request/response contract.",
    code = "DSS_NOT_CONFIGURED",
  ) {
    super(message);
    this.code = code;
  }
}

export class DssProviderError extends Error {
  constructor(code = "DSS_PROVIDER_ERROR", statusCode = 502, message = "The DSS provider request could not be completed.") {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

const serviceKey = (service) => {
  if (service === "einvoice") return dssAuth.dssAuthKey1;
  if (service === "ewaybill") return dssAuth.dssAuthKey2;
  return "";
};

const createDssAuth = (service, sellerGstin) => {
  const key = serviceKey(service);
  const gstin = String(sellerGstin || "").trim().toUpperCase();
  if (!key || !GSTIN_PATTERN.test(gstin)) return null;
  if (
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    /(?:^|\s)--tls-reject-unauthorized=0(?:\s|$)/.test(process.env.NODE_OPTIONS || "")
  ) return null;

  let parsed;
  try {
    parsed = new URL(dssAuth.dssAuthUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!DSS_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.pathname.replace(/\/+$/, "") !== "/prod") return null;
  return Object.freeze({ url: parsed.href.replace(/\/+$/, ""), key, gstin });
};

const endpointFor = (operation) => {
  return DSS_ENDPOINTS[operation] || null;
};

const requestUrl = (auth, path) => {
  const base = new URL(auth.url);
  const url = new URL(`${base.pathname.replace(/\/+$/, "")}${path}`, base.origin);
  if (url.protocol !== "https:" || !DSS_ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
  return url;
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const providerErrorText = (body) => {
  const roots = [body, body?.data, body?.Data].filter((value) => value && typeof value === "object");
  for (const root of roots) {
    const details = Array.isArray(root.ErrorDetails) ? root.ErrorDetails[0] : root.ErrorDetails;
    const errors = root.errors && typeof root.errors === "object" ? root.errors : null;
    const error = root.error && typeof root.error === "object" ? root.error : null;
    const candidates = [
      errors?.errorname, errors?.errorName, errors?.message,
      error?.errorname, error?.errorName, error?.message,
      root.message, root.ErrorMessage, root.error_description, details?.ErrorMessage, details?.errorMessage,
    ];
    const found = candidates.find((value) => typeof value === "string" && value.trim());
    if (found) return found.trim();
  }
  if (typeof body === "string" && body.trim() && !/^[\[{]/.test(body.trim())) return body.trim();
  return "";
};

const safeProviderErrorText = (body, auth) => {
  let message = providerErrorText(body);
  if (!message) return "The DSS provider rejected the request.";
  if (auth?.key) message = message.replace(new RegExp(escapeRegex(auth.key), "gi"), "[REDACTED]");
  if (auth?.gstin) message = message.replace(new RegExp(escapeRegex(auth.gstin), "gi"), "[REDACTED_GSTIN]");
  return message
    .replace(/(authorization|auth|api[_\s-]?key|dss[-\s]*subscription[-\s]*key|password|token)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/\b\d{2}[A-Z0-9]{13}\b/gi, "[REDACTED_GSTIN]")
    .replace(/https?:\/\/[^\s"'})]+/gi, "[REDACTED_URL]")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 300);
};

export const getDssResponseErrorMessage = (response, { service, sellerGstin } = {}) => {
  const auth = createDssAuth(service, sellerGstin);
  return safeProviderErrorText(response, auth);
};

const requestDss = async ({ service, operation, sellerGstin, payload }) => {
  const auth = createDssAuth(service, sellerGstin);
  const path = endpointFor(operation);
  const url = auth && path ? requestUrl(auth, path) : null;
  if (!auth || !url) {
    throw new DssUnavailableError();
  }
  const headers = {
    Accept: "application/json",
    "dss-Subscription-Key": auth.key,
    gstin: auth.gstin,
  };
  const options = { method: "POST", headers, redirect: "error" };
  headers["Content-Type"] = "application/json";
  options.body = JSON.stringify(payload);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DSS_REQUEST_TIMEOUT_MS);
  options.signal = controller.signal;
  try {
    const response = await fetch(url, options);
    let result;
    try {
      result = await response.json();
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      if (response.ok) throw new DssProviderError("DSS_INVALID_RESPONSE", 502);
      result = null;
    }
    if (!response.ok) {
      throw new DssProviderError(
        "DSS_PROVIDER_ERROR",
        502,
        safeProviderErrorText(result, auth),
      );
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new DssProviderError("DSS_INVALID_RESPONSE", 502);
    }
    return result;
  } catch (error) {
    if (error instanceof DssProviderError) throw error;
    if (error?.name === "AbortError") {
      throw new DssProviderError("DSS_TIMEOUT", 504, "The DSS provider request timed out.");
    }
    throw new DssProviderError("DSS_NETWORK_ERROR", 502, "The DSS provider could not be reached.");
  } finally {
    clearTimeout(timeout);
  }
};

export const verifyDssGstin = async () => {
  throw new DssUnavailableError(
    "DSS taxpayer lookup remains disabled until its request parameter contract is verified.",
    "DSS_CONTRACT_UNVERIFIED",
  );
};

export const submitDssDocument = async ({ service = "einvoice", operation = "einvoice", sellerGstin, payload } = {}) => {
  if (!endpointFor(operation)) throw new DssUnavailableError("This DSS operation is not documented and remains disabled.");
  if (!createDssAuth(service, sellerGstin)) throw new DssUnavailableError();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("A DSS document object is required.");
  }
  return requestDss({
    service,
    operation,
    sellerGstin,
    payload,
  });
};

export const getDssIrn = async ({ irn }) => {
  if (!String(irn || "").trim()) throw new TypeError("IRN is required.");
  throw new DssUnavailableError(
    "DSS IRN lookup remains disabled until its request parameter contract is verified.",
    "DSS_CONTRACT_UNVERIFIED",
  );
};

export const getDssIrnByDocument = async ({ documentType, documentNumber, documentDate }) => {
  if (![documentType, documentNumber, documentDate].every((value) => String(value || "").trim())) {
    throw new TypeError("Document type, number and date are required.");
  }
  throw new DssUnavailableError(
    "DSS document reconciliation remains disabled until its complete request parameter contract is verified.",
    "DSS_CONTRACT_UNVERIFIED",
  );
};

export const getDssEwayBillByIrn = async ({ irn }) => {
  if (!String(irn || "").trim()) throw new TypeError("IRN is required.");
  throw new DssUnavailableError(
    "DSS E-Way Bill lookup remains disabled until its request parameter contract is verified.",
    "DSS_CONTRACT_UNVERIFIED",
  );
};

export async function dssRegistrationStatus(auth = null, firm = null) {
  if (!auth?.distributorId || !auth?.firmId) {
    return { status: "NOT_CONFIGURED", automaticSubmissionEnabled: false };
  }
  if (!firm || firm.isActive === false) {
    return { status: "NOT_REGISTERED", automaticSubmissionEnabled: false };
  }
  const sellerGstin = String(firm?.gstNo || "").trim().toUpperCase();
  if (!GSTIN_PATTERN.test(sellerGstin)) {
    return { status: "INVALID_GSTIN", automaticSubmissionEnabled: false };
  }
  if (!dssAuth.dssAuthKey1 && !dssAuth.dssAuthKey2) {
    return { status: "NOT_CONFIGURED", automaticSubmissionEnabled: false };
  }
  return {
    status: "CONTRACT_UNVERIFIED",
    automaticSubmissionEnabled: false,
    einvoiceRegistered: false,
    ewayBillRegistered: false,
  };
}
