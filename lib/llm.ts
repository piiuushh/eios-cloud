// Context for the local-LLM engine (Ollama).
//
// The model never sees row data beyond a few sample values per column. It
// gets the schema, the official metric definitions and the date conventions,
// and is asked for one SQLite SELECT. The query then runs read-only against
// the warehouse (see sqlguard.ts), so the worst a confused model can do is
// return a wrong-looking table - which the UI always shows next to its SQL.

import { METRICS } from "./metrics";
import * as P from "./periods";
import { runQuery, type Warehouse } from "./warehouse";

const TABLE_NOTES: Record<string, string> = {
  sales: "one row per sales order line (Excel sales register). revenue = net order value. Exclude order_status IN ('Cancelled','Returned') for revenue/orders.",
  opportunities: "CRM opportunities (AWS S3). is_open=1 while stage is not Closed Won/Closed Lost. probability is 0-100.",
  subscriptions: "SaaS subscriptions (AWS S3 billing export). Active at date D when start_date <= D AND (cancel_date IS NULL OR cancel_date > D).",
  invoices: "ERP invoices (Azure). status as of the snapshot date: Paid / Overdue / Open. amount excludes GST; negative = credit note.",
  opex: "monthly operating expenses (Excel finance sheet, unpivoted). One row per department x cost_category x month. actual is NULL for months not yet closed.",
  employees: "HR roster (Google Sheets). Employed at date D when hire_date <= D AND (exit_date IS NULL OR exit_date > D).",
  campaigns: "weekly marketing campaign performance (Google Sheets). leads = MQLs, sqls = sales-qualified leads.",
  tickets: "support tickets (Azure service desk). sla_breached is 1/0. csat 1-5, NULL if not rated. is_open=1 if unresolved.",
  customers: "derived: one row per customer seen in any system. first_order_date = first valid sales order.",
};

export function systemPrompt(w: Warehouse): string {
  const asOf = w.asOf;
  const ytd = P.fyYtd(asOf);
  const today = P.lastCompleteDay(asOf);
  const lines: string[] = [];
  lines.push(`You translate business questions into ONE SQLite query for the EIOS warehouse of ${w.company}.`);
  lines.push("");
  lines.push("RULES");
  lines.push("- Reply with a single SQLite SELECT statement and nothing else. No markdown, no explanation.");
  lines.push("- Only use the tables and columns listed below. Dates are TEXT 'YYYY-MM-DD'; compare as strings or use date()/julianday()/strftime().");
  lines.push(`- The data snapshot date is ${asOf}; data is complete up to ${today}.`);
  lines.push(`- The fiscal year runs April to March. "This year"/"this FY"/"YTD" means ${ytd.start} to ${ytd.end} (${ytd.label}). FY26 = 2025-04-01 to 2026-03-31.`);
  lines.push("- Every fact table has event_date (the row's main date), event_month ('YYYY-MM'), fy ('FY27') and fy_quarter ('FY27 Q3').");
  lines.push("- When a KPI below matches the question, use its SQL expression exactly. Replace {start} and {end} with the period's first and last date as quoted strings.");
  lines.push("- Flow KPIs: also filter rows with event_date BETWEEN start AND end. Balance KPIs: use {start}/{end} only, no event_date filter. Snapshot KPIs: ignore dates.");
  lines.push("- Give columns readable aliases. For rankings use ORDER BY ... DESC LIMIT n. Never return more than 100 rows.");
  lines.push("");
  lines.push("TABLES");
  for (const t of w.tables) {
    const samples: string[] = [];
    for (const c of t.columns) {
      if (c.type !== "TEXT" || /date|_id$|^id$|_no$|^name$|event_|^fy/.test(c.name)) continue;
      const distinct = Number(runQuery(w.db, `SELECT COUNT(DISTINCT "${c.name}") FROM ${t.name}`).rows[0][0]);
      if (distinct > 12) continue;
      const r = runQuery(w.db, `SELECT "${c.name}" FROM ${t.name} WHERE "${c.name}" IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC`);
      samples.push(`${c.name} in (${r.rows.map((x) => `'${x[0]}'`).join(", ")})`);
    }
    lines.push(`${t.name} (${t.rows} rows): ${TABLE_NOTES[t.name] ?? ""}`);
    lines.push(`  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}`);
    if (samples.length) lines.push(`  values: ${samples.join("; ")}`);
  }
  lines.push("");
  lines.push("KPIs (official definitions - use these expressions)");
  for (const m of METRICS) lines.push(`${m.key} [${m.kind}] on ${m.dataset}: ${m.expr.replace(/\s+/g, " ")}  -- ${m.label}`);
  lines.push("");
  lines.push("EXAMPLES");
  lines.push("Q: revenue this year");
  lines.push(`A: SELECT SUM(CASE WHEN order_status NOT IN ('Cancelled','Returned') THEN revenue ELSE 0 END) AS revenue FROM sales WHERE event_date BETWEEN '${ytd.start}' AND '${ytd.end}'`);
  lines.push("Q: headcount by department today");
  lines.push(`A: SELECT department, SUM(CASE WHEN hire_date <= '${today}' AND (exit_date IS NULL OR exit_date > '${today}') THEN 1 ELSE 0 END) AS headcount FROM employees GROUP BY department ORDER BY headcount DESC`);
  lines.push("Q: customers who raised the most P1 tickets this year");
  lines.push(`A: SELECT customer, COUNT(*) AS p1_tickets FROM tickets WHERE priority = 'P1' AND event_date BETWEEN '${ytd.start}' AND '${ytd.end}' GROUP BY customer ORDER BY p1_tickets DESC LIMIT 10`);
  return lines.join("\n");
}

export function summaryPrompt(question: string, sql: string, columns: string[], rows: unknown[][]): string {
  const sample = rows.slice(0, 15).map((r) => r.map((v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)).join(" | ")).join("\n");
  return [
    `Question: ${question}`,
    `SQL that was run:\n${sql}`,
    `Result (${rows.length} rows; columns: ${columns.join(" | ")}):\n${sample}`,
    "",
    "Answer the question in at most two sentences using only these numbers. Money is Indian rupees: write large values in lakh (L) or crore (Cr). Do not invent numbers. If the result is empty or does not answer the question, say so.",
  ].join("\n");
}
