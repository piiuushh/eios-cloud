"""
The built-in Ask engine: plain keyword rules, no model.

It reads a question and fills in the same query plan Ollama fills in (see
plan.py): which KPIs, broken down by what, which period, which filters.
It can't understand everything, but it is instant, needs nothing installed,
and its numbers always match the dashboard.
"""

import re
from datetime import date
from functools import lru_cache

from .kpis import KPIS
from .plan import DIMENSIONS, LIST_COLUMNS
from .warehouse import query

# words people use for each dimension
DIMENSION_WORDS = {
    "customer": ["customer", "customers", "client", "clients", "account", "accounts", "company", "companies"],
    "sales_rep": ["rep", "reps", "sales rep", "salesperson", "who"],
    "support_agent": ["agent", "agents", "support agent", "engineer"],
    "region": ["region", "regions", "zone", "territory"],
    "city": ["city", "cities"],
    "product": ["product", "products"],
    "product_category": ["category", "categories", "product line"],
    "segment": ["segment", "segments", "company size"],
    "sales_channel": ["sales channel"],
    "marketing_channel": ["channel", "channels", "platform"],
    "campaign": ["campaign", "campaigns"],
    "lead_source": ["source", "sources", "lead source"],
    "deal_stage": ["stage", "stages", "funnel"],
    "loss_reason": ["reason", "reasons", "loss reason", "why"],
    "plan": ["plan", "plans", "tier"],
    "department": ["department", "departments", "dept", "team", "teams"],
    "cost_category": ["cost category", "expense type"],
    "office": ["office", "offices", "location", "locations"],
    "job_title": ["role", "roles", "designation", "job title"],
    "gender": ["gender"],
    "ticket_priority": ["priority", "priorities", "severity"],
    "ticket_category": ["ticket category", "issue type", "category of ticket"],
}
TABLE_WORDS = {
    "sales": ["order", "orders", "sales"], "opportunities": ["deal", "deals", "opportunities", "pipeline"],
    "subscriptions": ["subscription", "subscriptions", "subscribers"], "invoices": ["invoice", "invoices"],
    "employees": ["employee", "employees", "staff", "people", "leavers", "joiners"], "campaigns": ["campaign", "campaigns"],
    "tickets": ["ticket", "tickets"],
}
NUMBERS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "ten": 10, "twelve": 12}
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                      "september", "october", "november", "december"], start=1)}


def has(text: str, phrase: str) -> bool:
    return re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", text) is not None


def num(word: str) -> int:
    return NUMBERS.get(word) or int(word)


@lru_cache(maxsize=1)
def known_values() -> list[tuple[str, str, str]]:
    """(lower-case value, dimension, real value) for values people might type, longest first."""
    out = []
    for dim, tables in DIMENSIONS.items():
        if dim in ("customer", "status"):
            continue
        for table, column in tables.items():
            _, rows = query(f'SELECT DISTINCT "{column}" FROM {table} WHERE "{column}" IS NOT NULL')
            for (v,) in rows:
                v = str(v)
                out.append((v.lower(), dim, v))
                if dim in ("sales_rep", "support_agent"):
                    out.append((v.split()[0].lower(), dim, v))     # first names work too
    out.sort(key=lambda x: -len(x[0]))
    return out


def find_kpis(q: str) -> list[str]:
    """All KPIs named in the question, longest phrase first so 'spend on' beats 'spend'."""
    phrases = sorted(((w, key) for key, k in KPIS.items() for w in k["words"]), key=lambda x: -len(x[0]))
    found, used = {}, q
    for phrase, key in phrases:
        m = re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", used)
        if m and key not in found:
            found[key] = m.start()                   # remember where it was mentioned
            used = used[:m.start()] + " " * len(phrase) + used[m.end():]   # don't match the same words twice
    # keep the order of the question: "tickets and their revenue" ranks by tickets
    return sorted(found, key=found.get)[:3]


def find_period(q: str, today: date) -> dict:
    m = re.search(r"\b(?:last|past|previous)\s+(\d+|\w+)\s+months?\b", q)
    if m and (m.group(1).isdigit() or m.group(1) in NUMBERS):
        n = num(m.group(1))
        return {"period": {3: "last_3_months", 6: "last_6_months", 12: "last_12_months"}.get(n, "last_12_months" if n > 6 else "last_3_months")}
    m = re.search(r"\bfy\s?'?(\d{2,4})\b", q)
    if m:
        yy = int(m.group(1)) % 100
        start_year = 2000 + yy - 1
        if start_year == (today.year if today.month >= 4 else today.year - 1):
            return {"period": "this_fiscal_year"}
        return {"period": "custom", "custom_start": f"{start_year}-04-01", "custom_end": f"{start_year + 1}-03-31"}
    if re.search(r"\b(last|previous)\s+(fy|year|financial year|fiscal year)\b", q):
        return {"period": "last_fiscal_year"}
    if re.search(r"\b(this|current)\s+quarter\b|\bqtd\b", q):
        return {"period": "this_quarter"}
    if re.search(r"\b(last|previous)\s+quarter\b", q):
        return {"period": "last_quarter"}
    if re.search(r"\b(this|current)\s+month\b|\bmtd\b", q):
        return {"period": "this_month"}
    if re.search(r"\b(last|previous)\s+month\b", q):
        return {"period": "last_month"}
    if re.search(r"\b(all time|ever|overall)\b", q):
        return {"period": "all_time"}
    for name, month in MONTHS.items():
        m = re.search(rf"\b(?:in|for|during)\s+{name[:3]}\w*(?:\s+(20\d\d))?\b", q)
        if m:
            year = int(m.group(1)) if m.group(1) else (today.year if month <= today.month else today.year - 1)
            last_day = (date(year + (month == 12), month % 12 + 1, 1) - date.resolution).day
            return {"period": "custom", "custom_start": f"{year}-{month:02d}-01", "custom_end": f"{year}-{month:02d}-{last_day:02d}"}
    return {"period": "this_fiscal_year"}


