"""Collect upstream redistribution notices for the Windows application."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "src-tauri/resources/licenses/dependencies"
NAMES = re.compile(r"^(licen[cs]e|licence|notice|copying)([-_.].*)?$", re.IGNORECASE)


def notices(directory, listed=None):
    paths = {p for p in directory.iterdir() if p.is_file() and NAMES.match(p.name)}
    if listed:
        path = directory / listed
        if path.is_file():
            paths.add(path)
    result = []
    for path in sorted(paths):
        data = path.read_bytes()
        if not data or len(data) > 1024 * 1024:
            continue
        filename = hashlib.sha256(data).hexdigest()[:20] + ".txt"
        (OUT / filename).write_bytes(data)
        result.append({"name": path.name, "file": filename})
    return result


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cargo = subprocess.run([
        "cargo", "metadata", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"),
        "--locked", "--offline", "--format-version", "1", "--filter-platform", "x86_64-pc-windows-msvc",
    ], capture_output=True, check=True, env=dict(os.environ, CARGO_TERM_COLOR="never"))
    meta = json.loads(cargo.stdout)
    windows_packages = {node["id"] for node in meta["resolve"]["nodes"]}
    components = []
    for package in meta["packages"]:
        if not package["source"] or package["id"] not in windows_packages:
            continue
        components.append({
            "ecosystem": "cargo", "package": package["name"], "version": package["version"],
            "license": package["license"], "repository": package["repository"],
            "notices": notices(Path(package["manifest_path"]).parent, package["license_file"]),
        })
    npm = ROOT / "node_modules"
    packages = [(name, npm / name) for name in ("@tauri-apps/api", "pdfjs-dist", "react", "react-dom")]
    packages.append(("scheduler", (npm / "react-dom").resolve().parent / "scheduler"))
    for name, directory in packages:
        package = json.loads((directory / "package.json").read_text(encoding="utf-8"))
        components.append({
            "ecosystem": "npm", "package": name, "version": package["version"],
            "license": package.get("license"), "repository": package.get("repository"),
            "notices": notices(directory),
        })
    (OUT / "index.json").write_text(json.dumps(components, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Recorded notices for {len(components)} dependency entries")


if __name__ == "__main__":
    main()
