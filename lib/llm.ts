// Context for the local-LLM engine (Ollama).
//
// The model never sees row data beyond a few category values. It gets a
// prompt *focused on the question*: only the tables and KPI definitions the
// question touches, how those tables join, the exact date ranges, and a draft
// query from the built-in engine to start from. A small model on a laptop
// CPU reads every prompt token on every question, so a short, specific
// prompt is both faster and more accurate than the whole catalogue.
//
// Whatever it writes runs read-only (sqlguard.ts + PRAGMA query_only), and
// the UI always shows the SQL next to the answer.

import { DIMENSIONS, METRICS, METRIC_BY_KEY, type Dataset } from "./metrics";
import { plan, relevance } from "./nl2sql";
import * as P from "./periods";
import { runQuery, type Warehouse } from "./warehouse";

const TABLE_NOTES: Record<string, string> = {
  sales: "sales order lines. revenue = net order value. Valid orders: order_status NOT IN ('Cancelled','Returned'). Date: order_date.",
  opportunities: "CRM deals. account = customer name. is_open=1 while open; is_won=1 if Closed Won. Deals are won on closed_date. probability 0-100.",
  subscriptions: "SaaS subscriptions. Active on date D: start_date <= D AND (cancel_date IS NULL OR cancel_date > D). mrr = monthly value.",
  invoices: "ERP invoices. status as of today: Paid / Overdue / Open. amount excludes GST. sales_order_id = sales.order_id.",
  opex: "monthly expenses, one row per department x cost_category x month ('YYYY-MM'). actual is NULL for months not closed.",
  employees: "HR roster. Employed on date D: hire_date <= D AND (exit_date IS NULL OR exit_date > D).",
  campaigns: "weekly marketing campaign rows. leads = MQLs, sqls = sales-qualified leads. Date: week_start.",
  tickets: "support tickets. sla_breached 1/0. csat 1-5 or NULL. is_open=1 if unresolved. Date: created_date.",
  customers: "one row per customer. first_order_date = first valid order (use it for 'new customers').",
};

const JOINS = [
  "sales.customer = invoices.customer = tickets.customer = subscriptions.customer = opportunities.account = customers.customer",
  "invoices.sales_order_id = sales.order_id",
  "sales.sales_rep = opportunities.owner (sales people); tickets.assignee = support agents; employees.name for anyone on the roster",
];

function dateFacts(asOf: string): string[] {
  const ytd = P.fyYtd(asOf), lastFy = P.fyFull(asOf, -1), q = P.qtd(asOf), mtd = P.mtd(asOf), l3 = P.lastMonths(asOf, 3);
  const lastQStart = P.addMonths(q.start, -3);
  return [
    `today (data up to): ${P.lastCompleteDay(asOf)}`,
    `this fiscal year / this year / YTD (${ytd.label.replace(" YTD", "")}): '${ytd.start}' to '${ytd.end}'`,
    `last fiscal year (${lastFy.label}): '${lastFy.start}' to '${lastFy.end}'`,
    `same period last year (for comparisons with this FY): '${P.priorYear(ytd).start}' to '${P.priorYear(ytd).end}'`,
    `this quarter: '${q.start}' to '${q.end}'; last quarter: '${lastQStart}' to '${P.addDays(q.start, -1)}'`,
    `this month: '${mtd.start}' to '${mtd.end}'; last 3 complete months: '${l3.start}' to '${l3.end}'`,
    "the fiscal year runs April to March; 'this year' always means the fiscal year",
  ];
}

