/** Print has its own right in Security Setup; Excel, CSV, PDF and JSON are files and need Export. */
export const purposeOf = (format) => (format === "print" ? "print" : "export");

// The rights stored at sign-in, read afresh so that another user in the same tab never gets the last user's.
const storedRights = () => { try { return JSON.parse(localStorage.getItem("permissions") || "null"); } catch { return null; } };

/**
 * permissions: every [module, operation] pair the report needs.
 * A button is only greyed when the right is known to be missing. The server checks every request itself,
 * so when the rights could not be loaded at sign-in the button stays usable and the server decides.
 */
export const maySave = (permissions, format) => {
  const rights = storedRights();
  if (String(localStorage.getItem("role") || "").toUpperCase() === "DISTRIBUTOR_ADMIN" || !rights || !Object.keys(rights).length) return true;
  return permissions.every(([module, operation]) => Boolean(rights[String(module).toLowerCase()]?.[String(operation).toUpperCase()]?.[purposeOf(format)]));
};
export const saveTitle = (allowed, label, format) => (allowed ? `${label}: all rows of this report` : `You do not have the ${format === "print" ? "Print" : "Export"} right for this report. Ask your administrator to tick it in Security Setup.`);
