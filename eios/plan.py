"""
A question becomes a small "query plan", and the plan becomes SQL.

    plan = {
        "kind": "kpi",                      # or "list" (show rows) or "custom"
        "kpis": ["tickets_created", "revenue"],
        "group_by": "customer",             # or "none", "month", "quarter", "year"
        "period": "this_fiscal_year",
        "compare_last_year": False,
        "filters": [{"dimension": "region", "value": "West"}],
        "sort": "desc", "limit": 5,
        "require_all": False,               # True = only rows that have every KPI
        "list_table": "none",
    }

Both Ask engines produce this: the built-in parser (ask_builtin.py) with
keyword rules, and Ollama by reading the question. compile_plan() then writes
the SQL from the official KPI definitions - so the answer always matches the
dashboard, and a model can never invent a column.
"""

from datetime import date, timedelta

from . import periods as P
from .kpis import KPIS, date_sql, kpi_sql, sql_literal, trend_sql
from .warehouse import query

# One business word -> the column that means it in each table.
DIMENSIONS = {
    "customer": {"sales": "customer", "opportunities": "account", "subscriptions": "customer", "invoices": "customer", "tickets": "customer"},
    "sales_rep": {"sales": "sales_rep", "opportunities": "owner"},
    "support_agent": {"tickets": "assignee"},
    "region": {"sales": "region", "opportunities": "region", "customers": "region"},
    "city": {"sales": "city", "customers": "city"},
    "product": {"sales": "product", "opportunities": "product"},
    "product_category": {"sales": "category"},
    "segment": {"sales": "segment", "opportunities": "segment", "customers": "segment"},
    "sales_channel": {"sales": "channel"},
    "marketing_channel": {"campaigns": "channel"},
    "campaign": {"campaigns": "campaign"},
    "lead_source": {"opportunities": "lead_source"},
    "deal_stage": {"opportunities": "stage"},
    "loss_reason": {"opportunities": "loss_reason"},
    "plan": {"subscriptions": "plan"},
    "department": {"employees": "department", "opex": "department"},
    "cost_category": {"opex": "cost_category"},
    "office": {"employees": "location"},
    "job_title": {"employees": "designation"},
    "gender": {"employees": "gender"},
    "ticket_priority": {"tickets": "priority"},
    "ticket_category": {"tickets": "category"},
    "status": {"sales": "order_status", "invoices": "status", "tickets": "status", "subscriptions": "status", "opportunities": "stage"},
}
TIME_GROUPS = {"month": "event_month", "quarter": "fy_quarter", "year": "fy"}
PERIODS = ["this_fiscal_year", "last_fiscal_year", "this_quarter", "last_quarter", "this_month", "last_month",
           "last_3_months", "last_6_months", "last_12_months", "all_time", "custom"]
LIST_COLUMNS = {
    "sales": "order_date, order_id, customer, product, sales_rep, region, revenue, order_status",
    "opportunities": "created_date, opportunity_id, account, owner, product, stage, amount, expected_close_date",
    "subscriptions": "subscription_id, customer, plan, mrr, start_date, cancel_date, status",
    "invoices": "invoice_no, invoice_date, due_date, customer, amount, status, days_overdue",
    "employees": "employee_id, name, department, designation, location, hire_date, exit_date",
    "campaigns": "week_start, campaign, channel, spend, clicks, leads, sqls",
    "tickets": "ticket_id, created_date, customer, priority, category, assignee, status, resolution_hours",
}
LIST_ORDER = {"sales": "revenue", "opportunities": "amount", "subscriptions": "mrr", "invoices": "amount",
              "employees": "hire_date", "campaigns": "spend", "tickets": "created_date"}


class NeedsCustomSQL(Exception):
    """The plan format can't express this question."""


