import backendConfig from "../../config.js";

export class DssUnavailableError extends Error {
  constructor() {
    super("Automatic GST submission is unavailable because genuine DSS documentation and authorized credentials are not configured.");
    this.code = "DSS_NOT_CONFIGURED";
  }
}

export async function dssRegistrationStatus(auth = null, firm = null) {
  const dss = backendConfig.dss;
  if (!dss.enabled) return { status: "NOT_CONFIGURED", environment: dss.environment, automaticSubmissionEnabled: false };
  if (dss.environment === "production" && !dss.productionEnabled) {
    return { status: "DISABLED", environment: dss.environment, automaticSubmissionEnabled: false };
  }
  if (!auth?.distributorId || !auth?.firmId) {
    return { status: "NOT_CONFIGURED", environment: dss.environment, automaticSubmissionEnabled: false };
  }
  const mapping = dss.firms.find((item) =>
    item.distributorId === String(auth.distributorId)
    && item.firmId === String(auth.firmId)
  );
  if (!mapping) return { status: "NOT_REGISTERED", environment: dss.environment, automaticSubmissionEnabled: false };
  const sellerGstin = String(firm?.gstNo || "").trim().toUpperCase();
  if (!sellerGstin || sellerGstin !== mapping.gstin) {
    return { status: "GSTIN_MISMATCH", environment: dss.environment, automaticSubmissionEnabled: false };
  }
  if (!mapping.autoEInvoiceEnabled && !mapping.autoEWayBillEnabled) {
    return { status: "DISABLED", environment: dss.environment, automaticSubmissionEnabled: false };
  }
  const baseUrl = dss.baseUrls[dss.environment];
  if (!baseUrl || !dss.endpoints.registrationVerification || !dss.endpoints.gstinVerification) {
    return { status: "NOT_CONFIGURED", environment: dss.environment, automaticSubmissionEnabled: false };
  }
  return {
    status: "VERIFICATION_REQUIRED",
    environment: dss.environment,
    automaticSubmissionEnabled: false,
  };
}

export async function submitDssDocument() {
  throw new DssUnavailableError();
}
