// Ollama engine, stage 1: the model *understands* the question and returns a
// structured plan; this file compiles that plan into SQL through the official
// KPI definitions.
//
// Why not let the model write SQL? A 3B model on a laptop CPU writes joins
// badly (fan-out, invented columns, wrong table). Filling a few slots from a
// fixed vocabulary is something it does well - and Ollama's JSON-schema mode
// makes it impossible to name a KPI or dimension that does not exist. The
// numbers then come from the same definitions as the dashboard.

import type { Database } from "sql.js";
import { METRICS, METRIC_BY_KEY, filterSql, metricSql, metricTrendSql, type Dataset, type Filter, type Metric } from "./metrics";
import * as P from "./periods";
import { runQuery } from "./warehouse";

// ---------------------------------------------------------------- vocabulary
/** One business word -> the column that means it in each table. */
export const DIM_MAP: Record<string, Partial<Record<Dataset, string>>> = {
  customer: { sales: "customer", opportunities: "account", subscriptions: "customer", invoices: "customer", tickets: "customer" },
  sales_rep: { sales: "sales_rep", opportunities: "owner" },
  support_agent: { tickets: "assignee" },
  region: { sales: "region", opportunities: "region", customers: "region" },
  city: { sales: "city", customers: "city" },
  product: { sales: "product", opportunities: "product" },
  product_category: { sales: "category" },
  segment: { sales: "segment", opportunities: "segment", customers: "segment" },
  sales_channel: { sales: "channel" },
  marketing_channel: { campaigns: "channel" },
  campaign: { campaigns: "campaign" },
  lead_source: { opportunities: "lead_source" },
  deal_stage: { opportunities: "stage" },
  loss_reason: { opportunities: "loss_reason" },
  plan: { subscriptions: "plan" },
  billing_cycle: { subscriptions: "billing_cycle" },
  department: { employees: "department", opex: "department" },
  cost_category: { opex: "cost_category" },
  office_location: { employees: "location" },
  designation: { employees: "designation" },
  gender: { employees: "gender" },
  employment_type: { employees: "employment_type" },
  ticket_priority: { tickets: "priority" },
  ticket_category: { tickets: "category" },
  ticket_channel: { tickets: "channel" },
  business_unit: { invoices: "business_unit" },
  status: { sales: "order_status", invoices: "status", tickets: "status", subscriptions: "status", opportunities: "stage" },
};
const TIME_DIMS = ["month", "quarter", "fiscal_year"] as const;
export const GROUP_OPTIONS = ["none", ...TIME_DIMS, ...Object.keys(DIM_MAP)];
export const PERIOD_OPTIONS = ["this_fiscal_year", "last_fiscal_year", "this_quarter", "last_quarter", "this_month", "last_month",
  "last_3_months", "last_6_months", "last_12_months", "next_3_months", "all_time", "custom"] as const;
const LISTABLE: Dataset[] = ["sales", "opportunities", "subscriptions", "invoices", "employees", "campaigns", "tickets"];

export interface QueryPlan {
  kind: "kpi" | "list_rows" | "custom";
  metrics: string[];
  group_by: string;
  period: (typeof PERIOD_OPTIONS)[number];
  custom_start?: string;
  custom_end?: string;
  compare_last_year: boolean;
  filters: { dimension: string; value: string }[];
  sort: "desc" | "asc";
  limit: number;
  list_table?: string;
  require_all: boolean;
}

/** JSON schema handed to Ollama's `format` - constrained decoding. */
export function planSchema() {
  return {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["kpi", "list_rows", "custom"] },
      metrics: { type: "array", items: { type: "string", enum: METRICS.map((m) => m.key) }, maxItems: 3 },
      group_by: { type: "string", enum: GROUP_OPTIONS },
      period: { type: "string", enum: [...PERIOD_OPTIONS] },
      custom_start: { type: "string" },
      custom_end: { type: "string" },
      compare_last_year: { type: "boolean" },
      filters: { type: "array", maxItems: 4, items: { type: "object", properties: { dimension: { type: "string", enum: Object.keys(DIM_MAP) }, value: { type: "string" } }, required: ["dimension", "value"] } },
      sort: { type: "string", enum: ["desc", "asc"] },
      limit: { type: "integer" },
      list_table: { type: "string", enum: ["none", ...LISTABLE] },
      require_all: { type: "boolean" },
    },
    required: ["kind", "metrics", "group_by", "period", "compare_last_year", "filters", "sort", "limit", "require_all"],
  };
}

