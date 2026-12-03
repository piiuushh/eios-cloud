"""
Offline checks for EIOS Cloud. Run:  pytest -v

Each test compares real numbers (e.g. revenue == the sum of revenue by
region), so a failure shows what was off, not just that something broke.
"""

import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from eios import periods as P, warehouse                                  # noqa: E402
from eios.ask_builtin import EXAMPLES, to_plan                             # noqa: E402
from eios.config import AS_OF                                              # noqa: E402
from eios.kpis import KPIS, kpi_sql, trend_sql                             # noqa: E402
from eios.plan import NeedsCustomSQL, compile_plan                         # noqa: E402
from eios.sqlguard import check                                            # noqa: E402

YTD = P.fy_to_date(AS_OF)
LY = P.same_days_last_year(YTD)


def value(key, period=YTD, filters=None):
    return warehouse.scalar(kpi_sql(key, period, AS_OF, filters))


@pytest.fixture(scope="session", autouse=True)
def built():
    return warehouse.get()


# ---------------------------------------------------------------- loading and cleaning
def test_every_source_loads(built):
    for s in built["sources"]:
        assert s["error"] is None, s
        assert s["rows_loaded"] > 0, s["id"]


def test_cleaning_fixed_the_known_mess(built):
    fixes = {s["id"]: s["fixes"] for s in built["sources"]}
    assert fixes["excel-sales"]["blank rows dropped"] == 2
    assert fixes["excel-sales"]["text amounts parsed"] > 50
    assert fixes["excel-sales"]["text dates parsed"] > 50
    assert fixes["excel-opex"]["month cells unpivoted"] == 3528


def test_no_order_lost_its_date():
    assert warehouse.scalar("SELECT COUNT(*) FROM sales WHERE order_date IS NULL") == 0


def test_every_rep_and_agent_matched_to_one_name():
    names = {p["name"] for p in __import__("eios.config", fromlist=["MANIFEST"]).MANIFEST["people"]}
    reps = {r[0] for r in warehouse.query("SELECT DISTINCT sales_rep FROM sales")[1]}
    agents = {r[0] for r in warehouse.query("SELECT DISTINCT assignee FROM tickets")[1]}
    assert reps <= names, reps - names
    assert agents <= names, agents - names


def test_erp_upper_case_customers_fixed():
    assert warehouse.scalar("SELECT COUNT(*) FROM invoices WHERE customer = UPPER(customer)") == 0
    orphans = warehouse.scalar("SELECT COUNT(*) FROM invoices i LEFT JOIN customers c USING (customer) WHERE c.customer IS NULL")
    assert orphans == 0


def test_warehouse_is_read_only():
    with pytest.raises(Exception):
        warehouse.query("DELETE FROM sales")


# ---------------------------------------------------------------- periods
def test_fiscal_year_labels():
    assert P.fy_label(date(2026, 4, 1)) == "FY27"
    assert P.fy_label(date(2026, 3, 31)) == "FY26"
    assert P.fy_quarter(date(2026, 12, 2)) == "FY27 Q3"


def test_comparison_covers_the_same_days():
    assert (YTD.start, YTD.end) == (date(2026, 4, 1), date(2026, 12, 2))
    assert (LY.start, LY.end) == (date(2025, 4, 1), date(2025, 12, 2))


def test_last_months_leave_out_the_current_month():
    p = P.last_n_months(AS_OF, 3)
    assert (p.start, p.end) == (date(2026, 9, 1), date(2026, 11, 30))


# ---------------------------------------------------------------- KPIs
@pytest.mark.parametrize("key", list(KPIS))
def test_every_kpi_runs(key):
    value(key)


def test_revenue_adds_up_by_region():
    total = value("revenue")
    by_region = sum(r[1] for r in warehouse.query(kpi_sql("revenue", YTD, AS_OF, group_by="region"))[1])
    assert total == pytest.approx(by_region)


def test_margin_is_profit_over_revenue():
    assert value("gross_margin_pct") == pytest.approx(100 * value("gross_profit") / value("revenue"))


def test_arr_is_twelve_times_mrr():
    assert value("arr") == pytest.approx(12 * value("mrr"))


def test_headcount_matches_the_roster():
    assert value("headcount") == warehouse.scalar("SELECT SUM(is_active) FROM employees")
    trend = warehouse.query(trend_sql("headcount", YTD, AS_OF))[1]
    assert trend[-1][1] == value("headcount")


