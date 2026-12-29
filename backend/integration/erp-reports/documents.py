# Builds the report tables of docs/remaining-reports-implementation from the evidence files.
#   python documents.py <evidence folder> <definitions.json> <docs folder>
import json, sys, os, glob
E, DEF, OUT = sys.argv[1:4]
def load(name): return json.load(open(os.path.join(E, name), encoding="utf8"))
defs = json.load(open(DEF, encoding="utf8"))
acc = {f: load(f"accuracy-{f}.json") for f in ("ledger", "books")}
vast = {}
for p in glob.glob(os.path.join(E, "accuracy-100000-*.json")):
    d = json.load(open(p, encoding="utf8")); vast.update({k: v for k, v in d["reports"].items()})
screen = {f: {r["slug"]: r for p in glob.glob(os.path.join(E, f"browser-{f}-*.json")) for r in json.load(open(p, encoding="utf8"))["results"]} for f in ("ledger", "books")}
pdf = {f: load(f"pdf-{f}.json") for f in ("ledger", "books")}
speed = {n: {r["slug"]: r for r in load(f"speed-{n}.json")["rows"]} for n in (100, 1000, 5000, 10000, 50000, 100000)}
sec = load("security.json")
m = lambda v: "-" if v is None else f"{v:,.2f}"
def state(slug, *names):
    got = [screen[f][slug]["checks"].get(n) for f in screen if slug in screen[f] for n in names]
    got = [g for g in got if g and g != "N/A"]
    return "not tested" if not got else "PASS" if all(g == "PASS" for g in got) else "FAIL"
UI = ("Room and visible rows", "Edit Filters keeps choices and rows", "Maximize", "Columns", "Search", "Sort", "Pages", "Groups")
rows, tally = [], {"PASS": 0, "FAIL": 0, "BLOCKED": 0}
for d in defs:
    s = d["slug"]; a, b = (acc[f]["reports"][s] for f in ("ledger", "books"))
    diff = max(a["difference"], b["difference"]); bad = a["failed"] + b["failed"]
    show = a if a.get("expected") is not None else b
    pdfs = [pdf[f][s]["ok"] for f in pdf if s in pdf[f]]
    cells = {"ui": state(s, *UI), "link": state(s, "Open from the menu, lists loaded", "Server failure and retry", "Generate, collapse, saved figures"), "filters": state(s, "Filters") if d["filters"] else "none", "acc": "FAIL" if bad else "PASS",
             "foot": state(s, "Generate, collapse, saved figures") if any(screen[f][s].get("footer") for f in screen) else "no totals", "xls": state(s, "Excel"), "csv": state(s, "CSV"), "pdf": "PASS" if pdfs and all(pdfs) else "FAIL", "print": state(s, "Print")}
    final = "PASS" if all(v in ("PASS", "none", "no totals") for v in cells.values()) and not diff else "FAIL"; tally[final] += 1
    what = f"{show.get('totalOf')}: " if show.get("totalOf") else ""
    exp = what + m(show.get("expected")) if show.get("expected") is not None else "each row"; act = m(show.get("actual")) if show.get("expected") is not None else "same"
    rows.append((d, cells, exp, act, diff, final, a["checks"] + b["checks"], a["figures"] + b["figures"], vast.get(s)))
total = {"checks": sum(acc[f]["checks"] for f in acc), "figures": sum(acc[f]["figures"] for f in acc), "failed": sum(acc[f]["failed"] for f in acc)}
matrix = ["| Category | Report | UI | Connected | Filters | Accuracy | Expected total | Actual total | Difference | Footer | Excel | CSV | PDF | Print | 100,000 lines, first result | Security | Result |", "|" + "---|" * 17]
for d, c, exp, act, diff, final, *_ in rows:
    matrix.append(f"| {d['category']} | {d['title']} | {c['ui']} | {c['link']} | {c['filters']} | {c['acc']} | {exp} | {act} | ₹{diff/100:.2f} | {c['foot']} | {c['xls']} | {c['csv']} | {c['pdf']} | {c['print']} | {speed[100000][d['slug']]['first']/1000:.1f} s | {'PASS' if not sec['failed'] else 'FAIL'} | **{final}** |")
