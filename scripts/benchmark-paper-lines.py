"""Score GROTOAP v1 body lines against PDFium output. See docs/PROGRESS.md."""
import argparse
import io
import json
import subprocess
import unicodedata
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def score_page(page, blocks, width, height, counts):
    stream = []
    origins = []
    for block in blocks:
        for i, (offset, rect) in enumerate(block["lines"]):
            lines = block["lines"]
            end = lines[i + 1][0] if i + 1 < len(lines) else len(block["text"])
            value = normalize(block["text"][offset:end])
            stream.append(value)
            origins.extend([rect] * len(value))
    text = "".join(stream)
    for zone in page.findall("Zone"):
        category = zone.find("Classification/Category").get("Value")
        if category != "body":
            continue
        previous = None
        for line in zone.findall("Line"):
            quote = normalize("".join(c.get("Value", "") for c in line.findall(".//Character/GT_Text")))[:24]
            if len(quote) < 8:
                previous = None
                continue
            pos = text.find(quote)
            if pos < 0:
                counts["missing_quotes"] += 1
            elif text.find(quote, pos + 1) >= 0:
                counts["ambiguous_quotes"] += 1
                pos = -1
            counts["anchors"] += 1
            if pos >= 0:
                counts["matched"] += 1
                vertices = line.findall("LineCorners/Vertex")
                xs = [float(v.get("x")) / width for v in vertices]
                ys = [float(v.get("y")) / height for v in vertices]
                rect = origins[pos]
                counts["located"] += (min(xs) - .01 <= rect["x"] <= max(xs) + .01 and
                                      min(ys) - .01 <= rect["y"] <= max(ys) + .01)
            if previous is not None:
                counts["pairs"] += 1
                counts["ordered"] += 0 <= previous < pos
                if previous < 0 or pos < 0:
                    counts["pairs_without_two_matches"] += 1
                elif pos <= previous:
                    counts["out_of_order_pairs"] += 1
            previous = pos


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, default=ROOT / ".runtime/grotoap")
    parser.add_argument("--exe", type=Path, default=ROOT / "src-tauri/target/debug/cloudea-reader.exe")
    parser.add_argument("--holdout", action="store_true", help="Use 20 distinct papers reserved for validation")
    opts = parser.parse_args()
    with ZipFile(opts.cache / "pdfs.zip") as pdfs, ZipFile(opts.cache / "xmls.zip") as labels:
        names = sorted(n for n in pdfs.namelist() if n.endswith(".pdf"))
        counts = Counter()
        for i in range(20):
            name = names[i * len(names) // 20 + (2 if opts.holdout else 0)]
            pdf = pdfs.read(name)
            reader = PdfReader(io.BytesIO(pdf))
            result = subprocess.run([opts.exe, "--parse-pdf"], input=pdf, capture_output=True, timeout=120, check=True)
            blocks = defaultdict(list)
            for b in json.loads(result.stdout)["blocks"]:
                blocks[b["pageIndex"]].append(b)
            with labels.open("xmls/" + Path(name).stem + ".xml") as xml:
                index = 0
                for _, page in ET.iterparse(xml, events=["end"]):
                    if page.tag == "Page":
                        box = reader.pages[index].mediabox
                        score_page(page, blocks[index], float(box.width), float(box.height), counts)
                        index += 1
                        page.clear()
                if index != len(reader.pages):
                    raise ValueError(name + ": inconsistent page count")
            counts["papers"] += 1
            counts["pages"] += len(reader.pages)
        if not counts["anchors"] or not counts["pairs"]:
            raise ValueError("No eligible body lines or adjacent pairs in the annotation set")
        print(json.dumps(dict(counts)))


if __name__ == "__main__":
    main()