/** The stage-1 system prompt. Identical for every question, so Ollama can
 *  reuse its cached prefix and only process the new question. */
export function planPrompt(company: string, asOf: string): string {
  const ytd = P.fyYtd(asOf);
  const byDomain = new Map<string, Metric[]>();
  for (const m of METRICS) { if (!byDomain.has(m.domain)) byDomain.set(m.domain, []); byDomain.get(m.domain)!.push(m); }
  const L: string[] = [];
  L.push(`You turn a business question about ${company} into a JSON query plan. You never write SQL.`);
  L.push(`Today is ${asOf}. The fiscal year runs April-March; this fiscal year is ${ytd.label.replace(" YTD", "")} (${ytd.start} to ${ytd.end}). "This year" means this fiscal year.`);
  L.push("");
  L.push("FIELDS");
  L.push('- kind: "kpi" for numbers/rankings/trends; "list_rows" to list individual records (e.g. "list overdue invoices", "show open tickets"); "custom" only if no combination of the KPIs below can answer it.');
  L.push("- metrics: 1-3 KPI keys from the catalogue below. Pick the KPI whose meaning matches; different tables are fine (they are joined on group_by).");
  L.push('- group_by: "none" for a single number; "month"/"quarter"/"fiscal_year" for trends; otherwise the dimension to break down or rank by ("customer", "sales_rep", "department", ...).');
  L.push(`- period: one of ${PERIOD_OPTIONS.join(", ")}. Default this_fiscal_year when no time is mentioned. Use custom with custom_start/custom_end (YYYY-MM-DD) for a named month or date range.`);
  L.push('- compare_last_year: true when the question asks "vs last year", "growth", "compared to the same period".');
  L.push('- filters: values the question restricts to, e.g. {"dimension":"marketing_channel","value":"LinkedIn"}, {"dimension":"department","value":"Engineering"}.');
  L.push("- sort/limit: \"top 5\" -> desc, 5; \"lowest\" -> asc; limit 0 = no limit.");
  L.push("- list_table: the table to list when kind is list_rows, else \"none\".");
  L.push('- require_all: true when the question wants only items that have ALL the metrics ("customers with overdue invoices AND open tickets"); otherwise false.');
  L.push("");
  L.push("KPI CATALOGUE (key: meaning)");
  for (const [domain, ms] of byDomain) {
    L.push(`${domain}:`);
    for (const m of ms) L.push(`  ${m.key}: ${m.label} - ${m.description}`);
  }
  L.push("");
  L.push("DIMENSIONS: " + Object.keys(DIM_MAP).join(", "));
  L.push("Tip: lead_source holds marketing channels for deals (LinkedIn, Google Ads, Referral...). marketing_channel is for campaign spend/leads.");
  L.push("");
  L.push("EXAMPLES");
  L.push('Q: top 5 customers by support tickets this year and their revenue -> {"kind":"kpi","metrics":["tickets_created","revenue"],"group_by":"customer","period":"this_fiscal_year","compare_last_year":false,"filters":[],"sort":"desc","limit":5,"list_table":"none"}');
  L.push('Q: headcount trend -> {"kind":"kpi","metrics":["headcount"],"group_by":"month","period":"last_12_months","compare_last_year":false,"filters":[],"sort":"desc","limit":0,"list_table":"none"}');
  L.push('Q: revenue this quarter vs last year -> {"kind":"kpi","metrics":["revenue"],"group_by":"none","period":"this_quarter","compare_last_year":true,"filters":[],"sort":"desc","limit":0,"list_table":"none"}');
  L.push('Q: list overdue invoices -> {"kind":"list_rows","metrics":[],"group_by":"none","period":"all_time","compare_last_year":false,"filters":[{"dimension":"status","value":"Overdue"}],"sort":"desc","limit":25,"list_table":"invoices","require_all":false}');
  L.push('Q: customers with overdue invoices and open support tickets -> {"kind":"kpi","metrics":["ar_overdue","ticket_backlog"],"group_by":"customer","period":"this_fiscal_year","compare_last_year":false,"filters":[],"sort":"desc","limit":0,"list_table":"none","require_all":true}');
  return L.join("\n");
}

