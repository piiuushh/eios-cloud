"""
The KPI catalogue: one official SQL definition per KPI.

Every page - the dashboard, the Ask page (both engines) - builds its SQL from
these definitions and never writes its own formula. So "revenue" is the same
number everywhere, and changing a definition here changes it everywhere.

Three kinds of KPI:
  flow      activity inside the period: rows are filtered by event_date
            (revenue, hires, tickets created)
  balance   a position at the end of the period, worked out from start/end
            dates on each row (headcount, MRR, money still owed).
            {start} and {end} in the SQL are replaced by the period's dates.
  snapshot  the state today, whatever period you pick (open pipeline, backlog)
"""

from datetime import date

from .periods import Period, last_complete_day

# Reusable SQL pieces ------------------------------------------------------
VALID = "order_status NOT IN ('Cancelled', 'Returned')"
REVENUE = f"SUM(CASE WHEN {VALID} THEN revenue ELSE 0 END)"
ORDERS = f"SUM(CASE WHEN {VALID} THEN 1 ELSE 0 END)"
CLOSED_IN = "closed_date BETWEEN {start} AND {end}"
DAYS = "(date_diff('day', {start}, {end}) + 1)"


def employed_on(day):
    return f"hire_date <= {day} AND (exit_date IS NULL OR exit_date > {day})"


def subscribed_on(day):
    return f"start_date <= {day} AND (cancel_date IS NULL OR cancel_date > {day})"


def unpaid_on(day):
    return f"invoice_date <= {day} AND (payment_date IS NULL OR payment_date > {day})"


DAY_BEFORE_START = "({start} - INTERVAL 1 DAY)"


def kpi(label, team, table, kind, sql, fmt, desc, words, better="up"):
    return {"label": label, "team": team, "table": table, "kind": kind, "sql": " ".join(sql.split()),
            "fmt": fmt, "desc": desc, "words": words, "better": better}


