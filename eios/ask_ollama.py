"""
The Ollama (local LLM) Ask engine.

How a question is answered:
  1. The model reads the question and returns a query plan (JSON). Ollama's
     `format` option forces the reply to match plan.plan_schema(), so the
     model can only name KPIs and dimensions that exist.
  2. plan.compile_plan() turns the plan into SQL from the KPI definitions.
  3. If the plan can't express the question, the model writes SQL itself
     from sql_prompt() below. That SQL is checked by sqlguard and runs on the
     read-only warehouse.

Normally the BROWSER talks to Ollama on the viewer's own computer
(static/ollama.js), because a website on Vercel can't reach your laptop.
This file builds the prompts for that, and also supports an Ollama you host
yourself: set OLLAMA_URL (and optionally OLLAMA_MODEL) on the server.
"""

import json
import os
import urllib.request
from datetime import date

from . import periods as P
from .config import AS_OF, COMPANY
from .kpis import KPIS
from .plan import NeedsCustomSQL, compile_plan, plan_prompt, plan_schema
from .sqlguard import capped, check, extract_sql
from .warehouse import get, query

TABLE_NOTES = {
    "sales": "sales orders. Valid orders: order_status NOT IN ('Cancelled','Returned'). revenue = order value.",
    "opportunities": "CRM deals. account = customer. is_open = 1 while open, is_won = 1 if won (on closed_date).",
    "subscriptions": "SaaS subscriptions. Active on day D: start_date <= D AND (cancel_date IS NULL OR cancel_date > D).",
    "invoices": "invoices. status today: Paid / Overdue / Open. sales_order_id = sales.order_id.",
    "opex": "monthly expenses per department and cost_category. actual is NULL for months not closed yet.",
    "employees": "HR roster. Employed on day D: hire_date <= D AND (exit_date IS NULL OR exit_date > D).",
    "campaigns": "weekly marketing campaigns. leads = marketing leads, sqls = leads accepted by sales.",
    "tickets": "support tickets. sla_breached 1/0, csat 1-5, is_open 1 if unresolved.",
    "customers": "one row per customer from all systems. first_order_date = first order.",
}


def sql_prompt(as_of: date = AS_OF) -> str:
    """Prompt for writing free-form SQL (step 3)."""
    ytd, last = P.fy_to_date(as_of), P.last_fy(as_of)
    lines = [
        f"You write ONE DuckDB SQL SELECT query that answers a question about {COMPANY}. Reply with only the SQL.",
        "",
        "DATES are DATE columns. Compare with DATE 'YYYY-MM-DD'.",
        f"- this fiscal year so far: {ytd.start} to {ytd.end}; last fiscal year: {last.start} to {last.end}",
        "- every table has event_date (its main date) and event_month ('YYYY-MM')",
        "",
        "TABLES",
    ]
    for t in get()["tables"]:
        cols = ", ".join(c for c, _ in t["columns"] if c not in ("fy", "fy_quarter"))
        lines.append(f"- {t['name']}: {TABLE_NOTES.get(t['name'], '')}\n    columns: {cols}")
    lines += [
        "",
        "JOINS: sales.customer = invoices.customer = tickets.customer = subscriptions.customer = opportunities.account = customers.customer",
        "When combining two tables, aggregate each one first (in a CTE) and then join - never join raw tables (it double counts).",
        "",
        "OFFICIAL KPI FORMULAS (replace {start}/{end} with DATE literals)",
    ]
    for key, k in KPIS.items():
        lines.append(f"- {key} on {k['table']}: {k['sql']}")
    lines.append("Return at most 50 rows and give every computed column a readable name.")
    return "\n".join(lines)


def run_plan(plan: dict) -> dict:
    """Compile a plan and run it. Raises NeedsCustomSQL if the plan can't express the question."""
    sql, notes, period = compile_plan(plan, AS_OF)
    columns, rows = query(sql)
    return {"sql": sql, "notes": notes, "period": period, "columns": columns, "rows": rows}


def run_sql(sql_text: str) -> dict:
    """Check and run SQL from outside our code. Returns columns/rows or an error."""
    ok, sql = check(sql_text)
    if not ok:
        return {"error": sql, "sql": extract_sql(sql_text)}
    try:
        columns, rows = query(capped(sql))
        return {"sql": sql, "columns": columns, "rows": rows}
    except Exception as e:
        return {"error": f"SQL error: {e}", "sql": sql}


# ---------------------------------------------------------------- optional: an Ollama on the server
def server_ollama() -> dict | None:
    url = os.environ.get("OLLAMA_URL")
    return {"url": url.rstrip("/"), "model": os.environ.get("OLLAMA_MODEL", "qwen2.5-coder:3b")} if url else None


def chat(url: str, model: str, messages: list, schema: dict | None = None) -> str:
    body = {"model": model, "messages": messages, "stream": False, "keep_alive": "30m",
            "options": {"temperature": 0, "num_ctx": 8192}}
    if schema:
        body["format"] = schema
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())["message"]["content"].strip()


def ask_on_server(question: str) -> dict:
    """The full pipeline against a server-side Ollama."""
    cfg = server_ollama()
    if not cfg:
        raise RuntimeError("OLLAMA_URL is not set on this server.")
    plan = json.loads(chat(cfg["url"], cfg["model"], [{"role": "system", "content": plan_prompt(COMPANY, AS_OF)},
                                                     {"role": "user", "content": question}], plan_schema()))
    try:
        return {"plan": plan, "model": cfg["model"], **run_plan(plan)}
    except NeedsCustomSQL:
        messages = [{"role": "system", "content": sql_prompt()}, {"role": "user", "content": question}]
        sql = chat(cfg["url"], cfg["model"], messages)
        result = run_sql(sql)
        for _ in range(2):                                  # let the model fix its own mistakes twice
            if "error" not in result:
                break
            messages += [{"role": "assistant", "content": sql},
                         {"role": "user", "content": f"That failed: {result['error']}. Reply with a corrected query only."}]
            sql = chat(cfg["url"], cfg["model"], messages)
            result = run_sql(sql)
        return {"plan": plan, "model": cfg["model"], "notes": ["The model wrote this SQL itself; it ran read-only."], **result}
