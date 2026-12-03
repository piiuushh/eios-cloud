"""Paths and the data snapshot's metadata."""

import json
import os
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "sources"

# The warehouse file is rebuilt from the source files, so it lives in a temp
# folder (on Vercel, /tmp is the only writable place).
WAREHOUSE_FILE = Path(os.environ.get("EIOS_WAREHOUSE", Path(tempfile.gettempdir()) / "eios_warehouse.duckdb"))


def manifest() -> dict:
    with open(DATA / "manifest.json", encoding="utf-8") as f:
        return json.load(f)


MANIFEST = manifest()
AS_OF = date.fromisoformat(MANIFEST["as_of"])     # "today" for this snapshot
COMPANY = MANIFEST["company"]
