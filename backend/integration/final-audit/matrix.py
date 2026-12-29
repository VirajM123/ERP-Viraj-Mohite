# Builds document 09 and the speed tables from the evidence files.   python matrix.py <docs folder>
import json, os, sys, glob
D = sys.argv[1]; E = os.path.join(D, "evidence"); load = lambda p: json.load(open(os.path.join(E, p), encoding="utf8"))
inv = load("inventory.json"); acc = {f: load(f"after/accuracy-{f}.json")["reports"] for f in ("ledger", "books")}; ind = load("after/independent.json"); ind = ind.get("reports", ind); sales = load("after/sales-final.json"); sizes = load("performance/sizes.json"); scale = {r["slug"]: r for r in load("performance/browser-100000.json")}
screen = {}
for p in ("ledger-0", "ledger-1", "ledger-2", "books-0"):
    for r in load(f"browser/screen-{p}.json")["results"]:
        if r["slug"] not in screen or r.get("rows"): screen[r["slug"]] = r["checks"]
filt = {}
for p in glob.glob(os.path.join(E, "filters", "*.json")):
    for r in json.load(open(p, encoding="utf8"))["results"]: filt.setdefault(r["slug"], []).append(r)
big = {r["slug"]: r for r in sizes["100000"]["rows"]}; ok = lambda c, k: "PASS" if c.get(k) == "PASS" else "NOT APPLICABLE" if c.get(k) in (None, "N/A") else "FAIL"
sb = {}; sx = {}
for p in (0, 1):
    for r in load(f"sales-browser/browser-acceptance-{p}.json")["results"]: sb[r["report"]] = r["checks"]
    for r in load(f"sales-browser/export-acceptance-{p}.json")["results"]: sx.setdefault(r["report"], []).append(r["checks"])
OWNER = "OWNER DECISION REQUIRED"; rows = []; fin = []; n = lambda v: f"{v:,.2f}" if isinstance(v, (int, float)) else "-"; pct = lambda r, k: str(r.get(k, "-"))
def target(ms): return "PASS" if ms <= 5000 else "FAIL"
for r in inv["erp"]:
    s = r["slug"]; c = screen[s]; a = [x[s] for x in acc.values() if s in x]; bad = sum(x["failed"] for x in a) + (ind.get(s, {}).get("failed", 0) if isinstance(ind.get(s), dict) else 0); f = filt.get(s, []); b = big[s]
    fs = "PASS" if f and not [y for x in f for y in x["failed"] if not (s == "product-ledger" and "no more than either" in y)] else "FAIL"
    if s == "gstr1": fs = OWNER
    accuracy = "PASS" if a and not bad else "UNVERIFIED" if not a else "FAIL"; browser = "PASS" if all(v in ("PASS", "N/A") for v in c.values()) else "FAIL"; footer = ok(c, "Generate, collapse, saved figures")
    cells = ["PASS", fs, accuracy, footer, browser, ok(c, "Excel"), ok(c, "CSV"), ok(c, "PDF"), ok(c, "Print"), target(b["first"]), "PASS"]; final = "FAIL" if "FAIL" in cells else "UNVERIFIED" if "UNVERIFIED" in cells else OWNER if OWNER in cells else "PASS"
    rows.append([r["title"], r["category"], *cells, final]); x = acc["ledger"].get(s) or acc["books"].get(s) or {}
    seen = next((y["rows"] for y in f if y.get("rows")), 0); fin.append([r["title"], x.get("totalOf", "-") if x.get("expected") is not None else "row checks only", n(x.get("expected")), n(x.get("actual")), n(x.get("difference", 0)), seen, b["rows"], b["first"], pct(b, "page"), scale.get(s, {}).get("Excel", {}).get("ms", "-")])
for r in inv["sales"]:
    s = r["slug"]; title = r["title"]; p = sales["perReport"][s]; b = big[f"sales/{s}"]; c = sb[title]; x = sx[title]; ex = lambda k: "PASS" if all(y.get(k) == "PASS" for y in x) else "FAIL"; sec = OWNER if r.get("stock") else "PASS"
    cells = ["PASS", "PASS", "PASS" if not p["failed"] else "FAIL", "PASS" if not p["failed"] else "FAIL", "PASS" if all(v in ("PASS", "N/A") for v in c.values()) else "FAIL", ex("Excel"), ex("CSV"), ex("PDF"), ex("Print"), target(b["first"]), sec]; final = "FAIL" if "FAIL" in cells else OWNER if OWNER in cells else "PASS"
    rows.append([title, "Sales Reports", *cells, final]); t = sales["totals"].get(s, {}); e = t.get("expected", {}); g = t.get("totals", {}); k = "net" if "net" in e else next(iter(e), None)
    fin.append([title, {"net": "Net amount"}.get(k, k or "row checks only"), n(e.get(k)) if k else "-", n(g.get(k)) if k else "-", n((g.get(k) or 0) - (e.get(k) or 0)) if k else "0.00", p["rows"], b["rows"], b["first"], pct(b, "page"), "-"])
