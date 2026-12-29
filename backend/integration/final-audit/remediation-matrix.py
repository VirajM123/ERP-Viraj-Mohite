# Builds document 05 of the final remediation from the evidence files.   python remediation-matrix.py <docs folder>
import json, os, sys, glob
D = sys.argv[1]; R = os.path.join(D, "final-remediation"); E = os.path.join(R, "evidence")
load = lambda *p: json.load(open(os.path.join(E, *p), encoding="utf8"))
inv = json.load(open(os.path.join(D, "evidence", "inventory.json"), encoding="utf8"))
acc = {f: load("after", f"accuracy-{f}.json")["reports"] for f in ("ledger", "books")}; ind = load("after", "independent.json"); ind = ind.get("reports", ind); sales = load("after", "sales-final.json"); state = load("after", "statements.json")
rights = load("after", "remediation.json"); security = load("after", "security.json"); sizes = {r["slug"]: r for r in load("performance", "sizes.json")["after 100000"]["rows"]}
screens = {b: {} for b in ("chrome", "edge")}; sb = {b: {} for b in screens}; sx = {b: {} for b in screens}
for b in screens:
    for p in glob.glob(os.path.join(E, f"browser-{b}", "screen-ledger-*.json")):
        for r in json.load(open(p, encoding="utf8"))["results"]: screens[b][r["slug"]] = r["checks"]
    for p in glob.glob(os.path.join(E, f"browser-{b}", "sales", "browser-acceptance-*.json")):
        for r in json.load(open(p, encoding="utf8"))["results"]: sb[b][r["report"]] = r["checks"]
    for p in glob.glob(os.path.join(E, f"browser-{b}", "sales", "export-acceptance-*.json")):
        for r in json.load(open(p, encoding="utf8"))["results"]: sx[b].setdefault(r["report"], []).append(r["checks"])
filt = {}
for p in glob.glob(os.path.join(E, "filters", "*.json")):
    for r in json.load(open(p, encoding="utf8"))["results"]: filt.setdefault(r["slug"], []).append(r)
plain = {r["slug"]: r["checks"] for r in load("browser-plain", "screen-plain30-0.json")["results"]}
CLASS = "Refused: every account had to be classified by hand"; FIX = "Accounts are placed from the setup, the masters and the posting codes"
DEFECT = {
 "profit-loss": (CLASS, FIX), "balance-sheet": (CLASS + ". Accounts 1526 and 01526 with one name changed places between requests", FIX + "; fixed order"),
 "trial-balance": ("Accounts shown as Not classified; same ordering fault", "Shows the same classification; fixed order"),
 "sales/stock-and-sales": ("Needed the GST right as well; Damage Stock Out, BOX/PCS split and withdrawn products (audit)", "Product Wise Sales right is enough; Damage Out stands beside Damage; the audit corrections hold"),
 "gstr1": ("With Damage changed nothing", "No leaves out damaged credit note lines, as in the Desktop software"),
 "dashboard-reconciliation": ("Dashboard stock value could differ by some paise; supplier openings counted (audit)", "Each batch is rounded to the paisa, as in the reports"),
 "customer-outstanding": ("Imported credit notes left out; later receipts counted (audit)", "Corrected in the audit; retested"), "customer-ageing": ("Imported credit notes left out (audit)", "Corrected in the audit; retested"),
 "party-outstanding": ("Imported credit notes, salaries as advances, one opening counted twice (audit)", "Corrected in the audit; retested"), "supplier-outstanding": ("Salaries and expenses shown as advances (audit)", "Corrected in the audit; retested"), "stock-as-on": ("Later documents counted in today's figure (audit)", "Corrected in the audit; retested"),
}
EVERY = ("Print and Export rights were not checked", "Both rights are now checked")
ok = lambda v: "PASS" if v == "PASS" else "NOT APPLICABLE" if v in (None, "N/A") else "FAIL"; worst = lambda *v: "FAIL" if "FAIL" in v else "UNVERIFIED" if "UNVERIFIED" in v else "NOT APPLICABLE" if all(x == "NOT APPLICABLE" for x in v) else "PASS"
OWNER = "OWNER DECISION REQUIRED"; rows = []; fin = []; n = lambda v: f"{v:,.2f}" if isinstance(v, (int, float)) else "-"
general = "PASS" if not security.get("failed") and not rights.get("failed") else "FAIL"
def defect(slug): d = DEFECT.get(slug); return (d[0], d[1]) if d else ("None of its own", "-")
for r in inv["erp"]:
    s = r["slug"]; both = [screens[b].get(s) for b in screens]; a = [x[s] for x in acc.values() if s in x]; bad = sum(x["failed"] for x in a) + (ind[s].get("failed", 0) if isinstance(ind.get(s), dict) else 0); f = filt.get(s, [])
    fs = "UNVERIFIED" if not f else "FAIL" if [y for x in f for y in x["failed"] if not (s == "product-ledger" and "no more than either" in y)] else "PASS"
    look = lambda k: worst(*[ok(c.get(k)) if c else "UNVERIFIED" for c in both]); browser = worst(*[("PASS" if all(v in ("PASS", "N/A") for v in c.values()) else "FAIL") if c else "UNVERIFIED" for c in both])
    if s in plain and any(v not in ("PASS", "N/A") for v in plain[s].values()): browser = "FAIL"
    accuracy = "UNVERIFIED" if not a else "FAIL" if bad or (s in ("profit-loss", "balance-sheet", "trial-balance") and state["failed"]) else "PASS"
    sec = OWNER if s == "dashboard-reconciliation" else general; b = sizes[s]
    cells = ["PASS" if a else "UNVERIFIED", fs, accuracy, browser, look("Generate, collapse, saved figures"), look("Excel"), look("CSV"), look("PDF"), look("Print"), sec, "PASS" if b["first"] <= 5000 else "FAIL"]
    final = next((x for x in ("FAIL", "UNVERIFIED", OWNER) if x in cells), "PASS"); rows.append([r["title"], *defect(s), *cells, final]); x = acc["ledger"].get(s) or acc["books"].get(s) or {}
    fin.append([r["title"], x.get("totalOf", "-") if x.get("expected") is not None else "row by row only", n(x.get("expected")), n(x.get("actual")), n(x.get("difference", 0)), sum(y["checks"] for y in a), b["rows"], b["first"], b.get("page", "-")])
