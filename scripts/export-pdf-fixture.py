"""Verify native PDF annotation coordinates and preservation of original resources."""
import hashlib
import io
import json
import struct
import subprocess
import sys
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Text
from pypdf.generic import NameObject, NumberObject


def ui_copy(path, pages):
    pdf = PdfReader(path)
    assert len(pdf.pages) == 128
    actual = []
    notes = []
    for index, page in enumerate(pdf.pages):
        for ref in page.get("/Annots", []):
            mark = ref.get_object()
            if mark["/Subtype"] == "/Highlight":
                actual.append(index)
                assert len(mark["/QuadPoints"]) >= 8
                notes.append(mark.get("/Contents"))
    assert actual == pages, actual
    assert notes.count("原文复核：中文备注。") == 1, notes
    assert "Reading in context" in pdf.pages[0].extract_text()
    print("Native save verified cross-page annotations, editable highlights and Chinese Contents")


def rotated_crops(executable, work):
    source = PdfReader("public/specimen.pdf")
    writer = PdfWriter()
    plans = []
    for index, rotation in enumerate((0, 90, 180, 270)):
        writer.reset_translation(source)
        page = writer.add_page(source.pages[0]).rotate(rotation)
        crop = (14 + index, 7, 498 - index, 149)
        page.cropbox.lower_left = crop[:2]
        page.cropbox.upper_right = crop[2:]
        if index == 2:
            page[NameObject("/UserUnit")] = NumberObject(2)
        width, height = crop[2]-crop[0], crop[3]-crop[1]
        plans.append({"page": index, "color": [235, 203, 116], "glyphs": [],
                      "rects": [{"x": (31-crop[0])/width, "y": (crop[3]-126)/height,
                                 "w": 170/width, "h": 18/height}],
                      "note": "复核测试", "highlight": True, "group": "rotated-fixture"})
    writer.add_annotation(0, Text(rect=(260, 40, 274, 56), text="Existing native comment"))
    original = work / "export-source-rotated.pdf"
    result = work / "export-annotated-rotated.pdf"
    writer.write(original)
    data = original.read_bytes()
    digest = hashlib.sha256(data).digest()
    header = json.dumps({"write": True, "marks": plans}).encode()
    response = subprocess.run([str(executable.resolve()), "--annotate-pdf"], input=struct.pack("<I", len(header))+header+data,
                              capture_output=True, check=True, timeout=60).stdout
    size, = struct.unpack("<I", response[:4])
    info = json.loads(response[4:4+size])
    assert info == {"pages": 4, "signed": False, "restricted": False, "written": 4}, info
    result.write_bytes(response[4+size:])
    output = PdfReader(result)
    assert len(output.pages) == 4
    for index, page in enumerate(output.pages):
        points = page["/Annots"][-1].get_object()
        assert points["/Subtype"] == "/Highlight"
        assert points["/Contents"] == "复核测试"
        assert page.rotation == (0, 90, 180, 270)[index]
        values = (31, 126, 201, 126, 31, 108, 201, 108)
        assert all(abs(float(a)-b) < 0.02 for a,b in zip(points["/QuadPoints"],values))
        assert len(points["/QuadPoints"]) == 8
    assert output.pages[0]["/Annots"][0].get_object()["/Contents"] == "Existing native comment"
    assert output.pages[2]["/UserUnit"] == 2
    assert hashlib.sha256(original.read_bytes()).digest() == digest
    subprocess.run(["pdftoppm", "-png", "-cropbox", "-r", "110", str(result), str(work / "annotated-check")], check=True, capture_output=True)
    print("90/180/270 rotation, CropBox offsets, UserUnit, native annotations, and source SHA-256 passed")
    restricted = PdfWriter()
    restricted.add_page(source.pages[0])
    restricted.encrypt("fixture-password")
    with io.BytesIO() as packet:
        restricted.write(packet)
        response = subprocess.run([str(executable.resolve()), "--annotate-pdf"],
                                  input=struct.pack("<I", len(header))+header+packet.getvalue(),
                                  capture_output=True, check=True, timeout=30).stdout
    size, = struct.unpack("<I", response[:4])
    assert json.loads(response[4:4+size])["restricted"]
    assert len(response) == 4+size
    print("Password-protected source rejected without writing a copy")


if __name__ == "__main__":
    if sys.argv[1] == "--ui-copy":
        ui_copy(Path(sys.argv[2]), [63, 64])
    else:
        rotated_crops(Path(sys.argv[1]), Path(sys.argv[2]))
