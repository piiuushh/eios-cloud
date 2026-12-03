"""
The single platform: every source lands in one DuckDB warehouse.

build()  reads all eight sources, cleans them, and writes them to a DuckDB
         file. Then the file is reopened READ-ONLY - so no query that runs
         afterwards (including SQL written by the local LLM) can change data.
get()    opens the pre-built data/warehouse.duckdb if it exists (fast start),
         otherwise builds. "Sync all sources" calls rebuild().
query()  runs SQL and returns (columns, rows).
"""

import json
import os
import threading
import time
from datetime import date

import duckdb
import pandas as pd

from .clean import clean
from .config import AS_OF, COMPANY, DATA, WAREHOUSE_FILE
from .sources import SOURCES, read_raw

PREBUILT = DATA.parent / "warehouse.duckdb"              # shipped with the app (scripts/build_warehouse.py)
PREBUILT_META = DATA.parent / "warehouse_meta.json"

_lock = threading.Lock()
_state: dict = {}          # {"con": read-only connection, "sources": [...], "tables": [...], ...}


def _to_duckdb(con, name: str, df: pd.DataFrame):
    """Create a table from a DataFrame, keeping date columns as real DATEs."""
    df = df.copy()
    date_cols = [c for c in df.columns if df[c].map(lambda v: isinstance(v, date)).any()]
    for c in date_cols:
        df[c] = pd.to_datetime(df[c])
    con.register("df_view", df)
    columns = ", ".join(f'CAST("{c}" AS DATE) AS "{c}"' if c in date_cols else f'"{c}"' for c in df.columns)
    con.execute(f'CREATE OR REPLACE TABLE {name} AS SELECT {columns} FROM df_view')
    con.unregister("df_view")


def build() -> dict:
    """Extract -> clean -> load every source. Returns the new state."""
    started = time.time()
    # A fresh file name for every build, so a rebuild never clashes with a file still in use.
    path = WAREHOUSE_FILE.with_name(f"{WAREHOUSE_FILE.stem}_{os.getpid()}_{int(started * 1000)}.duckdb")
    con = duckdb.connect(str(path))
    sources = []
    for s in SOURCES:
        t0 = time.time()
        info = {k: s[k] for k in ("id", "table", "team", "system", "tag", "title", "location", "owner", "quirks", "env")}
        try:
            raw, mode, size = read_raw(s)
            df, fixes = clean(s["table"], raw, AS_OF)
            _to_duckdb(con, s["table"], df)
            info.update(mode=mode, kb=round(size / 1024), rows_read=len(raw), rows_loaded=len(df), fixes=fixes, error=None)
        except Exception as e:                       # one broken source must not take down the others
            info.update(mode="error", kb=0, rows_read=0, rows_loaded=0, fixes={}, error=str(e))
        info["seconds"] = round(time.time() - t0, 2)
        sources.append(info)

    # A customer list built from every system, so tables can be joined on one spelling.
    con.execute("""
        CREATE TABLE customers AS
        SELECT customer,
               MAX(segment) AS segment, MAX(region) AS region, MAX(city) AS city,
               MIN(order_date) AS first_order_date
        FROM (
            SELECT customer, segment, region, city, order_date FROM sales WHERE order_status NOT IN ('Cancelled')
            UNION ALL SELECT account, segment, region, NULL, NULL FROM opportunities
            UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM subscriptions
            UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM invoices
            UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM tickets
        )
        GROUP BY customer
    """)
    con.close()

    # Reopen read-only: from here on, nothing can write.
    ro = duckdb.connect(str(path), read_only=True)
    order = ["sales", "opportunities", "subscriptions", "invoices", "opex", "employees", "campaigns", "tickets", "customers"]
    tables = []
    for name in order:
        cols = ro.execute(f"DESCRIBE {name}").fetchall()
        rows = ro.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0]
        tables.append({"name": name, "rows": rows, "columns": [(c[0], c[1]) for c in cols]})
    return {"con": ro, "path": path, "sources": sources, "tables": tables, "built_at": time.strftime("%H:%M:%S"),
            "seconds": round(time.time() - started, 1), "as_of": AS_OF, "company": COMPANY}


def save_prebuilt():
    """Build the warehouse into data/warehouse.duckdb (+ a JSON of what the sync did).
    Shipping this file means a new server starts in a second instead of rebuilding."""
    import shutil
    state = build()
    state["con"].close()
    shutil.copyfile(state["path"], PREBUILT)
    state["path"].unlink(missing_ok=True)
    meta = {k: state[k] for k in ("sources", "tables", "built_at", "seconds")}
    PREBUILT_META.write_text(json.dumps(meta, indent=1, default=str), encoding="utf-8")
    return meta


def _open_prebuilt() -> dict:
    meta = json.loads(PREBUILT_META.read_text(encoding="utf-8"))
    for t in meta["tables"]:
        t["columns"] = [tuple(c) for c in t["columns"]]
    con = duckdb.connect(str(PREBUILT), read_only=True)
    return {"con": con, **meta, "as_of": AS_OF, "company": COMPANY, "prebuilt": True}


def get() -> dict:
    """The warehouse: the shipped pre-built file if there is one (and no live
    sources are configured), otherwise built from the source files. Cached."""
    with _lock:
        if "con" not in _state:
            live = any(os.environ.get(s["env"]) for s in SOURCES)
            if PREBUILT.exists() and PREBUILT_META.exists() and not live and not os.environ.get("EIOS_FORCE_BUILD"):
                _state.update(_open_prebuilt())
            else:
                _state.update(build())
        return _state


def rebuild() -> dict:
    with _lock:
        old = _state.get("path")
        if "con" in _state:
            _state["con"].close()
        _state.clear()
        _state.update(build())
        if old:                                   # tidy up the previous temp file
            try:
                old.unlink(missing_ok=True)
            except OSError:
                pass
        return _state


def query(sql: str, params: list | None = None) -> tuple[list[str], list[tuple]]:
    """Run SQL on the read-only warehouse. A cursor per call keeps threads apart."""
    cur = get()["con"].cursor()
    try:
        result = cur.execute(sql, params or [])
        columns = [d[0] for d in result.description]
        return columns, result.fetchall()
    finally:
        cur.close()


def scalar(sql: str, params: list | None = None):
    _, rows = query(sql, params)
    return rows[0][0] if rows else None
