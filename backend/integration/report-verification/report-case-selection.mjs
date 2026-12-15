export function parseReportSelection(value, knownReportIds) {
  if (value == null || value === "") return null;
  const ids = new Set(String(value).split(",").map((id) => id.trim()).filter(Boolean));
  const invalid = [...ids].filter((id) => !knownReportIds.has(id));
  if (invalid.length) throw new Error(`Unknown report ID(s): ${invalid.join(", ")}`);
  return ids;
}

export function reportCaseIsSelected(reportId, selectedIds, caseKind = "calculation", selectedKind = "all") {
  return (!selectedIds || selectedIds.has(reportId)) && (selectedKind === "all" || selectedKind === caseKind);
}

export function registerReportCase(testContext, selectedIds, reportId, name, run, caseKind = "calculation", selectedKind = "all") {
  return testContext.test(name, { skip: !reportCaseIsSelected(reportId, selectedIds, caseKind, selectedKind) }, run);
}