function tableBlock(w: Warehouse, name: string): string[] {
  const t = w.tables.find((x) => x.name === name);
  if (!t) return [];
  const values: string[] = [];
  for (const c of t.columns) {
    if (c.type !== "TEXT" || /date|_id$|_no$|^name$|event_|^fy|customer|account/.test(c.name)) continue;
    const distinct = Number(runQuery(w.db, `SELECT COUNT(DISTINCT "${c.name}") FROM ${name}`).rows[0][0]);
    if (distinct > 12) continue;
    const r = runQuery(w.db, `SELECT "${c.name}" FROM ${name} WHERE "${c.name}" IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC`);
    values.push(`${c.name}: ${r.rows.map((x) => `'${x[0]}'`).join(", ")}`);
  }
  const cols = t.columns.filter((c) => !["event_month", "fy", "fy_quarter"].includes(c.name)).map((c) => `${c.name} ${c.type}`);
  return [`${name}: ${TABLE_NOTES[name] ?? ""}`, `  columns: ${cols.join(", ")}`, ...(values.length ? [`  values: ${values.join("; ")}`] : [])];
}

export interface FocusedPrompt { system: string; draft?: string; tables: string[]; metrics: string[] }

export function focusedPrompt(w: Warehouse, question: string): FocusedPrompt {
  const rel = relevance(w.db, question);
  let datasets = rel.datasets.filter((d) => d !== "customers");
  if (!datasets.length) datasets = ["sales", "opportunities", "subscriptions", "invoices", "employees", "campaigns", "tickets", "opex"];
  const tables = [...datasets] as string[];
  const multi = datasets.length > 1 || /\b(customer|customers|client|account)s?\b/i.test(question);
  if (multi || rel.metricKeys.includes("new_customers") || rel.metricKeys.includes("cac")) tables.push("customers");

  // KPIs: the ones the question names first, then the rest of those tables', capped.
  const named = rel.metricKeys.filter((k) => METRIC_BY_KEY[k]);
  const others = METRICS.filter((m) => tables.includes(m.dataset) && !named.includes(m.key)).map((m) => m.key);
  const metrics = [...named, ...others].slice(0, datasets.length > 3 ? 14 : 20);

  const p = plan(w.db, question, w.asOf);
  const draft = "error" in p ? undefined : p.sql;

  const L: string[] = [];
  L.push(`You write ONE SQLite SELECT query that answers a business question about ${w.company}.`);
  L.push("Output only the SQL. No markdown fences, no explanation.");
  L.push("");
  L.push("DATES (TEXT 'YYYY-MM-DD'; compare as strings)");
  for (const d of dateFacts(w.asOf)) L.push(`- ${d}`);
  L.push("- every table has event_date (its main date) and event_month ('YYYY-MM')");
  L.push("");
  L.push("TABLES");
  for (const t of tables) L.push(...tableBlock(w, t));
  if (tables.length > 1) {
    L.push("");
    L.push("JOINS");
    for (const j of JOINS) L.push(`- ${j}`);
  }
  L.push("");
  L.push("KPI DEFINITIONS (use these exact expressions; put the period's dates in place of {start}/{end})");
  for (const k of metrics) {
    const m = METRIC_BY_KEY[k];
    const how = m.kind === "flow" ? "add WHERE event_date BETWEEN start AND end" : m.kind === "balance" ? "no event_date filter" : "ignore dates";
    L.push(`- ${m.key} (${m.label}) on ${m.dataset} [${how}]: ${m.expr.replace(/\s+/g, " ")}`);
  }
  if (rel.entities.length) {
    L.push("");
    L.push("VALUES MENTIONED IN THE QUESTION");
    for (const e of rel.entities) L.push(`- ${e.dataset}.${e.column} = '${e.value}'`);
  }
  L.push("");
  L.push("RULES");
  L.push("- Use only the tables and columns above. Alias every computed column with a readable snake_case name.");
  L.push("- For 'top N' use ORDER BY ... DESC LIMIT N. Return at most 50 rows. Group by month with event_month.");
  L.push("- When the question combines two tables (e.g. tickets and revenue per customer), aggregate each in its own subquery or CTE first, then join on the key - never join raw fact tables directly (it multiplies rows).");
  if (draft) {
    L.push("");
    L.push("DRAFT from a rule-based parser. It uses the official KPI definitions, but may miss part of the question (joins, extra measures, filters). Keep what is right, fix or extend what is not:");
    L.push(draft);
  }
  void DIMENSIONS;
  return { system: L.join("\n"), draft, tables, metrics };
}

export type { Dataset };
