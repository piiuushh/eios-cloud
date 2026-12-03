"""
Raw source data -> one clean, typed table per dataset (pandas).

Rules:
1. Dates are parsed with an explicit format for each source - never guessed -
   so 03/04/2026 always means 3 April.
2. Every fix is counted ("139 amounts typed as text"), and the Data sources
   page shows the counts, so nobody has to trust the pipeline blindly.
3. One spelling per person: "PRIYA NAIR ", "Priya Nair" and
   "priya.nair@kestrel.example" all become "Priya Nair".
4. Every table gets the same date columns (event_date, event_month, fy,
   fy_quarter), so any table can be filtered by the same periods.
"""

import pandas as pd

from .config import MANIFEST
from .periods import fy_label, fy_quarter

NULL_WORDS = {"", "na", "n/a", "-", "--", "null", "none", "nan"}
PEOPLE = {p["name"].lower(): p for p in MANIFEST["people"]}
EMAILS = {p["name"].lower().replace(" ", ".") + "@" + MANIFEST["email_domain"]: p["name"] for p in MANIFEST["people"]}


class Fixes:
    """Counts what the cleaning step had to fix."""

    def __init__(self):
        self.counts = {"blank rows dropped": 0, "text amounts parsed": 0, "'NA' cells set to empty": 0,
                       "text dates parsed": 0, "names matched": 0, "month cells unpivoted": 0}

    def add(self, what, n):
        self.counts[what] += int(n)


# ---------------------------------------------------------------- column helpers
def is_null(s: pd.Series) -> pd.Series:
    return s.isna() | s.astype(str).str.strip().str.lower().isin(NULL_WORDS)


def to_number(s: pd.Series, fixes: Fixes) -> pd.Series:
    """'₹ 1,23,450' -> 123450.0 ; 'NA' -> NaN. Counts what it had to fix."""
    text = s.astype(str).str.strip()
    nulls = is_null(s)
    fixes.add("'NA' cells set to empty", (nulls & s.notna() & (text != "")).sum())
    cleaned = text.str.replace(r"^(₹|Rs\.?|INR)\s*", "", regex=True).str.replace(",", "", regex=False)
    fixes.add("text amounts parsed", ((cleaned != text) & ~nulls).sum())
    return pd.to_numeric(cleaned.where(~nulls), errors="coerce")


def to_date(s: pd.Series, fmt: str) -> pd.Series:
    return pd.to_datetime(s.where(~is_null(s)), format=fmt, errors="coerce").dt.date


def utc_to_ist_date(s: pd.Series) -> pd.Series:
    """System timestamps are UTC; the business day is Indian time (UTC+5:30)."""
    ts = pd.to_datetime(s, utc=True, errors="coerce")
    return ts.dt.tz_convert("Asia/Kolkata").dt.date


def match_person(s: pd.Series, fixes: Fixes) -> pd.Series:
    """Map any spelling or email of a known person to their one official name."""
    def one(value):
        if not isinstance(value, str) or not value.strip():
            return None
        key = " ".join(value.split()).lower()
        name = EMAILS.get(key) or (PEOPLE[key]["name"] if key in PEOPLE else None)
        return name or value.strip()
    out = s.map(one)
    fixes.add("names matched", (out.notna() & (out != s)).sum())
    return out


def team_of(names: pd.Series) -> pd.Series:
    return names.map(lambda n: PEOPLE.get(str(n).lower(), {}).get("team"))


def add_date_columns(df: pd.DataFrame, date_col: str) -> pd.DataFrame:
    d = df[date_col]
    df["event_date"] = d
    df["event_month"] = d.map(lambda x: x.strftime("%Y-%m") if pd.notna(x) else None)
    df["fy"] = d.map(lambda x: fy_label(x) if pd.notna(x) else None)
    df["fy_quarter"] = d.map(lambda x: fy_quarter(x) if pd.notna(x) else None)
    return df


