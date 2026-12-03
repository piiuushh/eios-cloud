"""Indian number formatting (lakh / crore) and plain-English answer sentences."""

import math
from datetime import date

from .kpis import KPIS


def money(v) -> str:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "-"
    a = abs(v)
    sign = "-" if v < 0 else ""
    if a >= 1e7:
        return f"{sign}₹{a / 1e7:.2f} Cr"
    if a >= 1e5:
        return f"{sign}₹{a / 1e5:.2f} L"
    return f"{sign}₹{a:,.0f}"


def number(v, kind: str) -> str:
    """Format one value. kind: money | int | pct | num | text."""
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "-"
    if isinstance(v, date):
        return v.strftime("%d %b %Y")
    if not isinstance(v, (int, float)):
        return str(v)
    if kind == "money":
        return money(v)
    if kind == "pct":
        return f"{v:.1f}%"
    if kind == "int":
        return f"{round(v):,}"
    if kind == "num":
        return f"{v:,.1f}" if abs(v) < 1000 else f"{v:,.0f}"
    return str(v)


def column_kind(name: str, values: list, kpi_hint: str | None = None) -> str:
    """Guess how to show a result column: KPI columns use their own format."""
    if name in KPIS:
        return KPIS[name]["fmt"]
    if name in ("this_period", "same_period_last_year") and kpi_hint in KPIS:
        return KPIS[kpi_hint]["fmt"]
    base = name.replace("_last_year", "")
    if base in KPIS:
        return KPIS[base]["fmt"]
    sample = next((v for v in values if v is not None), None)
    if not isinstance(sample, (int, float)):
        return "text"
    n = name.lower()
    if any(w in n for w in ("pct", "rate", "margin", "share")):
        return "pct"
    if any(w in n for w in ("revenue", "amount", "premium", "spend", "mrr", "value", "cost", "ctc", "budget", "actual", "price")):
        return "money"
    if any(w in n for w in ("count", "orders", "tickets", "leads", "units", "headcount", "hires", "number", "n_", "days")):
        return "int"
    return "num"


def label(col: str) -> str:
    if col in KPIS:
        return KPIS[col]["label"]
    return col.replace("_", " ").capitalize()


def describe(columns: list[str], rows: list[tuple], kinds: list[str], period_label: str = "") -> str:
    """One sentence that answers the question, built from the result."""
    when = f" ({period_label})" if period_label else ""
    if not rows:
        return "No rows matched. Try a wider period or fewer filters."

    # current vs same period last year
    if columns[:2] == ["this_period", "same_period_last_year"]:
        a, b = rows[0][0], rows[0][1]
        k = kinds[0]
        if a is None or b is None:
            return f"This period: {number(a, k)}. Same days last year: {number(b, k)}."
        if k == "pct":
            return f"{number(a, k)} this period vs {number(b, k)} for the same days last year ({a - b:+.1f} points)."
        change = (a - b) / abs(b) * 100 if b else None
        trend = "" if change is None else f" - {'up' if change >= 0 else 'down'} {abs(change):.1f}%"
        return f"{number(a, k)} this period vs {number(b, k)} for the same days last year{trend}."

    # a single number
    if len(rows) == 1 and len(columns) == 1:
        return f"{label(columns[0])}{when}: {number(rows[0][0], kinds[0])}."

    # a breakdown or a trend: first column is the label, the rest are numbers
    numeric = [i for i, k in enumerate(kinds) if i > 0 and k in ("money", "int", "pct", "num")]
    if numeric and kinds[0] == "text":
        i = numeric[0]
        if columns[0] in ("month", "event_month", "fy_quarter", "fy") and len(rows) > 1:
            first, last = rows[0], rows[-1]
            high = max(rows, key=lambda r: r[i] if r[i] is not None else -math.inf)
            return (f"{label(columns[i])} went from {number(first[i], kinds[i])} in {first[0]} to "
                    f"{number(last[i], kinds[i])} in {last[0]}; the high was {number(high[i], kinds[i])} in {high[0]}.")
        def show(r):
            if len(numeric) > 1:
                return f"{r[0]} (" + ", ".join(f"{label(columns[j])} {number(r[j], kinds[j])}" for j in numeric[:3]) + ")"
            return f"{r[0]} ({number(r[i], kinds[i])})"
        top = "; ".join(show(r) for r in rows[:3 if len(numeric) == 1 else 2])
        return f"{'Result' if len(rows) == 1 else 'First'}{when}: {top}."
    return f"{len(rows)} rows returned{when}."
