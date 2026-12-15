export function evaluateAcceptance({ inventoryCount, selectedCount, results, mode, selectedReport, manifestComplete = true }) {
  if (!Number.isInteger(inventoryCount) || inventoryCount < 1 || !Number.isInteger(selectedCount) || selectedCount < 1) {
    return { exitCode: 2, reason: "Authoritative report inventory is empty or missing." };
  }
  if (!manifestComplete) {
    return { exitCode: 2, reason: "Execution manifest is incomplete." };
  }
  if (!Array.isArray(results) || results.length !== selectedCount) {
    return { exitCode: 2, reason: "Missing execution evidence for selected reports." };
  }
  if (results.some((item) => item.evidence == null)) {
    return { exitCode: 2, reason: "Missing execution evidence metadata." };
  }
  if (results.some((item) => item.testsFailed > 0 || item.overall === "FAILED")) {
    return { exitCode: 1, reason: "One or more mandatory report cases failed." };
  }
  if (["all", "acceptance", "closure", "final"].includes(mode)) {
    const incomplete = results.filter((item) =>
      item.overall !== "PASS"
      || item.calculation !== "PASS"
      || item.filters !== "PASS"
      || item.browser !== "PASS"
      || (item.exports !== "PASS" && !(item.exports === "NOT APPLICABLE" && item.notApplicableReason))
      || item.evidence.length === 0
    );
    if (incomplete.length > 0) {
      return {
        exitCode: 2,
        reason: "One or more mandatory cases are pending, blocked, missing or invalidated.",
        incomplete: incomplete.map((item) => item.reportId),
      };
    }
  }
  if (results.some((item) => ["NOT TESTED", "BLOCKED", "PENDING"].includes(item.overall))) {
    return { exitCode: 2, reason: "One or more selected report cases are pending or blocked." };
  }
  if (selectedReport && results.length !== 1) {
    return { exitCode: 2, reason: "Selected report has no executable evidence." };
  }
  return { exitCode: 0, reason: "All applicable executable cases passed." };
}
