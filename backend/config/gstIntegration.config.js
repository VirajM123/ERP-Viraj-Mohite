import backendConfig from "../config.js";

export const gstIntegrationConfig = Object.freeze({
  environment: backendConfig.dss.environment,
  baseUrl: backendConfig.dss.baseUrls[backendConfig.dss.environment],
  credentialRef: backendConfig.dss.credentials.credentialRef,
  automaticSubmissionEnabled: backendConfig.dss.enabled,
  registrationVerificationEnabled: Boolean(
    backendConfig.dss.baseUrls[backendConfig.dss.environment]
      && backendConfig.dss.endpoints.registrationVerification
      && backendConfig.dss.endpoints.gstinVerification
  ),
  timeoutMs: backendConfig.dss.requestTimeoutMs,
  retryPolicy: Object.freeze({ maxAttempts: backendConfig.dss.maxAttempts, retryOnTimeout: false }),
  serviceStatus: backendConfig.dss.enabled ? "CONFIGURATION_VALIDATION_REQUIRED" : "DISABLED",
});