def find_group(q: str) -> str:
    if re.search(r"\b(trend|monthly|over time|month wise|each month|per month|by month)\b", q):
        return "month"
    if re.search(r"\b(quarterly|by quarter)\b", q):
        return "quarter"
    cue = r"(?:by|per|each|across|top\s+\d+|top|bottom|best|worst|highest|lowest|which|most)"
    best, best_len = "none", 0
    for dim, words in DIMENSION_WORDS.items():
        for w in words:
            mentioned = (re.search(rf"\b{cue}\s+(?:\d+\s+)?{re.escape(w)}\b", q)          # "by region", "top 5 customers"
                         or re.search(rf"^\s*{re.escape(w)}\s+(with|who|that)\b", q)       # "customers with ..."
                         or (w == "who" and has(q, "who")))
            if len(w) > best_len and mentioned:
                best, best_len = dim, len(w)
    return best


def to_plan(question: str, today: date) -> dict | None:
    """Question -> plan, or None if no KPI or table could be recognised."""
    q = " " + re.sub(r"[?!,;:()\"]", " ", question.lower()) + " "
    plan = {"kind": "kpi", "kpis": [], "group_by": "none", "compare_last_year": False, "filters": [],
            "sort": "desc", "limit": 0, "require_all": False, "list_table": "none"}

    # "vs last year" is a comparison, not the period being asked about
    if re.search(r"\b(vs|versus|compared|compare|growth|yoy|year on year)\b", q):
        plan["compare_last_year"] = True
        q_for_period = re.sub(r"\b(vs\.?|versus|compared (to|with)|than)\s+(the\s+)?(same period\s+)?last\s+(year|fy)\b", " ", q)
    else:
        q_for_period = q
    plan.update(find_period(q_for_period, today))

    wants_list = re.search(r"\b(list|show all|show me all|show me the)\b", q)
    table = next((t for t, words in TABLE_WORDS.items() if any(has(q, w) for w in words)), None)
    if wants_list and table in LIST_COLUMNS:
        plan.update(kind="list", list_table=table, period=plan["period"] if plan["period"] != "this_fiscal_year" else "all_time", limit=25)
        if has(q, "overdue") and table == "invoices":
            plan["filters"].append({"dimension": "status", "value": "Overdue"})
        if has(q, "open") and table == "tickets":
            plan["filters"].append({"dimension": "status", "value": "Open"})
    else:
        plan["kpis"] = find_kpis(q)
        if not plan["kpis"]:
            return None
        plan["group_by"] = find_group(q)

    # filters: known values mentioned in the question ("Gateway Pro", "Engineering", "P1"...)
    taken = q
    dimension_words = {w for words in DIMENSION_WORDS.values() for w in words}
    for value, dim, real in known_values():
        if value in dimension_words:      # "by product" is a breakdown, not the department called "Product"
            continue
        if len(value) >= 3 and dim != plan["group_by"] and has(taken, value):
            plan["filters"].append({"dimension": dim, "value": real})
            taken = taken.replace(value, " ")

    m = re.search(r"\b(top|best|highest|largest|bottom|worst|lowest|least)\s+(\d+|\w+)\b", q)
    if m:
        plan["sort"] = "asc" if m.group(1) in ("bottom", "worst", "lowest", "least") else "desc"
        if m.group(2).isdigit() or m.group(2) in NUMBERS:
            plan["limit"] = num(m.group(2))
        elif plan["group_by"] != "none":
            plan["limit"] = 10
    if re.search(r"\b(and also|both|as well as)\b", q):
        plan["require_all"] = True
    return plan


EXAMPLES = [
    "Revenue this year vs last year",
    "Top 5 customers by revenue",
    "Revenue by region last quarter",
    "Gross margin by product",
    "Monthly revenue trend",
    "Win rate by lead source",
    "What is our open pipeline?",
    "MRR by plan",
    "Churn rate last 6 months",
    "Overdue by customer",
    "Opex vs budget by department",
    "Attrition by department",
    "Headcount trend",
    "Cost per lead by channel",
    "SLA met by priority",
    "List overdue invoices",
]