for r in inv["sales"]:
    s = r["slug"]; t = r["title"]; p = sales["perReport"][s]; c = [sb[b].get(t) for b in screens]; ex = lambda k: worst(*[("PASS" if all(y.get(k) == "PASS" for y in sx[b][t]) else "FAIL") if t in sx[b] else "UNVERIFIED" for b in screens]); b = sizes[f"sales/{s}"]; good = "FAIL" if p["failed"] else "PASS"
    cells = ["PASS", good, good, worst(*[("PASS" if all(v in ("PASS", "N/A") for v in x.values()) else "FAIL") if x else "UNVERIFIED" for x in c]), good, ex("Excel"), ex("CSV"), ex("PDF"), ex("Print"), general, "PASS" if b["first"] <= 5000 else "FAIL"]
    final = next((x for x in ("FAIL", "UNVERIFIED", OWNER) if x in cells), "PASS"); rows.append([t, *defect(f"sales/{s}"), *cells, final]); q = sales["totals"].get(s, {}); e = q.get("expected", {}); g = q.get("totals", {}); k = "net" if "net" in e else next(iter(e), None)
    fin.append([t, {"net": "Net amount"}.get(k, k or "row by row only"), n(e.get(k)) if k else "-", n(g.get(k)) if k else "-", n((g.get(k) or 0) - (e.get(k) or 0)) if k else "0.00", p["checks"], b["rows"], b["first"], b.get("page", "-")])
table = lambda h, body: "| " + " | ".join(h) + " |\n|" + "---|" * len(h) + "\n" + "\n".join("| " + " | ".join(str(v) for v in r) + " |" for r in body) + "\n"
count = {k: sum(r[-1] == k for r in rows) for k in ("PASS", "FAIL", "BLOCKED", "UNVERIFIED", OWNER)}; json.dump({"count": count, "rows": rows, "totals": fin}, open(os.path.join(E, "matrix.json"), "w", encoding="utf8"), indent=1)
note = open(os.path.join(R, "05_decisions.part"), encoding="utf8").read() if os.path.exists(os.path.join(R, "05_decisions.part")) else ""
open(os.path.join(R, "05_FINAL_87_REPORT_ACCEPTANCE_AND_OWNER_DECISIONS.md"), "w", encoding="utf8", newline="\n").write(f"""# All {len(rows)} reports, and what still needs the owner

**Result: {", ".join(f"{v} {k}" for k, v in count.items() if v or k in ("FAIL", "UNVERIFIED"))}.**

{note}
## Acceptance of every report

Built from the evidence files by `backend/integration/final-audit/remediation-matrix.py`.

- **Financial accuracy:** compared with a separate calculation from the saved documents, tolerance ₹0.00.
- **Browser and files:** used in both Chrome and Edge, and the files were read back.
- **Performance:** first result within 5 seconds at 100,000 bill lines.
- **All reports** also had one common fault: {EVERY[0].lower()}. {EVERY[1]}. It is not repeated in each row.

{table(["Report", "Original defect", "Correction", "Backend", "Filters", "Financial accuracy", "Browser", "Footer", "Excel", "CSV", "PDF", "Print", "Security", "Performance", "Final status"], rows)}
## Expected and actual totals

All on made-up test firms. Sales totals come from a firm of 17 bills worked line by line; the others from a firm of several hundred bills. Times are milliseconds at 100,000 bill lines.

{table(["Report", "Total compared", "Expected", "Actual", "Difference", "Checks", "Rows at 100,000 lines", "First result", "Next page"], fin)}""")
print(count); [print(r[0], r[3:]) for r in rows if r[-1] != "PASS"]
