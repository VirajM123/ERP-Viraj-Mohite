import jwt from "jsonwebtoken";

// Desktop Import may keep old numbers, missing bills and closed accounts. Those
// exceptions apply only to a request that carries a grant the server issued to
// this user and firm for this one endpoint; a "_desktopImport" marker alone, or
// a grant of another user, firm or voucher type, is refused.
const options = { issuer: "fmcg-erp", audience: "fmcg-erp-desktop-import" };
export const DESKTOP_IMPORT_GRANT_HEADER = "X-Desktop-Import-Grant";
export const DESKTOP_IMPORT_GRANT_MINUTES = 120;

export const issueDesktopImportGrant = ({ userId, distributorId, firmId }, endpoint) => jwt.sign(
  { userId: String(userId), distributorId: String(distributorId), firmId: String(firmId), endpoint },
  process.env.JWT_SECRET, { ...options, algorithm: "HS256", expiresIn: DESKTOP_IMPORT_GRANT_MINUTES * 60 },
);

export const hasDesktopImportGrant = (req) => {
  try {
    const grant = jwt.verify(String(req.get(DESKTOP_IMPORT_GRANT_HEADER) || ""), process.env.JWT_SECRET, { ...options, algorithms: ["HS256"] });
    return grant.userId === String(req.auth.userId) && grant.distributorId === String(req.auth.distributorId) &&
      grant.firmId === String(req.auth.firmId) && grant.endpoint === req.path.replace(/\/+$/, "");
  } catch { return false; }
};