# ---------------------------------------------------------------- for Ollama
def plan_schema() -> dict:
    """JSON schema passed to Ollama's `format` - the model can only pick values that exist."""
    return {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["kpi", "list", "custom"]},
            "kpis": {"type": "array", "items": {"type": "string", "enum": list(KPIS)}, "maxItems": 3},
            "group_by": {"type": "string", "enum": ["none", *TIME_GROUPS, *DIMENSIONS]},
            "period": {"type": "string", "enum": PERIODS},
            "custom_start": {"type": "string"},
            "custom_end": {"type": "string"},
            "compare_last_year": {"type": "boolean"},
            "filters": {"type": "array", "maxItems": 4, "items": {"type": "object", "required": ["dimension", "value"],
                        "properties": {"dimension": {"type": "string", "enum": list(DIMENSIONS)}, "value": {"type": "string"}}}},
            "sort": {"type": "string", "enum": ["desc", "asc"]},
            "limit": {"type": "integer"},
            "require_all": {"type": "boolean"},
            "list_table": {"type": "string", "enum": ["none", *LIST_COLUMNS]},
        },
        "required": ["kind", "kpis", "group_by", "period", "compare_last_year", "filters", "sort", "limit", "require_all", "list_table"],
    }


def plan_prompt(company: str, as_of: date) -> str:
    """The same for every question, so Ollama can cache it and only read the new question."""
    ytd = P.fy_to_date(as_of)
    lines = [
        f"You turn a business question about {company} into a JSON query plan. You never write SQL.",
        f"Today is {as_of}. The fiscal year runs April-March; this fiscal year is {ytd.start} to {ytd.end}. 'This year' means this fiscal year.",
        "",
        "FIELDS",
        '- kind: "kpi" for numbers, rankings and trends; "list" to show individual records ("list overdue invoices"); "custom" only if no KPI below fits.',
        "- kpis: 1-3 KPI keys from the catalogue. KPIs from different tables are fine - they are joined on group_by.",
        '- group_by: "none" for one number; "month"/"quarter"/"year" for a trend; otherwise the dimension to break down or rank by.',
        "- period: default this_fiscal_year. Use custom + custom_start/custom_end (YYYY-MM-DD) for a named month or date range.",
        '- compare_last_year: true for "vs last year", "growth", "compared to the same period".',
        '- filters: values the question restricts to, e.g. {"dimension": "lead_source", "value": "LinkedIn"}.',
        '- sort/limit: "top 5" -> desc, 5; "lowest/worst" -> asc; limit 0 = no limit.',
        '- require_all: true only for "items that have BOTH/ALL" ("customers with overdue invoices AND open tickets").',
        '- list_table: the table to list when kind is "list", otherwise "none".',
        "",
        "KPI CATALOGUE (key: meaning)",
    ]
    for key, k in KPIS.items():
        lines.append(f"  {key}: {k['label']} - {k['desc']} [{k['team']}]")
    lines += [
        "",
        "DIMENSIONS: " + ", ".join(DIMENSIONS),
        "Tip: lead_source holds where deals came from (LinkedIn, Google Ads, Referral...). marketing_channel is for campaign spend and leads.",
        "",
        "EXAMPLES",
        'Q: top 5 customers by support tickets this year and their revenue -> {"kind":"kpi","kpis":["tickets_created","revenue"],"group_by":"customer","period":"this_fiscal_year","compare_last_year":false,"filters":[],"sort":"desc","limit":5,"require_all":false,"list_table":"none"}',
        'Q: headcount trend -> {"kind":"kpi","kpis":["headcount"],"group_by":"month","period":"last_12_months","compare_last_year":false,"filters":[],"sort":"desc","limit":0,"require_all":false,"list_table":"none"}',
        'Q: revenue this quarter vs last year -> {"kind":"kpi","kpis":["revenue"],"group_by":"none","period":"this_quarter","compare_last_year":true,"filters":[],"sort":"desc","limit":0,"require_all":false,"list_table":"none"}',
        'Q: list overdue invoices -> {"kind":"list","kpis":[],"group_by":"none","period":"all_time","compare_last_year":false,"filters":[{"dimension":"status","value":"Overdue"}],"sort":"desc","limit":25,"require_all":false,"list_table":"invoices"}',
        'Q: customers with overdue invoices and open tickets -> {"kind":"kpi","kpis":["ar_overdue","open_tickets"],"group_by":"customer","period":"this_fiscal_year","compare_last_year":false,"filters":[],"sort":"desc","limit":0,"require_all":true,"list_table":"none"}',
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------- plan -> SQL
def period_for(plan: dict, as_of: date) -> P.Period:
    name = plan.get("period", "this_fiscal_year")
    if name == "custom":
        try:
            start, end = date.fromisoformat(plan["custom_start"]), date.fromisoformat(plan["custom_end"])
            end = min(end, P.last_complete_day(as_of))
            if start <= end:
                return P.Period("custom", f"{start:%d %b %Y} to {end:%d %b %Y}", start, end)
        except (KeyError, ValueError, TypeError):
            pass
        name = "this_fiscal_year"
    if name == "last_12_months":
        p = P.last_n_months(as_of, 12)
        return P.Period("last_12m", "Last 12 months", p.start, P.last_complete_day(as_of))
    return {
        "this_fiscal_year": P.fy_to_date, "last_fiscal_year": P.last_fy, "this_quarter": P.quarter_to_date,
        "last_quarter": P.last_quarter, "this_month": P.month_to_date,
        "last_month": lambda a: P.last_n_months(a, 1), "last_3_months": lambda a: P.last_n_months(a, 3),
        "last_6_months": lambda a: P.last_n_months(a, 6), "all_time": lambda a: P.all_time(),
    }.get(name, P.fy_to_date)(as_of)


def _match_value(table: str, column: str, value: str) -> str | None:
    """Find the real value in the data: exact (any case) first, then 'contains'."""
    v = str(value).strip().lower()
    if not v:
        return None
    _, rows = query(f'SELECT DISTINCT "{column}" FROM {table} WHERE "{column}" IS NOT NULL')
    values = [str(r[0]) for r in rows]
    for x in values:
        if x.lower() == v:
            return x
    for x in values:
        if v in x.lower() or x.lower() in v:
            return x
    return None


def filters_for(table: str, plan: dict, notes: list) -> dict:
    out = {}
    for f in plan.get("filters", []):
        column = DIMENSIONS.get(f.get("dimension"), {}).get(table)
        if not column:
            continue
        if table == "opportunities" and column == "stage" and str(f["value"]).lower() in ("won", "lost"):
            out[column] = "Closed " + str(f["value"]).title()
            continue
        real = _match_value(table, column, f["value"])
        if real is None:
            notes.append(f"No {f['dimension']} called '{f['value']}' in {table} - filter ignored.")
        else:
            out[column] = real
    return out


def compile_plan(plan: dict, as_of: date) -> tuple[str, list[str], P.Period]:
    """Turn a plan into (sql, notes for the user, period)."""
    notes: list[str] = []
    period = period_for(plan, as_of)
    limit = max(0, min(50, int(plan.get("limit") or 0)))
    asc = plan.get("sort") == "asc"

    # ---- show individual rows
    if plan.get("kind") == "list":
        table = plan.get("list_table")
        if table not in LIST_COLUMNS:
            raise NeedsCustomSQL("no table to list")
        where = [f'"{c}" = {sql_literal(v)}' for c, v in filters_for(table, plan, notes).items()]
        if period.key != "all":
            where.insert(0, f"event_date BETWEEN {date_sql(period.start)} AND {date_sql(period.end)}")
        sql = f"SELECT {LIST_COLUMNS[table]}\nFROM {table}"
        sql += ("\nWHERE " + "\n  AND ".join(where)) if where else ""
        order = "ASC" if asc or table == "tickets" else "DESC"
        sql += f"\nORDER BY {LIST_ORDER[table]} {order}\nLIMIT {limit or 25}"
        return sql, [f"Listing {table}{'' if period.key == 'all' else ', ' + period.label}."] + notes, period

    kpis = [k for k in plan.get("kpis", []) if k in KPIS]
    if plan.get("kind") == "custom" or not kpis:
        raise NeedsCustomSQL("no KPI fits")
    notes.append("KPIs: " + ", ".join(KPIS[k]["label"] for k in kpis) + ".")
    notes.append(f"Period: {period.label} ({period.start:%d %b %Y} to {period.end:%d %b %Y})." if period.key != "all" else "Period: all dates.")
    group = plan.get("group_by", "none")

    # ---- one number per KPI (optionally vs the same days last year)
    if group == "none":
        compare = bool(plan.get("compare_last_year")) and period.key != "all"
        parts = []
        for k in kpis:
            f = filters_for(KPIS[k]["table"], plan, notes)
            name = "this_period" if compare and len(kpis) == 1 else k
            parts.append(f"  ({kpi_sql(k, period, as_of, f)}) AS {name}")
            if compare and KPIS[k]["kind"] != "snapshot":
                ly = P.same_days_last_year(period)
                parts.append(f"  ({kpi_sql(k, ly, as_of, f)}) AS {'same_period_last_year' if len(kpis) == 1 else k + '_last_year'}")
        if compare:
            ly = P.same_days_last_year(period)
            notes.append(f"Compared with the same days last year ({ly.start:%d %b %Y} to {ly.end:%d %b %Y}).")
        return "SELECT\n" + ",\n".join(p.replace("\n", " ") for p in parts), notes, period

    # ---- over time: one CTE per KPI, joined on the month
    if group in TIME_GROUPS:
        ctes = []
        for i, k in enumerate(kpis):
            f = filters_for(KPIS[k]["table"], plan, notes)
            if KPIS[k]["kind"] == "flow":
                col = "month" if (KPIS[k]["table"] == "opex" and group == "month") else TIME_GROUPS[group]
                inner = kpi_sql(k, period, as_of, f, group_by=col)
                ctes.append(f"m{i} AS (SELECT {col} AS t, {k} FROM ({inner}))")
            else:     # positions like headcount are measured at each month end
                inner = trend_sql(k, period, as_of, f)
                ctes.append(f"m{i} AS (SELECT month AS t, {k} FROM ({inner}))")
        joins = "".join(f"\nLEFT JOIN m{i} ON m{i}.t = m0.t" for i in range(1, len(kpis)))
        cols = ", ".join(f"m{i}.{k}" for i, k in enumerate(kpis))
        if any(KPIS[k]["kind"] != "flow" for k in kpis):
            notes.append("Positions like headcount or MRR are measured at each month end.")
        return f"WITH {', '.join(ctes)}\nSELECT m0.t AS {group}, {cols}\nFROM m0{joins}\nORDER BY 1", notes, period

    # ---- by a business dimension, maybe across several tables
    usable = [k for k in kpis if DIMENSIONS.get(group, {}).get(KPIS[k]["table"])]
    for k in kpis:
        if k not in usable:
            notes.append(f"{KPIS[k]['label']} can't be broken down by {group} - left out.")
    if not usable:
        raise NeedsCustomSQL("dimension doesn't fit the KPIs")
    ctes = []
    for i, k in enumerate(usable):
        col = DIMENSIONS[group][KPIS[k]["table"]]
        inner = kpi_sql(k, period, as_of, filters_for(KPIS[k]["table"], plan, notes), group_by=col)
        ctes.append(f"m{i} AS (SELECT {col} AS grp, {k} FROM ({inner}))")
    require_all = bool(plan.get("require_all")) and len(usable) > 1
    join = "JOIN" if require_all else "LEFT JOIN"
    joins = "".join(f"\n{join} m{i} ON m{i}.grp = m0.grp" for i in range(1, len(usable)))
    where = ("\nWHERE " + " AND ".join(f"COALESCE(m{i}.{k}, 0) <> 0" for i, k in enumerate(usable))) if require_all else ""
    cols = ", ".join(f"m{i}.{k}" for i, k in enumerate(usable))
    sql = (f"WITH {', '.join(ctes)}\nSELECT m0.grp AS {group}, {cols}\nFROM m0{joins}{where}\n"
           f"ORDER BY m0.{usable[0]} {'ASC' if asc else 'DESC'}\nLIMIT {limit or 50}")
    if len(usable) > 1:
        notes.append(f"Each KPI is computed in its own table, then joined on {group.replace('_', ' ')} (no double counting).")
    if require_all:
        notes.append("Only rows that have every one of these KPIs are kept.")
    return sql, notes, period
