const truthy = (value) => /^(1|true|yes|on)$/i.test(String(value || "").trim());
const cleanUrl = (value) => String(value || "").trim().replace(/\/+$/, "");

const parseJsonMap = (value) => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const backendConfig = Object.freeze({
  dss: Object.freeze({
    enabled: truthy(process.env.DSS_ENABLED),
    environment: ["sandbox", "production"].includes(String(process.env.DSS_ENVIRONMENT || "").trim().toLowerCase())
      ? String(process.env.DSS_ENVIRONMENT).trim().toLowerCase()
      : "sandbox",
    productionEnabled: truthy(process.env.DSS_PRODUCTION_ENABLED),
    baseUrls: Object.freeze({
      sandbox: cleanUrl(process.env.DSS_SANDBOX_BASE_URL),
      production: cleanUrl(process.env.DSS_PRODUCTION_BASE_URL),
    }),
    endpoints: Object.freeze({
      authentication: String(process.env.DSS_AUTH_ENDPOINT || "").trim(),
      registrationVerification: String(process.env.DSS_REGISTRATION_ENDPOINT || "").trim(),
      gstinVerification: String(process.env.DSS_GSTIN_VERIFICATION_ENDPOINT || "").trim(),
      generateEInvoice: String(process.env.DSS_EINVOICE_ENDPOINT || "").trim(),
      generateEWayBill: String(process.env.DSS_EWAYBILL_ENDPOINT || "").trim(),
      generateCombined: String(process.env.DSS_COMBINED_ENDPOINT || "").trim(),
      getIRN: String(process.env.DSS_IRN_LOOKUP_ENDPOINT || "").trim(),
      getEWayBill: String(process.env.DSS_EWAYBILL_LOOKUP_ENDPOINT || "").trim(),
      reconciliation: String(process.env.DSS_RECONCILIATION_ENDPOINT || "").trim(),
    }),
    credentials: Object.freeze({
      credentialRef: String(process.env.DSS_CREDENTIAL_REF || "").trim(),
      clientId: String(process.env.DSS_CLIENT_ID || "").trim(),
      clientSecret: String(process.env.DSS_CLIENT_SECRET || "").trim(),
      apiKey: String(process.env.DSS_API_KEY || "").trim(),
    }),
    requestTimeoutMs: Math.max(1000, Number(process.env.DSS_TIMEOUT_MS || 15000)),
    registrationVerificationTtlMs: Math.max(60000, Number(process.env.DSS_REGISTRATION_TTL_MS || 300000)),
    maxAttempts: Math.max(0, Number(process.env.DSS_MAX_ATTEMPTS || 0)),
    firms: Object.freeze(parseJsonMap(process.env.DSS_FIRM_MAPPINGS).map((firm) => Object.freeze({
      distributorId: String(firm.distributorId || "").trim(),
      firmId: String(firm.firmId || "").trim(),
      gstin: String(firm.gstin || "").trim().toUpperCase(),
      autoEInvoiceEnabled: truthy(firm.autoEInvoiceEnabled),
      autoEWayBillEnabled: truthy(firm.autoEWayBillEnabled),
      credentialRef: String(firm.credentialRef || "").trim(),
      environment: ["sandbox", "production"].includes(String(firm.environment || "").trim().toLowerCase())
        ? String(firm.environment).trim().toLowerCase()
        : "sandbox",
    }))),
  }),
});

export default backendConfig;
