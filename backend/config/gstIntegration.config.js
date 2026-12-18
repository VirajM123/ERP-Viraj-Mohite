import { dssAuth } from "../config.js";

export const gstIntegrationConfig = Object.freeze({
  baseUrl: dssAuth.dssAuthUrl,
  automaticSubmissionEnabled: false,
  registrationVerificationEnabled: false,
  serviceStatus: "CONTRACT_UNVERIFIED",
});