KPIS = {
    # ---------------- Sales: orders
    "revenue": kpi("Revenue", "Sales", "sales", "flow", REVENUE, "money", "Order value, excluding cancelled and returned orders.",
                   ["revenue", "sales", "sold", "turnover", "topline", "income", "business"]),
    "orders": kpi("Orders", "Sales", "sales", "flow", ORDERS, "int", "Orders, excluding cancelled and returned.",
                  ["orders", "order count", "number of orders", "how many orders"]),
    "avg_order_value": kpi("Avg order value", "Sales", "sales", "flow", f"{REVENUE} / NULLIF({ORDERS}, 0)", "money",
                           "Revenue per order.", ["aov", "average order value", "avg order value", "order size", "ticket size"]),
    "gross_profit": kpi("Gross profit", "Sales", "sales", "flow", f"SUM(CASE WHEN {VALID} THEN gross_profit ELSE 0 END)", "money",
                        "Revenue minus cost of goods.", ["gross profit", "profit"]),
    "gross_margin_pct": kpi("Gross margin", "Sales", "sales", "flow",
                            f"100.0 * SUM(CASE WHEN {VALID} THEN gross_profit ELSE 0 END) / NULLIF({REVENUE}, 0)", "pct",
                            "Gross profit as a % of revenue.", ["gross margin", "margin", "profit margin"]),
    "units_sold": kpi("Units sold", "Sales", "sales", "flow", f"SUM(CASE WHEN {VALID} THEN quantity ELSE 0 END)", "int",
                      "Units on valid orders.", ["units", "units sold", "quantity", "volume"]),
    "avg_discount_pct": kpi("Avg discount", "Sales", "sales", "flow", f"AVG(CASE WHEN {VALID} THEN discount_pct END)", "pct",
                            "Average discount given.", ["discount", "average discount"], "down"),
    "cancellation_rate_pct": kpi("Cancellation rate", "Sales", "sales", "flow",
                                 "100.0 * SUM(CASE WHEN order_status = 'Cancelled' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)", "pct",
                                 "Share of orders cancelled.", ["cancellation rate", "cancellations", "cancelled orders"], "down"),
    "buying_customers": kpi("Buying customers", "Sales", "sales", "flow", f"COUNT(DISTINCT CASE WHEN {VALID} THEN customer END)", "int",
                            "Customers with at least one order.", ["buying customers", "active customers", "unique customers"]),
    "new_customers": kpi("New customers", "Sales", "customers", "balance",
                         "SUM(CASE WHEN first_order_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int",
                         "Customers whose first ever order is in the period.", ["new customers", "new logos", "customers acquired"]),

    # ---------------- Sales: CRM
    "opps_created": kpi("Opportunities created", "Sales", "opportunities", "flow", "COUNT(*)", "int",
                        "New deals opened in the CRM.", ["opportunities", "deals created", "new deals", "opps"]),
    "pipeline_value": kpi("Open pipeline", "Sales", "opportunities", "snapshot", "SUM(CASE WHEN is_open = 1 THEN amount ELSE 0 END)",
                          "money", "Amount on all deals still open today.", ["pipeline", "open pipeline", "pipeline value"]),
    "weighted_pipeline": kpi("Weighted pipeline", "Sales", "opportunities", "snapshot",
                             "SUM(CASE WHEN is_open = 1 THEN amount * COALESCE(probability, 0) / 100.0 ELSE 0 END)", "money",
                             "Open amount x probability of winning.", ["weighted pipeline", "forecast"]),
    "deals_won": kpi("Deals won", "Sales", "opportunities", "balance", f"SUM(CASE WHEN is_won = 1 AND {CLOSED_IN} THEN 1 ELSE 0 END)",
                     "int", "Deals closed-won in the period.", ["deals won", "wins", "won deals", "closed won"]),
    "won_value": kpi("Closed-won value", "Sales", "opportunities", "balance",
                     f"SUM(CASE WHEN is_won = 1 AND {CLOSED_IN} THEN amount ELSE 0 END)", "money",
                     "Amount on deals won in the period.", ["won value", "bookings", "value won"]),
    "win_rate_pct": kpi("Win rate", "Sales", "opportunities", "balance",
                        f"100.0 * SUM(CASE WHEN is_won = 1 AND {CLOSED_IN} THEN 1 ELSE 0 END) / "
                        f"NULLIF(SUM(CASE WHEN is_open = 0 AND {CLOSED_IN} THEN 1 ELSE 0 END), 0)", "pct",
                        "Won / all deals closed in the period.", ["win rate", "close rate", "conversion rate", "conversion"]),
    "avg_deal_size": kpi("Avg deal size", "Sales", "opportunities", "balance",
                         f"AVG(CASE WHEN is_won = 1 AND {CLOSED_IN} THEN amount END)", "money",
                         "Average amount of deals won.", ["deal size", "average deal size"]),
    "sales_cycle_days": kpi("Sales cycle (days)", "Sales", "opportunities", "balance",
                            f"AVG(CASE WHEN is_won = 1 AND {CLOSED_IN} THEN cycle_days END)", "num",
                            "Average days from opening to winning a deal.", ["sales cycle", "days to close"], "down"),

    # ---------------- Customer success: subscriptions
    "mrr": kpi("MRR", "Customer Success", "subscriptions", "balance", f"SUM(CASE WHEN {subscribed_on('{end}')} THEN mrr ELSE 0 END)",
               "money", "Monthly recurring revenue at the period end.", ["mrr", "monthly recurring revenue", "recurring revenue"]),
    "arr": kpi("ARR", "Customer Success", "subscriptions", "balance", f"12 * SUM(CASE WHEN {subscribed_on('{end}')} THEN mrr ELSE 0 END)",
               "money", "MRR x 12.", ["arr", "annual recurring revenue", "run rate"]),
    "active_subscriptions": kpi("Active subscriptions", "Customer Success", "subscriptions", "balance",
                                f"SUM(CASE WHEN {subscribed_on('{end}')} THEN 1 ELSE 0 END)", "int",
                                "Subscriptions live at the period end.", ["active subscriptions", "subscribers", "subscriptions"]),
    "new_mrr": kpi("New MRR", "Customer Success", "subscriptions", "balance",
                   "SUM(CASE WHEN start_date BETWEEN {start} AND {end} THEN mrr ELSE 0 END)", "money",
                   "MRR from subscriptions started in the period.", ["new mrr", "mrr added"]),
    "churned_subscriptions": kpi("Churned subscriptions", "Customer Success", "subscriptions", "balance",
                                 "SUM(CASE WHEN cancel_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int",
                                 "Subscriptions cancelled in the period.", ["churned", "churned subscriptions", "cancelled subscriptions"], "down"),
    "logo_churn_pct": kpi("Churn rate", "Customer Success", "subscriptions", "balance",
                          f"100.0 * SUM(CASE WHEN cancel_date BETWEEN {{start}} AND {{end}} THEN 1 ELSE 0 END) / "
                          f"NULLIF(SUM(CASE WHEN {subscribed_on(DAY_BEFORE_START)} THEN 1 ELSE 0 END), 0)", "pct",
                          "Cancelled in the period / active at its start.", ["churn", "churn rate", "customer churn"], "down"),
    "arpa": kpi("ARPA", "Customer Success", "subscriptions", "balance",
                f"AVG(CASE WHEN {subscribed_on('{end}')} THEN mrr END)", "money",
                "Average MRR per active subscription.", ["arpa", "arpu", "revenue per customer"]),

    # ---------------- Finance: invoices
    "invoiced": kpi("Invoiced", "Finance", "invoices", "flow", "SUM(amount)", "money", "Invoices raised (credit notes net off).",
                    ["invoiced", "billed", "invoice value"]),
    "collected": kpi("Collected", "Finance", "invoices", "balance",
                     "SUM(CASE WHEN payment_date BETWEEN {start} AND {end} THEN amount ELSE 0 END)", "money",
                     "Cash received in the period.", ["collected", "collections", "cash collected", "payments received"]),
    "ar_outstanding": kpi("Money owed to us", "Finance", "invoices", "balance",
                          f"SUM(CASE WHEN {unpaid_on('{end}')} THEN amount ELSE 0 END)", "money",
                          "Unpaid invoices at the period end (accounts receivable).",
                          ["ar", "accounts receivable", "receivables", "outstanding", "money owed", "unpaid"], "down"),
    "ar_overdue": kpi("Overdue", "Finance", "invoices", "balance",
                      f"SUM(CASE WHEN {unpaid_on('{end}')} AND due_date < {{end}} THEN amount ELSE 0 END)", "money",
                      "Unpaid invoices past their due date.", ["overdue", "overdue invoices", "past due"], "down"),
    "dso": kpi("DSO (days)", "Finance", "invoices", "balance",
               f"SUM(CASE WHEN {unpaid_on('{end}')} THEN amount ELSE 0 END) * {DAYS} / "
               "NULLIF(SUM(CASE WHEN invoice_date BETWEEN {start} AND {end} THEN amount ELSE 0 END), 0)", "num",
               "Days sales outstanding: money owed / invoicing per day.", ["dso", "days sales outstanding", "debtor days"], "down"),
    "avg_days_to_pay": kpi("Avg days to pay", "Finance", "invoices", "balance",
                           "AVG(CASE WHEN payment_date BETWEEN {start} AND {end} THEN days_to_pay END)", "num",
                           "Days from invoice to payment.", ["days to pay", "payment days"], "down"),

    # ---------------- Finance: opex
    "opex_actual": kpi("Opex", "Finance", "opex", "flow", "SUM(actual)", "money", "Operating expenses booked.",
                       ["opex", "operating expenses", "expenses", "costs", "spend"], "down"),
    "opex_budget": kpi("Opex budget", "Finance", "opex", "flow", "SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END)", "money",
                       "Budget for months that have closed.", ["budget", "opex budget"]),
    "opex_variance_pct": kpi("Opex vs budget", "Finance", "opex", "flow",
                             "100.0 * (SUM(actual) - SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END)) / "
                             "NULLIF(SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END), 0)", "pct",
                             "Over (+) or under (-) budget.", ["budget variance", "variance", "over budget", "vs budget"], "down"),
    "payroll_cost": kpi("Payroll cost", "Finance", "opex", "flow", "SUM(CASE WHEN cost_category = 'Salaries' THEN actual ELSE 0 END)",
                        "money", "Salary expense.", ["payroll", "salary cost", "salaries"], "down"),

    # ---------------- People: HR roster
    "headcount": kpi("Headcount", "People", "employees", "balance", f"SUM(CASE WHEN {employed_on('{end}')} THEN 1 ELSE 0 END)", "int",
                     "People on the roster at the period end.", ["headcount", "employees", "staff", "how many employees", "team size"]),
    "hires": kpi("Hires", "People", "employees", "balance", "SUM(CASE WHEN hire_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)",
                 "int", "People who joined.", ["hires", "new hires", "joiners", "hiring"]),
    "exits": kpi("Exits", "People", "employees", "balance", "SUM(CASE WHEN exit_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)",
                 "int", "People who left.", ["exits", "leavers", "resignations"], "down"),
    "attrition_pct": kpi("Attrition (yearly)", "People", "employees", "balance",
                         f"100.0 * SUM(CASE WHEN exit_date BETWEEN {{start}} AND {{end}} THEN 1 ELSE 0 END) / "
                         f"NULLIF((SUM(CASE WHEN {employed_on(DAY_BEFORE_START)} THEN 1 ELSE 0 END) + "
                         f"SUM(CASE WHEN {employed_on('{end}')} THEN 1 ELSE 0 END)) / 2.0, 0) * 365.0 / {DAYS}", "pct",
                         "Exits / average headcount, scaled to a full year.", ["attrition", "attrition rate", "employee turnover", "turnover"], "down"),
    "avg_tenure_years": kpi("Avg tenure (years)", "People", "employees", "balance",
                            f"AVG(CASE WHEN {employed_on('{end}')} THEN date_diff('day', hire_date, {{end}}) / 365.25 END)", "num",
                            "Average years of service.", ["tenure", "average tenure"]),
    "avg_ctc": kpi("Avg CTC", "People", "employees", "balance", f"AVG(CASE WHEN {employed_on('{end}')} THEN annual_ctc END)", "money",
                   "Average yearly cost-to-company.", ["average salary", "ctc", "average ctc", "avg salary"]),
    "women_pct": kpi("Women in workforce", "People", "employees", "balance",
                     f"100.0 * SUM(CASE WHEN {employed_on('{end}')} AND gender = 'Female' THEN 1 ELSE 0 END) / "
                     f"NULLIF(SUM(CASE WHEN {employed_on('{end}')} THEN 1 ELSE 0 END), 0)", "pct",
                     "Share of women on the roster.", ["women", "gender ratio", "diversity"]),

    # ---------------- Marketing: campaigns
    "marketing_spend": kpi("Marketing spend", "Marketing", "campaigns", "flow", "SUM(spend)", "money", "Paid campaign spend.",
                           ["marketing spend", "ad spend", "campaign spend", "spend on"], "down"),
    "clicks": kpi("Clicks", "Marketing", "campaigns", "flow", "SUM(clicks)", "int", "Ad clicks.", ["clicks", "traffic"]),
    "ctr_pct": kpi("Click-through rate", "Marketing", "campaigns", "flow", "100.0 * SUM(clicks) / NULLIF(SUM(impressions), 0)", "pct",
                   "Clicks / impressions.", ["ctr", "click through rate"]),
    "leads": kpi("Marketing leads", "Marketing", "campaigns", "flow", "SUM(leads)", "int", "Marketing-qualified leads.",
                 ["leads", "mql", "mqls", "marketing leads"]),
    "cost_per_lead": kpi("Cost per lead", "Marketing", "campaigns", "flow", "SUM(spend) / NULLIF(SUM(leads), 0)", "money",
                         "Spend / leads.", ["cpl", "cost per lead"], "down"),
    "lead_to_sql_pct": kpi("Lead quality (to SQL)", "Marketing", "campaigns", "flow", "100.0 * SUM(sqls) / NULLIF(SUM(leads), 0)", "pct",
                           "Share of leads accepted by sales.", ["mql to sql", "lead quality", "lead conversion"]),
    "cac": kpi("Customer acquisition cost", "Marketing", "campaigns", "flow",
               "SUM(spend) / NULLIF((SELECT COUNT(*) FROM customers WHERE first_order_date BETWEEN {start} AND {end}), 0)", "money",
               "Marketing spend / new customers.", ["cac", "customer acquisition cost", "acquisition cost"], "down"),

    # ---------------- Support: tickets
    "tickets_created": kpi("Tickets", "Support", "tickets", "flow", "COUNT(*)", "int", "Support tickets raised.",
                           ["tickets", "support tickets", "complaints", "how many tickets"], "down"),
    "open_tickets": kpi("Open tickets", "Support", "tickets", "snapshot", "SUM(is_open)", "int", "Tickets still open today.",
                        ["open tickets", "backlog", "unresolved tickets"], "down"),
    "avg_resolution_hours": kpi("Avg resolution (hours)", "Support", "tickets", "flow", "AVG(resolution_hours)", "num",
                                "Hours to resolve a ticket.", ["resolution time", "time to resolve", "resolution"], "down"),
    "first_response_mins": kpi("First response (mins)", "Support", "tickets", "flow", "AVG(first_response_mins)", "num",
                               "Minutes to first reply.", ["first response", "response time"], "down"),
    "sla_pct": kpi("SLA met", "Support", "tickets", "flow", "100.0 * (1 - AVG(sla_breached))", "pct",
                   "Share of tickets handled within SLA.", ["sla", "sla compliance", "within sla"]),
    "csat": kpi("CSAT (1-5)", "Support", "tickets", "flow", "AVG(csat)", "num", "Average customer rating.",
                ["csat", "customer satisfaction", "satisfaction", "rating"]),
}