# ---------------------------------------------------------------- one function per table
def clean_sales(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    blank = raw.isna().all(axis=1)
    fixes.add("blank rows dropped", blank.sum())
    raw = raw[~blank].copy()
    raw.columns = [c.strip() for c in raw.columns]            # 'Net Amount ' -> 'Net Amount'

    # Order Date: real Excel dates, except some typed as text '03-11-2026'
    as_text = raw["Order Date"].map(lambda v: isinstance(v, str))
    fixes.add("text dates parsed", as_text.sum())
    dates = pd.to_datetime(raw["Order Date"].where(~as_text), errors="coerce")
    dates = dates.fillna(pd.to_datetime(raw["Order Date"].where(as_text), format="%d-%m-%Y", errors="coerce"))

    df = pd.DataFrame({
        "order_date": dates.dt.date,
        "order_id": raw["Order ID"],
        "customer": raw["Customer"],
        "segment": raw["Segment"],
        "region": raw["Region"],
        "city": raw["City"],
        "product": raw["Product"],
        "category": raw["Category"],
        "sales_rep": match_person(raw["Sales Rep"], fixes),
        "channel": raw["Channel"],
        "quantity": to_number(raw["Qty"], fixes),
        "unit_price": to_number(raw["Unit Price (₹)"], fixes),
        "discount_pct": to_number(raw["Discount %"], fixes),
        "revenue": to_number(raw["Net Amount"], fixes),
        "cogs": to_number(raw["COGS"], fixes),
        "order_status": raw["Order Status"],
    })
    df["gross_profit"] = df["revenue"] - df["cogs"]
    return add_date_columns(df, "order_date")


def clean_opex(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    """Unpivot the wide sheet: one row per department x category x month."""
    header_row = raw.index[raw[0].astype(str).str.strip().str.lower() == "department"][0]
    grid = raw.iloc[header_row + 1:].copy()
    grid.columns = [str(c).strip() for c in raw.iloc[header_row]]
    grid = grid[grid["Type"].isin(["Budget", "Actual"])]
    month_cols = [c for c in grid.columns if c not in ("Department", "Cost Category", "Type")]

    long = grid.melt(id_vars=["Department", "Cost Category", "Type"], value_vars=month_cols, var_name="label", value_name="amount")
    fixes.add("month cells unpivoted", len(long))
    df = long.pivot_table(index=["Department", "Cost Category", "label"], columns="Type", values="amount", aggfunc="first").reset_index()
    month_start = pd.to_datetime(df["label"], format="%b-%y")
    # A month only counts once it has closed, so date each month at its END.
    # Then "to date" compares Apr-Nov with Apr-Nov, not a December with actuals against one without.
    df = pd.DataFrame({
        "month": month_start.dt.strftime("%Y-%m"),
        "department": df["Department"],
        "cost_category": df["Cost Category"],
        "budget": pd.to_numeric(df["Budget"], errors="coerce"),
        "actual": pd.to_numeric(df.get("Actual"), errors="coerce"),
        "month_end": (month_start + pd.offsets.MonthEnd(0)).dt.date,
    })
    df["variance"] = df["actual"] - df["budget"]
    return add_date_columns(df, "month_end")


def clean_employees(raw: pd.DataFrame, fixes: Fixes, as_of) -> pd.DataFrame:
    df = pd.DataFrame({
        "employee_id": raw["Emp ID"],
        "name": raw["Full Name"],
        "department": raw["Department"],
        "designation": raw["Designation"],
        "location": raw["Location"],
        "hire_date": to_date(raw["Date of Joining"], "%d-%b-%Y"),
        "exit_date": to_date(raw["Exit Date"], "%d-%b-%Y"),
        "exit_type": raw["Exit Type"].where(~is_null(raw["Exit Type"])),
        "employment_type": raw["Employment Type"],
        "gender": raw["Gender"],
        "manager": raw["Reporting Manager"],
        "annual_ctc": to_number(raw["Annual CTC"], fixes),
        "rating": to_number(raw["Last Rating"], fixes),
    })
    df["is_active"] = df["exit_date"].map(lambda d: 0 if pd.notna(d) and d <= as_of else 1)
    return add_date_columns(df, "hire_date")


def clean_campaigns(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    df = pd.DataFrame({
        "week_start": to_date(raw["Week Starting"], "%d/%m/%Y"),
        "campaign": raw["Campaign"],
        "channel": raw["Channel"],
        "spend": to_number(raw["Spend (INR)"], fixes),
        "impressions": to_number(raw["Impressions"], fixes),
        "clicks": to_number(raw["Clicks"], fixes),
        "leads": to_number(raw["Leads (MQL)"], fixes),
        "sqls": to_number(raw["SQLs"], fixes),
    })
    return add_date_columns(df, "week_start")


def clean_opportunities(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    df = pd.DataFrame({
        "opportunity_id": raw["opportunityId"],
        "created_date": utc_to_ist_date(raw["createdAt"]),
        "account": raw["accountName"],
        "owner": match_person(raw["ownerName"], fixes),
        "segment": raw["segment"],
        "region": raw["region"],
        "product": raw["productInterest"],
        "lead_source": raw["leadSource"],
        "stage": raw["stage"],
        "probability": pd.to_numeric(raw["probability"], errors="coerce"),
        "amount": pd.to_numeric(raw["amount"], errors="coerce"),
        "expected_close_date": to_date(raw["expectedCloseDate"], "%Y-%m-%d"),
        "closed_date": utc_to_ist_date(raw["closedAt"]),
        "loss_reason": raw["lossReason"],
    })
    df["is_open"] = (~df["stage"].str.startswith("Closed")).astype(int)
    df["is_won"] = (df["stage"] == "Closed Won").astype(int)
    df["cycle_days"] = (pd.to_datetime(df["closed_date"]) - pd.to_datetime(df["created_date"])).dt.days
    return add_date_columns(df, "created_date")


def clean_subscriptions(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    df = pd.DataFrame({
        "subscription_id": raw["subscription_id"],
        "customer": raw["customer_name"],
        "plan": raw["plan"],
        "mrr": to_number(raw["mrr_inr"], fixes),
        "billing_cycle": raw["billing_cycle"],
        "start_date": to_date(raw["start_date"], "%Y-%m-%d"),
        "cancel_date": to_date(raw["cancelled_at"].str[:10], "%Y-%m-%d"),
        "status": raw["status"].str.title(),
    })
    return add_date_columns(df, "start_date")


def clean_invoices(raw: pd.DataFrame, fixes: Fixes, as_of) -> pd.DataFrame:
    customer = raw["CUSTOMER_NAME"].str.title().str.replace(r"\bLlp\b", "LLP", regex=True)
    fixes.add("names matched", (customer != raw["CUSTOMER_NAME"]).sum())
    df = pd.DataFrame({
        "invoice_no": raw["INVOICE_NO"],
        "invoice_date": to_date(raw["INVOICE_DATE"], "%Y%m%d"),
        "due_date": to_date(raw["DUE_DATE"], "%Y%m%d"),
        "payment_date": to_date(raw["PAYMENT_DATE"], "%Y%m%d"),
        "customer": customer,
        "sales_order_id": raw["SALES_ORDER"],
        "business_unit": raw["BU"].str.title(),
        "amount": pd.to_numeric(raw["AMOUNT_EXCL_TAX"], errors="coerce"),
        "gst": pd.to_numeric(raw["GST"], errors="coerce"),
    })
    # Status as of the snapshot date
    def status(row):
        if pd.notna(row.payment_date) and row.payment_date <= as_of:
            return "Paid"
        return "Overdue" if row.due_date < as_of else "Open"
    df["status"] = df.apply(status, axis=1)
    paid, inv, due = pd.to_datetime(df["payment_date"]), pd.to_datetime(df["invoice_date"]), pd.to_datetime(df["due_date"])
    df["days_to_pay"] = (paid - inv).dt.days
    df["days_overdue"] = ((pd.Timestamp(as_of) - due).dt.days).where(df["status"] == "Overdue")
    return add_date_columns(df, "invoice_date")


def clean_tickets(raw: pd.DataFrame, fixes: Fixes) -> pd.DataFrame:
    created = pd.to_datetime(raw["CREATED_AT"], utc=True)
    resolved = pd.to_datetime(raw["RESOLVED_AT"], utc=True, errors="coerce")
    df = pd.DataFrame({
        "ticket_id": raw["TICKET_ID"],
        "created_date": utc_to_ist_date(raw["CREATED_AT"]),
        "resolved_date": utc_to_ist_date(raw["RESOLVED_AT"]),
        "customer": raw["CUSTOMER"],
        "priority": raw["PRIORITY"],
        "category": raw["CATEGORY"],
        "channel": raw["CHANNEL"],
        "assignee": match_person(raw["ASSIGNEE"], fixes),
        "status": raw["STATUS"],
        "first_response_mins": pd.to_numeric(raw["FIRST_RESPONSE_MINS"], errors="coerce"),
        "resolution_hours": ((resolved - created).dt.total_seconds() / 3600).round(1),
        "csat": pd.to_numeric(raw["CSAT"], errors="coerce"),
        "sla_breached": (raw["SLA_BREACHED"] == "Y").astype(int),
    })
    df["is_open"] = df["resolved_date"].isna().astype(int)
    return add_date_columns(df, "created_date")


def clean(table: str, raw: pd.DataFrame, as_of) -> tuple[pd.DataFrame, dict]:
    fixes = Fixes()
    if table == "sales":
        df = clean_sales(raw, fixes)
    elif table == "opex":
        df = clean_opex(raw, fixes)
    elif table == "employees":
        df = clean_employees(raw, fixes, as_of)
    elif table == "campaigns":
        df = clean_campaigns(raw, fixes)
    elif table == "opportunities":
        df = clean_opportunities(raw, fixes)
    elif table == "subscriptions":
        df = clean_subscriptions(raw, fixes)
    elif table == "invoices":
        df = clean_invoices(raw, fixes, as_of)
    elif table == "tickets":
        df = clean_tickets(raw, fixes)
    else:
        raise ValueError(f"Unknown table {table}")
    return df, {k: v for k, v in fixes.counts.items() if v}
