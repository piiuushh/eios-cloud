"""
EIOS Cloud web app (FastAPI). Vercel runs this file; locally run:

    uvicorn api.index:app --reload

Every page is a normal Python function: query DuckDB, build a dict, render
an HTML template from templates/. The only JavaScript is static/ollama.js,
which lets your browser talk to the Ollama running on your own computer.
"""

import sys
import time
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, Form, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))           # so "import eios" works on Vercel too

from eios import charts, periods as P, warehouse                                       # noqa: E402
from eios.ask_builtin import EXAMPLES, to_plan                                          # noqa: E402
from eios.ask_ollama import ask_on_server, run_plan, run_sql, server_ollama, sql_prompt  # noqa: E402
from eios.config import AS_OF, COMPANY                                                   # noqa: E402
from eios.formatting import column_kind, describe, label, number                        # noqa: E402
from eios.kpis import KPIS, TEAMS, kpi_sql, trend_sql                                    # noqa: E402
from eios.plan import NeedsCustomSQL, plan_prompt, plan_schema                          # noqa: E402

app = FastAPI(title="EIOS Cloud", docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")
templates = Jinja2Templates(directory=ROOT / "templates")
templates.env.globals.update(company=COMPANY.replace(" (fictional)", ""), as_of=AS_OF, number=number)


def page(request: Request, name: str, **context):
    w = warehouse.get()
    context.update(request=request, nav=name, total_rows=sum(t["rows"] for t in w["tables"]), n_sources=len(w["sources"]))
    return templates.TemplateResponse(request, f"{name}.html", context)


# ---------------------------------------------------------------- Dashboard
HEADLINES = {
    "Sales": ["revenue", "gross_margin_pct", "orders", "new_customers", "won_value", "win_rate_pct", "pipeline_value"],
    "Customer Success": ["mrr", "active_subscriptions", "new_mrr", "logo_churn_pct"],
    "Finance": ["invoiced", "collected", "ar_overdue", "dso", "opex_actual", "opex_variance_pct"],
    "People": ["headcount", "hires", "attrition_pct", "avg_tenure_years"],
    "Marketing": ["marketing_spend", "leads", "cost_per_lead", "cac"],
    "Support": ["tickets_created", "sla_pct", "csat", "avg_resolution_hours", "open_tickets"],
}


def tile(key: str, period: P.Period, prior: P.Period) -> dict:
    k = KPIS[key]
    value = warehouse.scalar(kpi_sql(key, period, AS_OF))
    before = None if k["kind"] == "snapshot" else warehouse.scalar(kpi_sql(key, prior, AS_OF))
    change, good = None, None
    if value is not None and before:
        if k["fmt"] == "pct":
            diff = value - before
            change = f"{diff:+.1f} pts"
        else:
            diff = (value - before) / abs(before) * 100
            change = f"{diff:+.1f}%"
        good = None if abs(diff) < 0.05 else (diff > 0) == (k["better"] == "up")
    return {"label": k["label"], "value": number(value, k["fmt"]), "before": number(before, k["fmt"]),
            "change": change, "good": good, "snapshot": k["kind"] == "snapshot", "desc": k["desc"]}


@app.get("/", response_class=HTMLResponse)
def dashboard(request: Request, period: str = "fy_ytd"):
    p = P.resolve(period, AS_OF)
    prior = P.same_days_last_year(p)
    teams = [{"team": t, "tiles": [tile(k, p, prior) for k in HEADLINES[t]]} for t in TEAMS]

    # charts (fixed windows)
    ytd, last = P.fy_to_date(AS_OF), P.last_fy(AS_OF)
    this_month = AS_OF.strftime("%Y-%m")
    rev_now = dict(warehouse.query(kpi_sql("revenue", ytd, AS_OF, group_by="event_month"))[1])
    rev_last = dict(warehouse.query(kpi_sql("revenue", last, AS_OF, group_by="event_month"))[1])
    months = [P.add_months(ytd.start, i) for i in range(12)]
    revenue_chart = charts.line_chart(
        [m.strftime("%b") for m in months],
        {ytd.label.replace(" to date", ""): [rev_now.get(m.strftime("%Y-%m")) if m.strftime("%Y-%m") < this_month else None for m in months],
         last.label: [rev_last.get(P.add_months(m, -12).strftime("%Y-%m")) for m in months]},
        "money", dashed=(last.label,))

    twelve = P.Period("t", "Last 12 months", P.last_n_months(AS_OF, 12).start, P.last_complete_day(AS_OF))
    mrr = warehouse.query(trend_sql("mrr", twelve, AS_OF))[1]
    heads = warehouse.query(trend_sql("headcount", twelve, AS_OF))[1]
    opex = warehouse.query(f"""
        SELECT month, SUM(budget), SUM(actual) FROM opex
        WHERE actual IS NOT NULL AND event_date BETWEEN DATE '{ytd.start}' AND DATE '{ytd.end}'
        GROUP BY month ORDER BY month""")[1]
    stages = ["Prospecting", "Qualification", "Proposal", "Negotiation"]
    pipe = {r[0]: r[1:] for r in warehouse.query("""
        SELECT stage, SUM(amount), SUM(amount * COALESCE(probability, 0) / 100.0)
        FROM opportunities WHERE is_open = 1 GROUP BY stage""")[1]}
    chart_list = [
        ("Revenue by fiscal month", f"{ytd.label.replace(' to date', '')} against {last.label}; the current month appears once it closes", revenue_chart),
        ("Monthly recurring revenue", "MRR at each month end, last 12 months",
         charts.line_chart([r[0] for r in mrr], {"MRR": [r[1] for r in mrr]}, "money")),
        ("Opex against budget", "Closed months this fiscal year",
         charts.bar_chart([datetime.strptime(r[0], "%Y-%m").strftime("%b") for r in opex],
                          {"Budget": [r[1] for r in opex], "Actual": [r[2] for r in opex]}, "money")),
        ("Open pipeline by stage", "Deals open today, and probability-weighted",
         charts.bar_chart(stages, {"Pipeline": [pipe.get(s, (0, 0))[0] for s in stages], "Weighted": [pipe.get(s, (0, 0))[1] for s in stages]}, "money")),
        ("Headcount", "People on the roster at each month end",
         charts.line_chart([r[0] for r in heads], {"Headcount": [r[1] for r in heads]}, "int")),
    ]
    return page(request, "dashboard", period=p, prior=prior, choice=period, choices=P.CHOICES, teams=teams, charts=chart_list)


# ---------------------------------------------------------------- Ask
def answer_card(question: str, engine: str, result: dict, model: str | None = None) -> dict:
    """Turn a query result into what the answer card shows."""
    if "error" in result:
        return {"question": question, "engine": engine, "model": model, "error": result["error"], "sql": result.get("sql"),
                "plan": result.get("plan")}
    columns, rows = result["columns"], result["rows"]
    hint = (result.get("plan") or {}).get("kpis", [None])[0] if result.get("plan") else None
    kinds = [column_kind(c, [r[i] for r in rows], hint) for i, c in enumerate(columns)]
    period = result.get("period")
    snapshot = hint in KPIS and KPIS[hint]["kind"] == "snapshot"
    return {
        "question": question, "engine": engine, "model": model, "sql": result["sql"], "notes": result.get("notes", []),
        "plan": result.get("plan"), "answer": describe(columns, rows, kinds, "today" if snapshot else (period.label if period else "")),
        "headers": [label(c) for c in columns], "rows": [[number(v, k) for v, k in zip(r, kinds)] for r in rows[:200]],
        "numeric": [k in ("money", "int", "pct", "num") for k in kinds], "n_rows": len(rows),
        "chart": charts.chart_for_result(columns, rows, kinds),
    }


@app.get("/ask", response_class=HTMLResponse)
def ask(request: Request, q: str = ""):
    card = None
    if q.strip():
        t0 = time.time()
        plan = to_plan(q[:400], AS_OF)
        if plan is None:
            card = {"question": q, "engine": "builtin", "error": "I couldn't match that to a KPI. Try one of the examples, or switch to Ollama."}
        else:
            try:
                card = answer_card(q, "builtin", {"plan": plan, **run_plan(plan)})
            except NeedsCustomSQL:
                card = {"question": q, "engine": "builtin", "error": "The built-in engine can't answer that one. Try Ollama."}
        card["seconds"] = round(time.time() - t0, 2)
    return page(request, "ask", q=q, card=card, examples=EXAMPLES, server=server_ollama())


# JSON + HTML-fragment endpoints used by static/ollama.js
@app.get("/api/ollama/prompts")
def ollama_prompts():
    return {"plan_prompt": plan_prompt(COMPANY, AS_OF), "plan_schema": plan_schema(), "sql_prompt": sql_prompt()}


@app.post("/api/ollama/plan", response_class=HTMLResponse)
async def ollama_plan(request: Request):
    body = await request.json()
    question, plan, model = body.get("question", ""), body.get("plan") or {}, body.get("model")
    try:
        result = {"plan": plan, **run_plan(plan)}
    except NeedsCustomSQL:
        return JSONResponse({"needs_sql": True})
    except Exception as e:
        return JSONResponse({"needs_sql": True, "error": str(e)})
    card = answer_card(question, "ollama", result, model)
    card["notes"] = [f"{model} read the question and chose the plan below; Python wrote the SQL from the KPI definitions."] + card["notes"]
    return templates.TemplateResponse(request, "answer.html", {"card": card})


@app.post("/api/ollama/sql", response_class=HTMLResponse)
async def ollama_sql(request: Request):
    body = await request.json()
    result = run_sql(body.get("sql", ""))
    if "error" in result:
        return JSONResponse({"error": result["error"]})
    card = answer_card(body.get("question", ""), "ollama", result, body.get("model"))
    card["plan"] = body.get("plan")
    card["notes"] = ["The plan couldn't express this, so the model wrote the SQL itself. It ran read-only - check it below."]
    return templates.TemplateResponse(request, "answer.html", {"card": card})


@app.post("/api/ollama/server", response_class=HTMLResponse)
def ollama_on_server(request: Request, question: str = Form(...)):
    try:
        result = ask_on_server(question[:400])
        card = answer_card(question, "server", result, result.get("model"))
    except Exception as e:
        card = {"question": question, "engine": "server", "error": str(e)}
    return templates.TemplateResponse(request, "answer.html", {"card": card})


# ---------------------------------------------------------------- Data sources and KPI catalogue
@app.get("/sources", response_class=HTMLResponse)
def sources(request: Request, table: str = "sales"):
    w = warehouse.get()
    names = [t["name"] for t in w["tables"]]
    table = table if table in names else "sales"
    columns, rows = warehouse.query(f"SELECT * FROM {table} LIMIT 20")
    kinds = [column_kind(c, [r[i] for r in rows]) for i, c in enumerate(columns)]
    sample = {"headers": columns, "rows": [[number(v, k) for v, k in zip(r, kinds)] for r in rows]}
    return page(request, "sources", w=w, table=table, sample=sample, info=next(t for t in w["tables"] if t["name"] == table))


@app.post("/sync")
def sync():
    warehouse.rebuild()
    return RedirectResponse("/sources", status_code=303)


@app.get("/kpis", response_class=HTMLResponse)
def kpis(request: Request, team: str = "All"):
    rows = [{"key": key, **k} for key, k in KPIS.items() if team in ("All", k["team"])]
    return page(request, "kpis", rows=rows, team=team, teams=TEAMS)


@app.get("/health")
def health():
    w = warehouse.get()
    return {"ok": True, "tables": {t["name"]: t["rows"] for t in w["tables"]}, "build_seconds": w["seconds"]}
