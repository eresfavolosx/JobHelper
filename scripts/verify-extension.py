"""Confirm the browser receives the current extension files, without test artifacts."""
import json
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
source = root / "src/extension"
with ZipFile(root / "public/extension.zip") as bundle:
    if bundle.testzip() is not None:
        raise ValueError("Extension ZIP failed CRC validation")
    manifest = json.loads(bundle.read("manifest.json"))
    required = {"manifest.json", "popup.js", manifest["action"]["default_popup"], *manifest["icons"].values()}
    for name in required:
        if bundle.read(name) != (source / name).read_bytes():
            raise ValueError(f"Stale extension file {name}")
    for name in bundle.namelist():
        if name.endswith(".b64") or ".test." in name or "__tests__" in name:
            raise ValueError(f"Unexpected extension file {name}")
