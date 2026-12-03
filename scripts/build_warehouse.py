"""
Build data/warehouse.duckdb from the source files.

The app ships this file so a fresh server can open it straight away instead
of re-reading and cleaning all eight sources on its first request.
Run it after changing the data or the cleaning code:

    python scripts/generate_data.py      # only if you want new dummy data
    python scripts/build_warehouse.py
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ["EIOS_FORCE_BUILD"] = "1"

from eios.warehouse import PREBUILT, save_prebuilt  # noqa: E402

meta = save_prebuilt()
print(f"Built {PREBUILT} ({PREBUILT.stat().st_size // 1024} KB) in {meta['seconds']} s")
for t in meta["tables"]:
    print(f"  {t['name']:<14} {t['rows']:>6,} rows")
