export const dssAuth = Object.freeze({
  dssAuthUrl: "https://einv.dsserp.in/prod",
  allowedHosts: Object.freeze(["einv.dsserp.in"]),
  dssAuthKey1: process.env.DSS_AUTH_KEY_1 || "",
  dssAuthKey2: process.env.DSS_AUTH_KEY_2 || "",
});

export const backendConfig = Object.freeze({ dssAuth });

export default backendConfig;