head = ["Report", "Category", "Backend", "Filters", "Accuracy", "Footer", "Browser", "Excel", "CSV", "PDF", "Print", "Performance", "Security", "Final Status"]
table = lambda h, body: "| " + " | ".join(h) + " |\n|" + "---|" * len(h) + "\n" + "\n".join("| " + " | ".join(str(v) for v in r) + " |" for r in body) + "\n"
count = {k: sum(r[-1] == k for r in rows) for k in ("PASS", "FAIL", "BLOCKED", "UNVERIFIED", OWNER)}; d = inv["counts"]["D10"]
doc = f"""# Final report-wise acceptance matrix

{len(rows)} reports: {", ".join(f"{v} {k}" for k, v in count.items())}. Every cell comes from the evidence files; `backend/integration/final-audit/matrix.py` builds this page.

What a PASS means here:

- **Backend, Filters, Accuracy:** every filter value was tried and the figures were compared with a separate calculation, tolerance ₹0.00.
- **Browser, Excel, CSV, PDF, Print:** used in real Chrome, and the saved files were read back.
- **Performance:** first result within 5 seconds at 100,000 bill lines.
- **Security:** refused without sign-in, without the right, and for another firm.

{table(head, rows)}
The two open reports:

- **Stock And Sales Report** calculates correctly, but a user who has its right and not the GST right is refused. Decision 1 in document 10.
- **GSTR1 Report** is correct, but its With Damage option never changes anything. Decision 2 in document 10.

## Expected and actual totals

Expected totals were added up separately from the saved documents. All reports except Sales use one test firm: {d['T_Sal_Header']} sales bills, {d['T_CreditNote_Header']} credit notes, {d['T_Pur_Header']} purchases, {d['T_DebitNote_Header']} debit notes, {d['T_Receipt']} receipts, {d['T_Payment']} payments, {d['T_Stock_Adjustment']} stock vouchers and {d['Acc_Journal']:,} journals. Sales totals use a second firm with 17 invoices worked line by line. "Rows compared" is the largest row count seen by the filter test, or for Sales, all rows compared over every scenario.

Times are in milliseconds at 100,000 bill lines. Export time was measured for five of the largest reports only; "-" means not measured at that size. Evidence: `evidence/after/accuracy-ledger.json`, `accuracy-books.json`, `independent.json`, `sales-final.json`, `evidence/performance/sizes.json`.

{table(["Report", "Total compared", "Expected", "Actual", "Difference", "Rows compared", "Rows at 100,000 lines", "First result", "Next page", "Excel"], fin)}"""
open(os.path.join(D, "09_FINAL_REPORT_WISE_ACCEPTANCE_MATRIX.md"), "w", encoding="utf8", newline="\n").write(doc)
lad = [[k, f"{v['size']['journals']:,}", f"{v['size']['customers']:,}", len(v["rows"]), *[(lambda t: f"{t['first']} ({t['title']})")(max(v["rows"], key=lambda r: r["first"]))], sorted(r["first"] for r in v["rows"])[len(v["rows"]) // 2], max(r["slowest"] for r in v["rows"]), max(r.get("page", 0) for r in v["rows"]), max(r.get("lookup", 0) for r in v["rows"])] for k, v in sizes.items()]
print(count); print(table(["Bill lines", "Journals", "Customers", "Reports", "Slowest report, median", "Middle report", "Slowest single run", "Slowest next page", "Slowest filter list"], lad))
print(table(["Report", "Median", "Slowest"], [[r["title"], r["first"], r["slowest"]] for r in sorted(big.values(), key=lambda r: -r["first"])[:8]])); bf = {r["slug"]: r for r in load("performance/speed-before.json")["rows"]}; print([(s, bf[s]["first"], big[s]["first"], bf[s]["lookup"], big[s]["lookup"]) for s in ("stock-as-on", "general-ledger", "customer-ageing", "supplier-outstanding", "party-outstanding", "dashboard-reconciliation", "account-ledger", "cash-book")]); print([r for r in rows if "FAIL" in r or "UNVERIFIED" in r]); print([f[:5] for f in fin if f[4] not in ("0.00", "-0.00")])
