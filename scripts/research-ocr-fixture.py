"""Create raster-only and mixed PDF fixtures with known transcription and bounds."""
import argparse
import csv
import ctypes
from ctypes import wintypes
import io
import json
import os
from pathlib import Path
import subprocess
import time
from unicodedata import normalize

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter

ENGLISH = (
    "Offline evidence preserves its place on the original page.",
    "The validation cohort contains 125 independent observations.",
    "Reading anchors link every result to a stable source region.",
    "Training and evaluation use separate sets of documents.",
)
CHINESE = (
    "本地识别保留原始页面的位置。",
    "训练和评估使用不同的文献。",
    "验证数据包括一百二十五条记录。",
    "模型根据可见文字提供证据。",
)


def make_raster(lines, font_path):
    image = Image.new("L", (1920, 1480), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(font_path), 53)
    boxes = [
        draw.textbbox((117, 140 + index * 112), line, font=font)
        for index, line in enumerate(lines)
    ]
    for index, line in enumerate(lines):
        draw.text((117, 140 + index * 112), line, fill="#131313", font=font)
    return image, boxes


def raster_page(image):
    stream = io.BytesIO()
    image.save(stream, format="PDF", resolution=240)
    stream.seek(0)
    return PdfReader(stream).pages[0]


def canonical(value):
    return "".join(ch.lower() for ch in normalize("NFKC", value) if not ch.isspace())


def distance(expected, actual):
    row = list(range(len(actual) + 1))
    for index, letter in enumerate(expected, 1):
        previous, row = row, [index]
        for column, prediction in enumerate(actual, 1):
            row.append(min(previous[column] + 1, row[-1] + 1,
                           previous[column - 1] + (prediction != letter)))
    return row[-1] / len(expected)


def iou(first, second):
    intersection = max(0, min(first[2], second[2]) - max(first[0], second[0]))
    intersection *= max(0, min(first[3], second[3]) - max(first[1], second[1]))
    area = lambda box: (box[2] - box[0]) * (box[3] - box[1])
    return intersection / max(1, area(first) + area(second) - intersection)


def benchmark(exe, image, lines, boxes, language):
    raster = io.BytesIO()
    image.save(raster, format="PPM")
    start = time.perf_counter()
    command = [str(exe), "stdin", "stdout", "--tessdata-dir",
               str(exe.parent / "tessdata"), "-l", language,
               "--dpi", "240", "--psm", "3", "-c", "tessedit_create_tsv=1"]
    environment = dict(os.environ, OMP_THREAD_LIMIT="1")
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, env=environment) as process:
        stdout, stderr = process.communicate(raster.getvalue(), timeout=30)
        peak = peak_working_set(process)
    if process.returncode:
        raise RuntimeError(stderr.decode("utf-8", errors="replace"))
    groups = {}
    for word in csv.DictReader(io.StringIO(stdout.decode("utf-8")), delimiter="	"):
        if word["level"] == "5" and word["text"].strip():
            groups.setdefault(tuple(word[key] for key in ("block_num", "par_num", "line_num")), []).append(word)
    order = list(groups.values())
    actual = " ".join(word["text"] for row in order for word in row)
    first = order[0]
    extents = [
        (int(word["left"]), int(word["top"]), int(word["left"]) + int(word["width"]),
         int(word["top"]) + int(word["height"]))
        for word in first
    ]
    extent = (min(box[0] for box in extents), min(box[1] for box in extents),
              max(box[2] for box in extents), max(box[3] for box in extents))
    return {
        "language": language, "cer": round(distance(canonical(" ".join(lines)), canonical(actual)), 4),
        "firstLineIou": round(iou(boxes[0], extent), 4),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "peakMiB": round(peak / 1024**2, 1),
    }


def peak_working_set(process):
    class Counters(ctypes.Structure):
        _fields_ = [
            ("size", wintypes.DWORD), ("faults", wintypes.DWORD),
            ("peak_working_set", ctypes.c_size_t), ("working_set", ctypes.c_size_t),
            ("peak_paged_pool", ctypes.c_size_t), ("paged_pool", ctypes.c_size_t),
            ("peak_nonpaged_pool", ctypes.c_size_t), ("nonpaged_pool", ctypes.c_size_t),
            ("pagefile", ctypes.c_size_t), ("peak_pagefile", ctypes.c_size_t),
        ]

    query = ctypes.WinDLL("psapi", use_last_error=True).GetProcessMemoryInfo
    query.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    query.restype = wintypes.BOOL
    counters = Counters()
    if not query(int(process._handle), ctypes.byref(counters), ctypes.sizeof(counters)):
        raise ctypes.WinError(ctypes.get_last_error())
    return counters.peak_working_set


parser = argparse.ArgumentParser()
parser.add_argument("directory", type=Path)
parser.add_argument("--engine", type=Path)
options = parser.parse_args()
options.directory.mkdir(parents=True, exist_ok=True)
fonts = Path(os.environ.get("SystemRoot", "C:/Windows")) / "Fonts"
english, english_boxes = make_raster(ENGLISH, fonts / "arial.ttf")
bilingual, bilingual_boxes = make_raster(CHINESE + ENGLISH, fonts / "msyh.ttc")
writer = PdfWriter()
writer.add_page(raster_page(english))
writer.add_page(PdfReader(Path(__file__).resolve().parents[1] / "public" / "specimen.pdf").pages[0])
writer.add_page(raster_page(bilingual)).rotate(90)
writer.add_page(raster_page(english.rotate(3, fillcolor="white")))
writer.add_metadata({"/Title": "Offline OCR verification"})
writer.write(options.directory / "ocr-mixed.pdf")
if options.engine:
    for image, lines, boxes, language in (
        (english, ENGLISH, english_boxes, "eng"),
        (bilingual, CHINESE + ENGLISH, bilingual_boxes, "chi_sim+eng"),
    ):
        print(json.dumps(benchmark(options.engine.resolve(), image, lines, boxes, language)))
