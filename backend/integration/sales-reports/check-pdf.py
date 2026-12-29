"""Reads the saved PDF and Print files back and compares them with the screen."""
import json, re, subprocess, sys, pathlib
folder = pathlib.Path(sys.argv[1]); bad = 0; out = {}
for expected in sorted(folder.glob("*.expected.json")):
    name = expected.name[:-len(".expected.json")]; want = json.loads(expected.read_text("utf8"))
    for kind in ("pdf", "print.pdf"):
        file = folder / f"{name}.{kind}"
        text = subprocess.run(["pdftotext", "-layout", str(file), "-"], capture_output=True).stdout.decode("utf8", "replace")
        pages = [page for page in text.split("\f") if page.strip()]; flat = re.sub(r"\s+", " ", text)
        words = [re.sub(r"\s+", "", v) for row in want["rows"] + [want["total"]] for v in row if re.fullmatch(r"-?[\d,]+\.\d\d", v)]
        tokens = re.findall(r"-?[\d,]+\.\d\d", text); missing = []; pool = {}
        for t in tokens: pool[t] = pool.get(t, 0) + 1
        for w in words:
            if pool.get(w, 0): pool[w] -= 1
            else: missing.append(w)
        headed = sum(("Sr No" in re.sub(r"\s+", " ", page)) or ("Sr" in page.split()) for page in pages)
        ok = not missing and headed == len(pages) and "01/04/2026 to 25/12/2026" in flat and "Synthetic main" in flat
        out[f"{name}.{kind}"] = {"ok": ok, "pages": len(pages), "pagesWithHeading": headed, "amountsChecked": len(words), "missing": missing[:8]}
        bad += not ok
        print("ok  " if ok else "FAIL", f"{name}.{kind}", len(pages), "pages", len(words), "amounts", missing[:6])
(folder.parent / "export-pdf-check.json").write_text(json.dumps(out, indent=1)); sys.exit(bool(bad))