def test_money_owed_equals_unpaid_invoices():
    unpaid = warehouse.scalar(f"SELECT SUM(amount) FROM invoices WHERE status IN ('Open', 'Overdue') AND invoice_date <= DATE '{YTD.end}'")
    assert value("ar_outstanding") == pytest.approx(unpaid)


def test_opex_compares_the_same_closed_months():
    def months(p):
        return warehouse.scalar(f"SELECT COUNT(DISTINCT month) FROM opex WHERE actual IS NOT NULL AND event_date BETWEEN DATE '{p.start}' AND DATE '{p.end}'")
    assert months(YTD) == months(LY) == 8


# ---------------------------------------------------------------- SQL guard
@pytest.mark.parametrize("sql,allowed", [
    ("SELECT 1", True),
    ("```sql\nSELECT * FROM sales\n```", True),
    ("SELECT * FROM sales WHERE customer = 'DROP TABLE'", True),
    ("DELETE FROM sales", False),
    ("DROP TABLE sales", False),
    ("SELECT 1; DROP TABLE sales", False),
    ("COPY sales TO 'x.csv'", False),
    ("SELECT * FROM read_csv('secret.csv')", False),
    ("ATTACH 'x.db'", False),
])
def test_sql_guard(sql, allowed):
    assert check(sql)[0] is allowed


# ---------------------------------------------------------------- the Ask engines
@pytest.mark.parametrize("question", EXAMPLES)
def test_built_in_examples_answer(question):
    plan = to_plan(question, AS_OF)
    assert plan is not None
    sql, _, _ = compile_plan(plan, AS_OF)
    assert warehouse.query(sql)[1], question


def test_ask_matches_the_dashboard():
    plan = to_plan("revenue this year", AS_OF)
    sql, _, _ = compile_plan(plan, AS_OF)
    assert warehouse.scalar(sql) == pytest.approx(value("revenue"))


def test_vs_last_year_keeps_this_year():
    plan = to_plan("revenue this year vs last year", AS_OF)
    assert plan["period"] == "this_fiscal_year" and plan["compare_last_year"]


def test_spend_on_linkedin_is_marketing_spend():
    plan = to_plan("how much did we spend on linkedin", AS_OF)
    assert plan["kpis"] == ["marketing_spend"]
    assert {"dimension": "marketing_channel", "value": "LinkedIn"} in plan["filters"]


def test_unknown_question_is_refused():
    assert to_plan("what's the weather", AS_OF) is None


def test_cross_table_answer_does_not_double_count():
    plan = {"kind": "kpi", "kpis": ["tickets_created", "revenue"], "group_by": "customer", "period": "this_fiscal_year",
            "filters": [], "limit": 5}
    sql, _, _ = compile_plan(plan, AS_OF)
    customer, tickets, revenue = warehouse.query(sql)[1][0]
    assert tickets == warehouse.scalar(f"SELECT COUNT(*) FROM tickets WHERE customer = ? AND event_date BETWEEN DATE '{YTD.start}' AND DATE '{YTD.end}'", [customer])
    assert (revenue or 0) == pytest.approx(value("revenue", filters={"customer": customer}) or 0)


def test_require_all_keeps_only_rows_with_both():
    plan = {"kind": "kpi", "kpis": ["ar_overdue", "open_tickets"], "group_by": "customer", "require_all": True}
    sql, _, _ = compile_plan(plan, AS_OF)
    rows = warehouse.query(sql)[1]
    assert rows and all(r[1] and r[2] for r in rows)


def test_filter_values_match_any_case():
    plan = {"kind": "kpi", "kpis": ["deals_won"], "group_by": "none", "filters": [{"dimension": "lead_source", "value": "linkedin"}]}
    sql, _, _ = compile_plan(plan, AS_OF)
    direct = warehouse.scalar(f"SELECT COUNT(*) FROM opportunities WHERE is_won = 1 AND lead_source = 'LinkedIn' "
                              f"AND closed_date BETWEEN DATE '{YTD.start}' AND DATE '{YTD.end}'")
    assert warehouse.scalar(sql) == direct


def test_custom_questions_go_to_free_sql():
    with pytest.raises(NeedsCustomSQL):
        compile_plan({"kind": "custom", "kpis": []}, AS_OF)