TEAMS = ["Sales", "Finance", "Customer Success", "People", "Marketing", "Support"]

# Columns you can break each table down by (used by both Ask engines).
BREAKDOWNS = {
    "sales": ["sales_rep", "region", "product", "category", "segment", "channel", "city", "customer"],
    "opportunities": ["owner", "region", "stage", "lead_source", "product", "segment", "loss_reason", "account"],
    "subscriptions": ["plan", "billing_cycle", "customer"],
    "invoices": ["customer", "business_unit", "status"],
    "opex": ["department", "cost_category"],
    "employees": ["department", "location", "designation", "gender", "employment_type"],
    "campaigns": ["channel", "campaign"],
    "tickets": ["priority", "category", "channel", "assignee", "customer"],
    "customers": ["segment", "region", "city"],
}


# ---------------------------------------------------------------- SQL builders
def sql_literal(value) -> str:
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def date_sql(d: date) -> str:
    return f"DATE '{d.isoformat()}'"


def _bind(expr: str, start: date, end: date) -> str:
    return expr.replace("{start}", date_sql(start)).replace("{end}", date_sql(end))


def _period_dates(period: Period, as_of: date) -> tuple[date, date]:
    if period.key == "all":
        return date(2000, 1, 1), last_complete_day(as_of)
    return period.start, period.end


