"""Evaluate on the frozen DP-Bench sample. Input PDFs and labels stay outside git."""
import argparse
import json
import os
import subprocess
import unicodedata
from pathlib import Path

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".runtime/dp-bench"
SOURCE = "https://huggingface.co/datasets/upstage/dp-bench/resolve/24702c61a2fb13325534be664653bc6e60250d13/dataset/"
def download():
    import requests
    CACHE.mkdir(parents=True, exist_ok=True)
    def save(remote, path):
        response = requests.get(SOURCE + remote, timeout=45)
        response.raise_for_status()
        path.write_bytes(response.content)
    save("reference.json", CACHE / "reference.json")
    labels = json.loads((CACHE / "reference.json").read_bytes())
    for name in sorted(labels)[::10]:
        save("pdfs/" + name, CACHE / name)
def normalized(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s).casefold() if c.isalnum())
def main():
    args = argparse.ArgumentParser()
    args.add_argument("--download", action="store_true")
    args.add_argument("--details", action="store_true", help="Include per-document counts and fallback decisions")
    args.add_argument("--exe", type=Path, default=ROOT / "src-tauri/target/debug/cloudea-reader.exe")
    opts = args.parse_args()
    if opts.download:
        download()
    labels = json.loads((CACHE / "reference.json").read_bytes())
    ordered = pairs = anchors = total = found = scanned = 0
    documents = []
    for name in sorted(labels)[::10]:
        previous = ordered, pairs, found, anchors, total
        path = CACHE / name
        extracted = subprocess.run([opts.exe, "--parse-pdf"], input=path.read_bytes(), capture_output=True, timeout=90, check=True)
        blocks = json.loads(extracted.stdout)["blocks"]
        scanned += not blocks
        page = PdfReader(path).pages[0]
        width, height = float(page.mediabox.width) * 200/72, float(page.mediabox.height) * 200/72
        origins = []
        stream = ""
        for block in blocks:
            lines = block["lines"]
            for i,(offset,rect) in enumerate(lines):
                end=lines[i+1][0] if i+1<len(lines) else len(block["text"])
                value=normalized(block["text"][offset:end])
                stream+=value
                origins.extend([rect]*len(value))
        order = []
        for element in sorted(labels[name]["elements"],key=lambda e:e["id"]):
            if element["category"].lower() not in ("paragraph","heading1","heading2","heading3","list","caption"):
                continue
            quote = normalized(element["content"]["text"])[:24]
            if len(quote)<8:
                continue
            total += 1
            start = stream.find(quote)
            if start < 0 or stream.find(quote,start+1)>=0:
                order.append(None)
                continue
            found += 1
            order.append(start)
            r = origins[start]
            xs=[p["x"]/width for p in element["coordinates"]]
            ys=[p["y"]/height for p in element["coordinates"]]
            # The top-left of the recovered line must land inside the reference region,
            # allowing 1% page-size tolerance for whitespace and baselines.
            anchors += min(xs)-.01<=r["x"]<=max(xs)+.01 and min(ys)-.01<=r["y"]<=max(ys)+.01
        for a,b in zip(order,order[1:]):
            pairs += 1
            ordered += a is not None and b is not None and a<b
        documents.append({
            "file": name,
            "original_only": not blocks or any(b["confidence"] < .55 for b in blocks),
            "ordered_pairs": ordered - previous[0],
            "reference_pairs": pairs - previous[1],
            "matched_quotes": found - previous[2],
            "located_anchors": anchors - previous[3],
            "reference_anchors": total - previous[4],
        })
    result = {"documents":len(documents),"no_text_pages":scanned,"ordered_adjacent_pairs":ordered,"reference_pairs":pairs,"matched_quotes":found,"located_anchors":anchors,"reference_anchors":total}
    if opts.details:
        result["per_document"] = documents
    print(json.dumps(result))
if __name__=="__main__":
    main()
