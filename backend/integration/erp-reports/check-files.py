"""Reads the saved PDF files back and compares titles, page headings, amounts and totals with the server's rows.
    python check-files.py <files-folder> <evidence.json>"""
import collections, json, pathlib, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

folder = pathlib.Path(sys.argv[1])

def check(expected):
    name = expected.name[:-len(".expected.json")]; want = json.loads(expected.read_text("utf8")); file = folder / f"{name}.pdf"
    if not file.exists(): return name, {"ok": False, "missing": ["no file"]}
    text = subprocess.run(["pdftotext", "-layout", str(file), "-"], capture_output=True).stdout.decode("utf8", "replace"); pages = [p for p in text.split("\f") if p.strip()]
    pool = collections.Counter(t.replace(",", "") for t in re.findall(r"-?[\d,]+\.\d\d", text)); need = collections.Counter(want["amounts"]); need.update(t.replace(",", "") for t in want["total"] if re.fullmatch(r"-?[\d,]+\.\d\d", t))
    missing = [f"{key} x{count - pool[key]}" for key, count in need.items() if pool[key] < count and key != "0.00"]
    headed = sum(bool(re.search(r"\bSr\b", page)) for page in pages); titled = re.sub(r"\s+", "", want["title"]) in re.sub(r"\s+", "", text)
    return name, {"ok": not missing and headed == len(pages) and titled, "pages": len(pages), "pagesWithHeading": headed, "amountsChecked": sum(need.values()), "missing": missing[:6]}

with ThreadPoolExecutor(4) as pool: out = dict(pool.map(check, sorted(folder.glob("*.expected.json"))))
for name, row in out.items():
    if not row["ok"]: print("FAIL", name, row)
print(len(out), "PDF files,", sum(row["ok"] for row in out.values()), "correct,", sum(row.get("amountsChecked", 0) for row in out.values()), "amounts")
pathlib.Path(sys.argv[2]).write_text(json.dumps(out, indent=1)); sys.exit(not all(row["ok"] for row in out.values()))