def kpi_sql(key: str, period: Period, as_of: date, filters: dict | None = None,
            group_by: str | None = None, limit: int | None = None, ascending: bool = False) -> str:
    """The SQL for one KPI - what the Ask page shows the user."""
    k = KPIS[key]
    start, end = _period_dates(period, as_of)
    where = [f'"{col}" = {sql_literal(val)}' for col, val in (filters or {}).items()]
    if k["kind"] == "flow" and period.key != "all":
        where.insert(0, f"event_date BETWEEN {date_sql(start)} AND {date_sql(end)}")
    where_sql = ("\nWHERE " + "\n  AND ".join(where)) if where else ""
    expr = _bind(k["sql"], start, end)
    if not group_by:
        return f"SELECT {expr} AS {key}\nFROM {k['table']}{where_sql}"
    time_col = group_by in ("event_month", "fy", "fy_quarter", "month")
    order = group_by if time_col else f"{key} {'ASC' if ascending else 'DESC'}"
    sql = (f"SELECT COALESCE(CAST({group_by} AS VARCHAR), '(blank)') AS {group_by}, {expr} AS {key}\n"
           f"FROM {k['table']}{where_sql}\nGROUP BY 1\nORDER BY {order}")
    return sql + (f"\nLIMIT {int(limit)}" if limit else "")


def trend_sql(key: str, period: Period, as_of: date, filters: dict | None = None) -> str:
    """A balance KPI (headcount, MRR...) measured at every month end in the period."""
    k = KPIS[key]
    start, end = _period_dates(period, as_of)
    if period.key == "all":
        start = date(2024, 4, 1)
    last = min(end, last_complete_day(as_of))
    expr = k["sql"].replace("{start}", "date_trunc('month', m.month_end)").replace("{end}", "m.month_end")
    where = " AND ".join(f'"{c}" = {sql_literal(v)}' for c, v in (filters or {}).items())
    return (
        "WITH m AS (\n"
        f"  SELECT LEAST(CAST(last_day(CAST(d AS DATE)) AS DATE), {date_sql(last)}) AS month_end\n"
        f"  FROM generate_series({date_sql(start.replace(day=1))}, {date_sql(last)}, INTERVAL 1 MONTH) AS t(d)\n"
        ")\n"
        f"SELECT strftime(m.month_end, '%Y-%m') AS month,\n"
        f"  (SELECT {expr} FROM {k['table']}{' WHERE ' + where if where else ''}) AS {key}\n"
        "FROM m\nORDER BY 1"
    )
