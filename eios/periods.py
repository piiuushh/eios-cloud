"""
Indian fiscal year (April to March) and fair comparisons.

The one rule that matters: when you compare two periods they must cover the
same days. "This FY so far" (1 Apr to 2 Dec) is compared with 1 Apr to 2 Dec
last year - never with the whole of last year.
"""

from dataclasses import dataclass
from datetime import date, timedelta


@dataclass
class Period:
    key: str
    label: str
    start: date
    end: date      # inclusive


def fy_start_year(d: date) -> int:
    """FY27 starts in April 2026, so a date in Jan 2027 belongs to start year 2026."""
    return d.year if d.month >= 4 else d.year - 1


def fy_label(d: date) -> str:
    return f"FY{(fy_start_year(d) + 1) % 100:02d}"


def fy_quarter(d: date) -> str:
    fiscal_month = (d.month - 4) % 12          # April = 0
    return f"{fy_label(d)} Q{fiscal_month // 3 + 1}"


def add_months(d: date, months: int) -> date:
    total = d.year * 12 + (d.month - 1) + months
    year, month = divmod(total, 12)
    month += 1
    last = (date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)).day
    return date(year, month, min(d.day, last))


def month_end(d: date) -> date:
    return add_months(date(d.year, d.month, 1), 1) - timedelta(days=1)


def last_complete_day(as_of: date) -> date:
    """Data is complete up to the day before the snapshot date."""
    return as_of - timedelta(days=1)


def same_days_last_year(p: Period) -> Period:
    def back(d: date) -> date:
        try:
            return d.replace(year=d.year - 1)
        except ValueError:                     # 29 Feb -> 28 Feb
            return d.replace(year=d.year - 1, day=28)
    return Period(p.key + "_ly", p.label + " (last year)", back(p.start), back(p.end))


# ---- the periods people actually ask for
def fy_to_date(as_of: date) -> Period:
    end = last_complete_day(as_of)
    return Period("fy_ytd", f"{fy_label(end)} to date", date(fy_start_year(end), 4, 1), end)


def last_fy(as_of: date) -> Period:
    y = fy_start_year(last_complete_day(as_of)) - 1
    return Period("last_fy", f"FY{(y + 1) % 100:02d}", date(y, 4, 1), date(y + 1, 3, 31))


def fiscal_year(start_year: int) -> Period:
    return Period(f"fy{start_year}", f"FY{(start_year + 1) % 100:02d}", date(start_year, 4, 1), date(start_year + 1, 3, 31))


def quarter_to_date(as_of: date) -> Period:
    end = last_complete_day(as_of)
    q_start_month = date(fy_start_year(end), 4, 1)
    start = add_months(q_start_month, ((end.month - 4) % 12) // 3 * 3)
    return Period("qtd", f"{fy_quarter(end).split()[1]} to date", start, end)


def last_quarter(as_of: date) -> Period:
    q = quarter_to_date(as_of)
    start = add_months(q.start, -3)
    return Period("last_q", fy_quarter(start), start, q.start - timedelta(days=1))


def month_to_date(as_of: date) -> Period:
    end = last_complete_day(as_of)
    return Period("mtd", "Month to date", date(end.year, end.month, 1), end)


def last_n_months(as_of: date, n: int) -> Period:
    """The last n *complete* months (the current, partial month is left out)."""
    end = date(as_of.year, as_of.month, 1) - timedelta(days=1)
    start = add_months(date(end.year, end.month, 1), -(n - 1))
    return Period(f"last_{n}m", f"Last {n} months", start, end)


def all_time() -> Period:
    return Period("all", "All time", date(2000, 1, 1), date(2099, 12, 31))


CHOICES = {
    "fy_ytd": ("FY to date", fy_to_date),
    "qtd": ("Quarter to date", quarter_to_date),
    "mtd": ("Month to date", month_to_date),
    "last_3m": ("Last 3 months", lambda a: last_n_months(a, 3)),
    "last_fy": ("Last FY", last_fy),
}


def resolve(choice: str, as_of: date) -> Period:
    return CHOICES.get(choice, CHOICES["fy_ytd"])[1](as_of)
