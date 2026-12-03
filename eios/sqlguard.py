"""
Checks SQL that did not come from our own code (written by the local LLM, or
edited by a user) before it runs.

This is the first of two locks. The second is that the warehouse file is
opened read-only, so even a query that slipped past this check could not
change any data.
"""

import re

FORBIDDEN = re.compile(r"\b(insert|update|delete|drop|alter|create|replace|attach|detach|copy|export|import|install|load|"
                       r"pragma|set|call|checkpoint|vacuum|begin|commit|rollback|read_csv|read_json|read_parquet|"
                       r"read_text|read_blob|glob)\b", re.IGNORECASE)
MAX_ROWS = 500


def extract_sql(text: str) -> str:
    """Small models sometimes wrap SQL in ``` fences or add a sentence - keep just the query."""
    fence = re.search(r"```(?:sql)?\s*(.*?)```", text, re.DOTALL | re.IGNORECASE)
    sql = fence.group(1) if fence else text
    start = re.search(r"\b(with|select)\b", sql, re.IGNORECASE)
    if start:
        sql = sql[start.start():]
    return sql.strip().rstrip(";").strip()


def check(sql: str) -> tuple[bool, str]:
    """Return (ok, cleaned SQL or error message)."""
    sql = extract_sql(sql)
    if not sql:
        return False, "Empty query."
    # ignore anything inside quotes when looking for forbidden words
    bare = re.sub(r"'(?:[^']|'')*'", "''", sql)
    bare = re.sub(r"--[^\n]*|/\*.*?\*/", " ", bare, flags=re.DOTALL)
    if not re.match(r"\s*(select|with)\b", bare, re.IGNORECASE):
        return False, "Only SELECT queries are allowed."
    if ";" in bare:
        return False, "Only one statement is allowed."
    bad = FORBIDDEN.search(bare)
    if bad:
        return False, f"'{bad.group(1).upper()}' is not allowed - the warehouse is read-only."
    return True, sql


def capped(sql: str) -> str:
    """Never send more than MAX_ROWS rows back to the browser."""
    return f"SELECT * FROM ({sql}) AS q LIMIT {MAX_ROWS}"