// ---------------------------------------------------------------- compile
function periodFor(plan: QueryPlan, asOf: string): P.Period {
  switch (plan.period) {
    case "this_fiscal_year": return P.fyYtd(asOf);
    case "last_fiscal_year": return P.fyFull(asOf, -1);
    case "this_quarter": return P.qtd(asOf);
    case "last_quarter": { const q = P.qtd(asOf); const s = P.addMonths(q.start, -3); return { key: "last_q", label: P.fyQuarter(s), start: s, end: P.addDays(q.start, -1) }; }
    case "this_month": return P.mtd(asOf);
    case "last_month": return P.lastMonths(asOf, 1);
    case "last_3_months": return P.lastMonths(asOf, 3);
    case "last_6_months": return P.lastMonths(asOf, 6);
    case "last_12_months": return { ...P.lastMonths(asOf, 12), end: P.lastCompleteDay(asOf), label: "Last 12 months" };
    case "next_3_months": return P.nextMonths(asOf, 3);
    case "all_time": return P.allTime();
    case "custom": {
      const ok = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
      if (ok(plan.custom_start) && ok(plan.custom_end) && plan.custom_start! <= plan.custom_end!) {
        const end = plan.custom_end! >= asOf ? P.lastCompleteDay(asOf) : plan.custom_end!;
        return { key: "custom", label: `${plan.custom_start} to ${end}`, start: plan.custom_start!, end };
      }
      return P.fyYtd(asOf);
    }
  }
  return P.fyYtd(asOf);
}

const LIST_COLUMNS: Record<string, { columns: string[]; orderBy: string }> = {
  sales: { columns: ["order_date", "order_id", "customer", "product", "sales_rep", "region", "revenue", "order_status"], orderBy: "revenue" },
  opportunities: { columns: ["created_date", "opportunity_id", "account", "owner", "product", "stage", "amount", "expected_close_date"], orderBy: "amount" },
  subscriptions: { columns: ["subscription_id", "customer", "plan", "mrr", "start_date", "cancel_date", "status"], orderBy: "mrr" },
  invoices: { columns: ["invoice_no", "invoice_date", "due_date", "customer", "amount", "status", "days_overdue"], orderBy: "amount" },
  employees: { columns: ["employee_id", "name", "department", "designation", "location", "hire_date", "exit_date"], orderBy: "hire_date" },
  campaigns: { columns: ["week_start", "campaign", "channel", "spend", "clicks", "leads", "sqls"], orderBy: "spend" },
  tickets: { columns: ["ticket_id", "created_date", "customer", "priority", "category", "assignee", "status", "resolution_hours"], orderBy: "created_date" },
};

/** Match a model-supplied value to a real value in that column (case-insensitive, then substring). */
function resolveValue(db: Database, table: string, col: string, value: string): string | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  const vals = runQuery(db, `SELECT DISTINCT "${col}" FROM ${table} WHERE "${col}" IS NOT NULL`).rows.map((r) => String(r[0]));
  return vals.find((x) => x.toLowerCase() === v) ?? vals.find((x) => x.toLowerCase().includes(v)) ?? vals.find((x) => v.includes(x.toLowerCase())) ?? null;
}

