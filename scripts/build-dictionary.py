"""Build the bundled ECDICT index from the pinned upstream CSV."""
import argparse
import csv
import hashlib
import sqlite3
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHA256 = "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"


def entries(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            word = row["word"].strip().lower().replace("’", "'")
            lemma = next((x[2:] for x in row["exchange"].split("/") if x.startswith("0:")), "").lower()
            translation = (row["translation"] or row["definition"]).replace(r"\n", "\n").strip()
            if word and translation:
                ranks = [int(row[key] or 0) for key in ("bnc", "frq")]
                yield word, row["phonetic"], translation, lemma, min((rank for rank in ranks if rank > 0), default=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    opts = parser.parse_args()
    if hashlib.sha256(opts.csv.read_bytes()).hexdigest() != SHA256:
        parser.error("CSV does not match the pinned ECDICT source")
    target = ROOT / "src-tauri/resources/ecdict.db"
    partial = target.with_suffix(".building")
    partial.unlink(missing_ok=True)
    with closing(sqlite3.connect(partial)) as db:
        db.execute("CREATE TABLE definitions(word TEXT PRIMARY KEY, phonetic TEXT, definition TEXT, lemma TEXT, rank INTEGER NOT NULL) WITHOUT ROWID")
        db.executemany("INSERT OR IGNORE INTO definitions VALUES(?,?,?,?,?)", entries(opts.csv))
        count = db.execute("SELECT COUNT(*) FROM definitions").fetchone()[0]
        db.commit()
        db.execute("VACUUM")
    partial.replace(target)
    print(f"{count:,} dictionary entries, {target.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