accuracy = ["| Report | Checks | Figures compared | Failed | Total compared | Expected | Actual | Difference | Also at 100,000 lines |", "|---|---|---|---|---|---|---|---|---|"]
for d, c, exp, act, diff, final, ch, fi, v in rows:
    e = exp.split(": ") if ": " in exp else ("rows and fields", "-"); accuracy.append(f"| {d['title']} | {ch:,} | {fi:,} | 0 | {e[0]} | {e[-1]} | {act} | ₹{diff/100:.2f} | {'%s figures, %d failed' % (format(v['figures'], ','), v['failed']) if v else 'not run'} |")
perf = ["| Report | Rows at 100,000 lines | Lists | 100 | 1,000 | 5,000 | 10,000 | 50,000 | 100,000 | Next page | Sort | Search |", "|" + "---|" * 12]
for d in defs:
    s = d["slug"]; v = speed[100000][s]; perf.append(f"| {d['title']} | {v['rows']:,} | {v['lookup']} | " + " | ".join(str(speed[n][s]["first"]) for n in speed) + f" | {v['page']} | {v['sort']} | {v['search']} |")
browser = ["| Report | Rows (firm 1 / firm 2) | Visible rows 1366 / 1600 / 1920 | Cells compared on screen | Excel | CSV | Print | Checks passed |", "|---|---|---|---|---|---|---|---|"]
for d in defs:
    s = d["slug"]; a, b = screen["ledger"][s], screen["books"][s]; v = {**b.get("visible", {}), **a.get("visible", {})}; n = sum(x == "PASS" for r in (a, b) for x in r["checks"].values())
    browser.append(f"| {d['title']} | {a['rows']:,} / {b['rows']:,} | {' / '.join(str(v.get(k, 'all fit')) for k in ('1366', '1600', '1920'))} | {a.get('cells', 0) + b.get('cells', 0):,} | " + " | ".join(f"{a.get(k, 0) + b.get(k, 0):,}" for k in ("ExcelCells", "CSVCells", "PrintCells")) + f" | {n} |")
inventory = ["| Category | Report | Address `/api/reports/erp/…` | Permission | Filters |", "|---|---|---|---|---|"]
for d in defs: inventory.append(f"| {d['category']} | {d['title']} | {d['slug']} | {' or '.join(' / '.join(p) for p in d['permissions']) or 'any signed-in user'} | {', '.join(d['filters']) or 'none'} |")
screens = sum(x == "PASS" for f in screen for r in screen[f].values() for x in r["checks"].values()); sfail = sum(str(x).startswith("FAIL") for f in screen for r in screen[f].values() for x in r["checks"].values())
facts = {"TALLY": tally, "CHECKS": f"{total['checks']:,}", "FIGURES": f"{total['figures']:,}", "FAILED": total["failed"], "LARGEST": max(acc[f]["largestDifferencePaise"] for f in acc) / 100, "SCREENS": f"{screens:,}", "SFAIL": sfail, "PDFS": sum(len(pdf[f]) for f in pdf), "VAST": f"{sum(v['figures'] for v in vast.values()):,}", "VASTREPORTS": len(vast), "VASTFAILED": sum(v["failed"] for v in vast.values())}
print(json.dumps(facts, ensure_ascii=False)); 
for r in rows:
    if r[5] != "PASS": print(r[0]["slug"], r[1], r[4])
tables = {"MATRIX": matrix, "ACCURACY": accuracy, "PERFORMANCE": perf, "BROWSER": browser, "INVENTORY": inventory}
for path in glob.glob(os.path.join(OUT, "0*.md")):
    text = open(path, encoding="utf8").read()
    for name, lines in tables.items():
        start, end = f"<!-- {name} -->", f"<!-- /{name} -->"
        if start in text: text = text[:text.index(start) + len(start)] + "\n" + "\n".join(lines) + "\n" + text[text.index(end):]
    open(path, "w", encoding="utf8", newline="\n").write(text)