function filtersFor(db: Database, dataset: Dataset, plan: QueryPlan, notes: string[]): Filter[] {
  const out: Filter[] = [];
  for (const f of plan.filters ?? []) {
    const col = DIM_MAP[f.dimension]?.[dataset];
    if (!col) continue;
    if (col === "stage" && /^(won|lost)$/i.test(f.value)) { out.push({ column: "stage", op: "eq", value: `Closed ${f.value[0].toUpperCase()}${f.value.slice(1).toLowerCase()}` }); continue; }
    if (dataset === "tickets" && f.dimension === "status" && /^open$/i.test(f.value)) { out.push({ column: "is_open", op: "eq", value: 1 }); continue; }
    const real = resolveValue(db, dataset, col, f.value);
    if (real) out.push({ column: col, op: "eq", value: real });
    else notes.push(`No ${f.dimension} called "${f.value}" in ${dataset} - filter ignored.`);
  }
  return out;
}

export interface Compiled { sql: string; interpretation: string[]; period: P.Period; metricKeys: string[]; compare: boolean }

export function compilePlan(db: Database, raw: unknown, asOf: string): Compiled | { error: string } {
  const plan = raw as QueryPlan;
  if (!plan || typeof plan !== "object") return { error: "The model did not return a plan." };
  const notes: string[] = [];
  const period = periodFor(plan, asOf);
  const limit = Math.max(0, Math.min(50, Math.floor(Number(plan.limit) || 0)));
  const asc = plan.sort === "asc";

  // ---- list rows
  if (plan.kind === "list_rows") {
    const table = (plan.list_table && LIST_COLUMNS[plan.list_table] ? plan.list_table : null) as Dataset | null;
    if (!table) return { error: "The plan asked to list rows but named no table." };
    const spec = LIST_COLUMNS[table];
    const parts = filterSql(filtersFor(db, table, plan, notes));
    if (period.key !== "all") parts.unshift(`event_date BETWEEN '${period.start}' AND '${period.end}'`);
    const orderBy = table === "tickets" ? "created_date" : spec.orderBy;
    const sql = `SELECT ${spec.columns.join(", ")}\nFROM ${table}${parts.length ? `\nWHERE ${parts.join("\n  AND ")}` : ""}\nORDER BY ${orderBy} ${asc ? "ASC" : "DESC"}\nLIMIT ${limit || 25}`;
    return { sql, interpretation: [`List of ${table} rows${period.key !== "all" ? `, ${period.label}` : ""}.`, ...notes], period, metricKeys: [], compare: false };
  }
  if (plan.kind === "custom") return { error: "custom" };

  const metrics = (plan.metrics ?? []).map((k) => METRIC_BY_KEY[k]).filter(Boolean);
  if (!metrics.length) return { error: "custom" };
  const interp: string[] = [`KPIs: ${metrics.map((m) => `${m.label} (${m.key})`).join(", ")}.`];
  const per = metrics[0].kind === "snapshot" && metrics.length === 1 ? "current state" : `${period.label} (${period.key === "all" ? "all dates" : `${period.start} to ${period.end}`})`;
  interp.push(`Period: ${per}.`);
  const g = plan.group_by ?? "none";

  // ---- single number(s)
  if (g === "none") {
    const cols: string[] = [];
    const compare = !!plan.compare_last_year && period.key !== "all";
    for (const m of metrics) {
      const f = filtersFor(db, m.dataset, plan, notes);
      cols.push(`  (${metricSql(m.key, period, asOf, f).replace(/\n/g, " ")}) AS ${compare && metrics.length === 1 ? "current_period" : m.key}`);
      if (compare && m.kind !== "snapshot") {
        cols.push(`  (${metricSql(m.key, P.priorYear(period), asOf, f).replace(/\n/g, " ")}) AS ${metrics.length === 1 ? "same_period_last_year" : `${m.key}_last_year`}`);
      }
    }
    if (compare) interp.push(`Compared with the same days last year (${P.priorYear(period).start} to ${P.priorYear(period).end}).`);
    return { sql: `SELECT\n${cols.join(",\n")}`, interpretation: [...interp, ...notes], period, metricKeys: metrics.map((m) => m.key), compare };
  }

  // ---- by time
  if ((TIME_DIMS as readonly string[]).includes(g)) {
    const ctes: string[] = [];
    metrics.forEach((m, i) => {
      const f = filtersFor(db, m.dataset, plan, notes);
      let inner: string;
      if (m.kind === "flow" && g !== "month") inner = metricSql(m.key, period, asOf, f, g === "quarter" ? "fy_quarter" : "fy");
      else if (m.kind === "flow") inner = metricSql(m.key, period, asOf, f, m.dataset === "opex" ? "month" : "event_month");
      else inner = metricTrendSql(m.key, period.key === "all" ? { ...P.lastMonths(asOf, 12), end: P.lastCompleteDay(asOf) } : period, asOf, f);
      ctes.push(`m${i} AS (SELECT * FROM (${inner}))`);
    });
    // Each CTE's first column is the time key, second the value.
    const sel = metrics.map((m, i) => `m${i}.${m.key}`).join(", ");
    const keyCol = (i: number) => `m${i}.${metrics[i].kind !== "flow" ? "month" : g === "month" ? (metrics[i].dataset === "opex" ? "month" : "event_month") : g === "quarter" ? "fy_quarter" : "fy"}`;
    const joins = metrics.slice(1).map((_, j) => `LEFT JOIN m${j + 1} ON ${keyCol(j + 1)} = ${keyCol(0)}`).join("\n");
    const sql = `WITH ${ctes.join(",\n")}\nSELECT ${keyCol(0)} AS ${g === "month" ? "month" : g}, ${sel}\nFROM m0\n${joins}\nORDER BY 1`;
    interp.push(metrics.some((m) => m.kind === "balance") ? "Positions (headcount, MRR, AR…) are evaluated at each month end." : `Grouped by ${g}.`);
    return { sql, interpretation: [...interp, ...notes], period, metricKeys: metrics.map((m) => m.key), compare: false };
  }

  // ---- by a business dimension, possibly across tables
  const usable = metrics.filter((m) => DIM_MAP[g]?.[m.dataset]);
  for (const m of metrics) if (!usable.includes(m)) notes.push(`${m.label} has no "${g}" breakdown - left out.`);
  if (!usable.length) return { error: "custom" };
  const ctes = usable.map((m, i) => {
    const col = DIM_MAP[g]![m.dataset]!;
    const inner = metricSql(m.key, period, asOf, filtersFor(db, m.dataset, plan, notes), col);
    return `m${i} AS (SELECT ${col} AS grp, ${m.key} FROM (${inner}))`;
  });
  // require_all: only groups that have every KPI ("overdue invoices AND open tickets").
  const all = !!plan.require_all && usable.length > 1;
  const joins = usable.slice(1).map((_, j) => `${all ? "JOIN" : "LEFT JOIN"} m${j + 1} ON m${j + 1}.grp = m0.grp`).join("\n");
  const where = all ? `\nWHERE ${usable.map((m, i) => `COALESCE(m${i}.${m.key}, 0) <> 0`).join(" AND ")}` : "";
  const sql = `WITH ${ctes.join(",\n")}\nSELECT m0.grp AS ${g}, ${usable.map((m, i) => `m${i}.${m.key}`).join(", ")}\nFROM m0\n${joins}${where}\nORDER BY m0.${usable[0].key} ${asc ? "ASC" : "DESC"}${limit ? `\nLIMIT ${limit}` : "\nLIMIT 50"}`;
  if (all) interp.push("Only rows that have every one of these KPIs (non-zero) are kept.");
  interp.push(`Broken down by ${g.replace(/_/g, " ")}${usable.length > 1 ? `; each KPI computed in its own table, then joined on ${g.replace(/_/g, " ")}` : ""}${limit ? `, ${asc ? "bottom" : "top"} ${limit}` : ""}.`);
  return { sql, interpretation: [...interp, ...notes], period, metricKeys: usable.map((m) => m.key), compare: false };
}
