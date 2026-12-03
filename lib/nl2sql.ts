// Built-in English -> SQL. No model, no network, no key.
//
// It does not try to "understand English". It fills five slots against a
// bounded vocabulary, then compiles them through the metric layer:
//
//   metric     which KPI            "revenue", "attrition", "win rate"
//   grouping   which dimension      "by region", "top 5 customers", "monthly"
//   period     which dates          "last quarter", "in October", "FY26"
//   filters    which rows           "for Gateway Pro", "P1", "in Mumbai"
//   shape      compare / rank       "vs last year", "top 10", "lowest"
//
// Because the SQL is generated from metric keys, an answer here can never
// disagree with the same number on the dashboard. That is the trade-off
// against an LLM: narrower questions, but numbers you can trust and a
// derivation you can read. The Ollama engine covers the long tail.

import type { Database } from "sql.js";
import { DIMENSIONS, METRICS, METRIC_BY_KEY, metricSql, metricTrendSql, type Dataset, type Filter, type Metric } from "./metrics";
import * as P from "./periods";
import { runQuery } from "./warehouse";

export interface Plan {
  metric?: Metric;
  list?: { dataset: Dataset; columns: string[]; orderBy: string };
  groupBy?: string;
  period: P.Period;
  periodNote: string;
  filters: Filter[];
  limit?: number;
  asc?: boolean;
  compare?: P.Period;
  sql: string;
  interpretation: string[];
  confidence: "high" | "medium" | "low";
}

// ---------------------------------------------------------------- entity index (built from the data itself)
interface Entity { dataset: Dataset; column: string; value: string; key: string }
const ENTITY_COLUMNS: Partial<Record<Dataset, string[]>> = {
  sales: ["region", "product", "category", "segment", "channel", "city", "sales_rep", "order_status", "customer"],
  opportunities: ["region", "product", "segment", "lead_source", "stage", "owner", "account"],
  subscriptions: ["plan", "billing_cycle", "status", "customer"],
  invoices: ["business_unit", "status", "customer"],
  opex: ["department", "cost_category"],
  employees: ["department", "location", "gender", "employment_type", "exit_type"],
  campaigns: ["channel", "campaign"],
  tickets: ["priority", "category", "channel", "assignee", "status", "customer"],
};
const ALIASES: Record<string, string[]> = {
  "Sensor Kit S1": ["sensor kit", "sensor kits", "sensors"], "Gateway Pro": ["gateway", "gateways"], "Edge Controller X": ["edge controller", "controllers"],
  "Fleet Monitor (annual)": ["fleet monitor"], "Analytics Suite (annual)": ["analytics suite"], "Installation & Setup": ["installation", "installations"],
  "AMC - Support Contract": ["amc", "support contract", "maintenance contract"], "Training Workshop": ["training workshop", "workshops"],
  "Hardware": ["hardware"], "Software": ["software", "saas"], "Services": ["services"],
  "Customer Support": ["support team", "customer support"], "Engineering": ["engineering", "tech team"],
  "Closed Won": ["won"], "Closed Lost": ["lost"], "Bengaluru HQ": ["bengaluru", "bangalore", "hq"],
  "Female": ["women", "female"], "Male": ["men", "male"], "Voluntary": ["voluntary", "resigned"], "Involuntary": ["involuntary", "terminated", "fired"],
};
const SKIP_ENTITY_IN: Record<string, string[]> = { customer: [], account: [] };

const indexCache = new WeakMap<Database, Entity[]>();
function entities(db: Database): Entity[] {
  const hit = indexCache.get(db);
  if (hit) return hit;
  const out: Entity[] = [];
  for (const [ds, cols] of Object.entries(ENTITY_COLUMNS) as [Dataset, string[]][]) {
    for (const col of cols) {
      const vals = runQuery(db, `SELECT DISTINCT "${col}" FROM ${ds} WHERE "${col}" IS NOT NULL LIMIT 600`).rows.map((r) => String(r[0]));
      for (const v of vals) {
        out.push({ dataset: ds, column: col, value: v, key: v.toLowerCase() });
        for (const a of ALIASES[v] ?? []) out.push({ dataset: ds, column: col, value: v, key: a });
        // people: first names work too when unambiguous
        if (["sales_rep", "owner", "assignee"].includes(col)) out.push({ dataset: ds, column: col, value: v, key: v.split(" ")[0].toLowerCase() });
      }
    }
  }
  // drop first-name keys that point at more than one person
  const counts = new Map<string, Set<string>>();
  for (const e of out) { const k = `${e.dataset}|${e.column}|${e.key}`; if (!counts.has(k)) counts.set(k, new Set()); counts.get(k)!.add(e.value); }
  const clean = out.filter((e) => counts.get(`${e.dataset}|${e.column}|${e.key}`)!.size === 1);
  clean.sort((a, b) => b.key.length - a.key.length);
  indexCache.set(db, clean);
  return clean;
}

// ---------------------------------------------------------------- helpers
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (q: string, phrase: string) => new RegExp(`(^|[^a-z0-9])${esc(phrase)}([^a-z0-9]|$)`).test(q);
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
const MONTHS: Record<string, number> = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12 };

const DATASET_HINTS: [RegExp, Dataset][] = [
  [/\b(orders?|revenue|sales|aov|margin|discount|units)\b/, "sales"],
  [/\b(deals?|opportunit\w*|opps?|pipeline|crm|win rate|sales cycle)\b/, "opportunities"],
  [/\b(mrr|arr|subscri\w*|plans?|arpa|arpu|churn\w*)\b/, "subscriptions"],
  [/\b(invoices?|receivables?|ar|collect\w*|dso|debtors?|overdue|payments?)\b/, "invoices"],
  [/\b(opex|budget|expenses?|spend|costs?|payroll)\b/, "opex"],
  [/\b(employees?|headcount|attrition|hires?|hiring|staff|joiners?|leavers?|tenure|ctc|salary|workforce|people)\b/, "employees"],
  [/\b(campaigns?|marketing|mqls?|sqls?|cpl|cac|ctr|ads?|impressions|clicks)\b/, "campaigns"],
  [/\b(tickets?|support|sla|csat|resolution|backlog|complaints?)\b/, "tickets"],
];

export function datasetHints(q: string): Dataset[] {
  return DATASET_HINTS.filter(([re]) => re.test(q)).map(([, d]) => d);
}

function pickMetric(q: string, entityDatasets: Set<Dataset>): { metric?: Metric; phrase?: string } {
  const hints = datasetHints(q);
  let best: { metric: Metric; phrase: string; score: number } | undefined;
  for (const m of METRICS) {
    for (const s of [...m.synonyms, m.label.toLowerCase()]) {
      if (!has(q, s)) continue;
      let score = s.length * 10;
      if (hints.includes(m.dataset)) score += 15;
      if (entityDatasets.has(m.dataset)) score += 25; // "spend on LinkedIn": LinkedIn only exists in campaigns
      if (!best || score > best.score) best = { metric: m, phrase: s, score };
    }
  }
  return best ? { metric: best.metric, phrase: best.phrase } : {};
}

/** Which tables and KPIs a question is about - used to keep the local model's
 *  prompt small. Every metric whose synonym appears counts, not just the best. */
export function relevance(db: Database, question: string): { datasets: Dataset[]; metricKeys: string[]; entities: { column: string; value: string; dataset: Dataset }[] } {
  const q = " " + question.toLowerCase().replace(/[?!,;:()"]/g, " ").replace(/\s+/g, " ").trim() + " ";
  const datasets = new Set<Dataset>(datasetHints(q));
  const scored: { key: string; score: number }[] = [];
  for (const m of METRICS) {
    const hit = [...m.synonyms, m.label.toLowerCase()].filter((s) => has(q, s)).sort((a, b) => b.length - a.length)[0];
    if (hit) { scored.push({ key: m.key, score: hit.length }); datasets.add(m.dataset); }
  }
  const ents: { column: string; value: string; dataset: Dataset }[] = [];
  for (const e of entities(db)) {
    if (e.key.length >= 4 && has(q, e.key) && !ents.some((x) => x.column === e.column && x.value === e.value)) {
      ents.push({ column: e.column, value: e.value, dataset: e.dataset });
      if (!["customer", "account"].includes(e.column)) datasets.add(e.dataset);
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return { datasets: [...datasets], metricKeys: scored.map((s) => s.key), entities: ents.slice(0, 12) };
}

const DEFAULT_METRIC: Record<Dataset, string> = {
  sales: "revenue", opportunities: "pipeline_value", subscriptions: "mrr", invoices: "ar_outstanding", opex: "opex_actual",
  employees: "headcount", campaigns: "marketing_spend", tickets: "tickets_created", customers: "new_customers",
};

const LIST_COLUMNS: Partial<Record<Dataset, { columns: string[]; orderBy: string }>> = {
  sales: { columns: ["order_date", "order_id", "customer", "product", "sales_rep", "region", "revenue", "order_status"], orderBy: "revenue" },
  opportunities: { columns: ["created_date", "opportunity_id", "account", "owner", "product", "stage", "amount", "expected_close_date"], orderBy: "amount" },
  subscriptions: { columns: ["subscription_id", "customer", "plan", "mrr", "start_date", "cancel_date", "status"], orderBy: "mrr" },
  invoices: { columns: ["invoice_no", "invoice_date", "due_date", "customer", "amount", "status", "days_overdue"], orderBy: "amount" },
  employees: { columns: ["employee_id", "name", "department", "designation", "location", "hire_date", "exit_date"], orderBy: "hire_date" },
  campaigns: { columns: ["week_start", "campaign", "channel", "spend", "clicks", "leads", "sqls"], orderBy: "spend" },
  tickets: { columns: ["ticket_id", "created_date", "customer", "priority", "category", "assignee", "status", "resolution_hours"], orderBy: "created_date" },
  opex: { columns: ["month", "department", "cost_category", "budget", "actual", "variance"], orderBy: "actual" },
};

function parsePeriod(q: string, asOf: string, metric?: Metric): { period: P.Period; note: string; explicit: boolean } {
  const num = (s: string) => NUM_WORDS[s] ?? parseInt(s, 10);
  let m: RegExpMatchArray | null;
  if (metric?.kind === "snapshot") return { period: P.allTime(), note: "current state (this KPI is a live snapshot)", explicit: true };
  if (/\b(all time|ever|lifetime|since inception|overall history)\b/.test(q)) return { period: P.allTime(), note: "all time", explicit: true };
  if ((m = q.match(/\b(?:last|past|previous|trailing)\s+(\d+|[a-z]+)\s+months?\b/)) && num(m[1])) return { period: P.lastMonths(asOf, num(m[1])), note: `last ${num(m[1])} complete months`, explicit: true };
  if ((m = q.match(/\b(?:last|past|previous|trailing)\s+(\d+|[a-z]+)\s+weeks?\b/)) && num(m[1])) return { period: P.lastDays(asOf, num(m[1]) * 7), note: `last ${num(m[1])} weeks`, explicit: true };
  if ((m = q.match(/\b(?:last|past|previous|trailing)\s+(\d+|[a-z]+)\s+days?\b/)) && num(m[1])) return { period: P.lastDays(asOf, num(m[1])), note: `last ${num(m[1])} days`, explicit: true };
  if ((m = q.match(/\b(?:next|coming|upcoming)\s+(\d+|[a-z]+)\s+months?\b/)) && num(m[1])) return { period: P.nextMonths(asOf, num(m[1])), note: `next ${num(m[1])} months`, explicit: true };
  if ((m = q.match(/\b(?:next|coming|upcoming)\s+(\d+|[a-z]+)\s+days?\b/)) && num(m[1])) return { period: P.nextDays(asOf, num(m[1])), note: `next ${num(m[1])} days`, explicit: true };
  if ((m = q.match(/\bfy\s?'?(\d{2,4})\b/)) || (m = q.match(/\b20(\d{2})\s?[-/]\s?(?:20)?\d{2}\b/))) {
    let yy = parseInt(m[1], 10);
    if (yy > 2000) yy -= 2000;
    if (/^20\d{2}/.test(m[0])) yy += 1; // "2025-26" is FY26
    const startYear = 2000 + yy - 1;
    const p = P.fyFull(`${startYear}-04-02`, 0);
    const ytd = P.fyYtd(asOf);
    if (p.start === ytd.start) return { period: ytd, note: `${ytd.label} (the year is still running)`, explicit: true };
    return { period: p, note: p.label, explicit: true };
  }
  if (/\b(last|previous|prior)\s+(fy|financial year|fiscal year|year)\b/.test(q)) { const p = P.fyFull(asOf, -1); return { period: p, note: `last fiscal year (${p.label})`, explicit: true }; }
  if (/\b(this|current)\s+quarter\b|\bqtd\b|\bquarter to date\b/.test(q)) { const p = P.qtd(asOf); return { period: p, note: p.label, explicit: true }; }
  if (/\b(last|previous|prior)\s+quarter\b/.test(q)) {
    const cur = P.qtd(asOf);
    const start = P.addMonths(cur.start, -3);
    return { period: { key: "last_q", label: `${P.fyQuarter(start)}`, start, end: P.addDays(cur.start, -1) }, note: `last quarter (${P.fyQuarter(start)})`, explicit: true };
  }
  if (/\b(this|current)\s+month\b|\bmtd\b|\bmonth to date\b/.test(q)) { const p = P.mtd(asOf); return { period: p, note: "month to date", explicit: true }; }
  if (/\b(last|previous|prior)\s+month\b/.test(q)) { const p = P.lastMonths(asOf, 1); return { period: p, note: `last month (${P.monthName(p.start.slice(0, 7))})`, explicit: true }; }
  for (const [name, mo] of Object.entries(MONTHS)) {
    const re = new RegExp(`\\b(?:in|for|during|of)?\\s*${name}\\b(?:\\s+(20\\d{2}))?`);
    const mm = q.match(re);
    if (mm && (name.length > 3 || /\b(in|for|during|of)\s+/.test(mm[0]) || mm[1])) {
      if (name === "may" && !/\b(in|for|during|of)\s+may\b/.test(q) && !mm[1]) continue; // "may" the verb
      const [ay, am] = asOf.split("-").map(Number);
      const y = mm[1] ? parseInt(mm[1], 10) : mo <= am ? ay : ay - 1;
      const start = `${y}-${String(mo).padStart(2, "0")}-01`;
      const end = P.addDays(P.addMonths(start, 1), -1);
      return { period: { key: "month", label: `${P.monthName(start.slice(0, 7))} ${y}`, start, end: end < asOf ? end : P.lastCompleteDay(asOf) }, note: `${P.monthName(start.slice(0, 7))} ${y}`, explicit: true };
    }
  }
  if ((m = q.match(/\b(?:in|for|during)\s+(20\d{2})\b/))) {
    const y = parseInt(m[1], 10);
    return { period: { key: "cal", label: `Calendar ${y}`, start: `${y}-01-01`, end: `${y}-12-31` < asOf ? `${y}-12-31` : P.lastCompleteDay(asOf) }, note: `calendar year ${y}`, explicit: true };
  }
  if (/\b(this|current)\s+(fy|financial year|fiscal year|year)\b|\bytd\b|\bso far\b|\byear to date\b/.test(q)) { const p = P.fyYtd(asOf); return { period: p, note: p.label, explicit: true }; }
  const p = P.fyYtd(asOf);
  return { period: p, note: `${p.label} - no period given, so this fiscal year to date`, explicit: false };
}

function parseGroup(q: string, dataset: Dataset, used: Set<string>): string | undefined {
  const dims = DIMENSIONS[dataset] ?? [];
  const cue = "(?:by|per|across|for each|each|split by|broken down by|breakdown by|grouped by|wise|top\\s+\\d+|top|bottom\\s+\\d+|bottom|best|worst|highest|lowest|most|least|which|biggest|largest|smallest)";
  let best: { col: string; len: number } | undefined;
  for (const d of dims) {
    for (const s of d.synonyms) {
      if (used.has(s)) continue;
      const re = new RegExp(`\\b${cue}\\s+(?:the\\s+|our\\s+|\\d+\\s+)?${esc(s)}\\b|\\b${esc(s)}[- ]?wise\\b`);
      if (re.test(q) && (!best || s.length > best.len)) best = { col: d.column, len: s.length };
    }
  }
  if (best) return best.col;
  if (/\bwho\b/.test(q)) return dims.find((d) => d.synonyms.includes("who"))?.column;
  const t = dims.find((d) => d.column === "event_month" || d.column === "month");
  if (t && /\b(trend|monthly|month on month|month over month|over time|each month|per month|month wise|by month)\b/.test(q)) return t.column;
  return undefined;
}

function parseLimit(q: string): { limit?: number; asc?: boolean } {
  let m: RegExpMatchArray | null;
  if ((m = q.match(/\b(?:top|best|highest|largest|biggest|leading)\s+(\d+|[a-z]+)\b/)) && (NUM_WORDS[m[1]] || /^\d+$/.test(m[1]))) return { limit: NUM_WORDS[m[1]] ?? parseInt(m[1], 10) };
  if ((m = q.match(/\b(?:bottom|worst|lowest|smallest|least)\s+(\d+|[a-z]+)\b/)) && (NUM_WORDS[m[1]] || /^\d+$/.test(m[1]))) return { limit: NUM_WORDS[m[1]] ?? parseInt(m[1], 10), asc: true };
  if (/\b(top|best|highest|largest|biggest|most)\b/.test(q)) return { limit: 10 };
  if (/\b(bottom|worst|lowest|smallest|least|fewest)\b/.test(q)) return { limit: 10, asc: true };
  return {};
}

// ---------------------------------------------------------------- main
export function plan(db: Database, question: string, asOf: string): Plan | { error: string; suggestions: string[] } {
  const q = " " + question.toLowerCase().replace(/[’']/g, "'").replace(/[?!,;:()"]/g, " ").replace(/\s+/g, " ").trim() + " ";
  const interpretation: string[] = [];
  const wantCompare = /\b(vs|versus|compared|compare|comparison|yoy|year on year|year over year|growth|grow|grew|change|same period last year)\b/.test(q);
  // "this year vs last year": the comparison target is not the period being asked about.
  const qp = wantCompare ? q.replace(/\b(?:vs\.?|versus|compared (?:to|with)|than|against)\s+(?:the\s+)?(?:same period\s+)?(?:last|previous|prior)\s+(?:fy|year|financial year|fiscal year)\b/g, " ") : q;
  const entityDatasets = new Set<Dataset>();
  for (const e of entities(db)) {
    if (e.key.length >= 4 && !["customer", "account", "status", "order_status"].includes(e.column) && has(q, e.key)) entityDatasets.add(e.dataset);
  }
  const listIntent = /\b(list|show me all|show all|show me the|which (?:invoices|orders|tickets|deals|opportunities|employees|subscriptions)|details of|rows)\b/.test(q);
  const picked = pickMetric(q, entityDatasets);
  let metric = listIntent ? undefined : picked.metric;
  const phrase = listIntent ? undefined : picked.phrase;
  const hints = listIntent && picked.metric ? [picked.metric.dataset, ...datasetHints(q)] : datasetHints(q);
  let confidence: Plan["confidence"] = metric ? "high" : "low";

  if (!metric && !listIntent && hints.length) {
    metric = METRIC_BY_KEY[DEFAULT_METRIC[hints[0]]];
    confidence = "medium";
    interpretation.push(`No KPI named - using the default for ${hints[0]}: ${metric.label}.`);
  }
  const dataset: Dataset | undefined = metric?.dataset ?? hints[0];
  if (!dataset) {
    return { error: "I could not match that to a KPI or dataset.", suggestions: SUGGESTIONS.slice(0, 6) };
  }

  const usedWords = new Set<string>(phrase ? [phrase, ...phrase.split(" ")] : []);
  const { period, note, explicit } = parsePeriod(qp, asOf, metric);
  let groupBy = metric ? parseGroup(q, dataset, usedWords) : undefined;
  const trend = /\b(trend|monthly|month on month|month over month|over time|each month|per month|month wise|by month)\b/.test(q);
  // A position (headcount, MRR, AR) is trended by evaluating it at each month end, not by summing rows.
  const balanceTrend = metric?.kind === "balance" && (trend || groupBy === "event_month" || groupBy === "month");
  if (balanceTrend) groupBy = undefined;
  const { limit, asc } = parseLimit(q);

  // filters from data values mentioned in the question
  const filters: Filter[] = [];
  const consumed: [number, number][] = [];
  if (listIntent) {
    const STATUS: [RegExp, Dataset, Filter][] = [
      [/\boverdue\b/, "invoices", { column: "status", op: "eq", value: "Overdue" }],
      [/\b(unpaid|outstanding)\b/, "invoices", { column: "status", op: "in", value: ["Overdue", "Open"] }],
      [/\b(open|unresolved|pending)\b/, "tickets", { column: "is_open", op: "eq", value: 1 }],
      [/\b(open|active)\b/, "opportunities", { column: "is_open", op: "eq", value: 1 }],
      [/\b(churned|cancelled|canceled)\b/, "subscriptions", { column: "status", op: "eq", value: "Cancelled" }],
      [/\bactive\b/, "subscriptions", { column: "status", op: "eq", value: "Active" }],
      [/\b(cancelled|canceled)\b/, "sales", { column: "order_status", op: "eq", value: "Cancelled" }],
      [/\b(leavers|left|exited)\b/, "employees", { column: "exit_date", op: "not_null" }],
    ];
    for (const [re, ds, f] of STATUS) if (ds === dataset && re.test(q) && !filters.some((x) => x.column === f.column)) filters.push(f);
  }
  for (const e of entities(db)) {
    if (e.dataset !== dataset || e.key.length < 2) continue;
    if (listIntent && ["status", "order_status"].includes(e.column) && filters.some((x) => x.column === e.column || x.column === "is_open")) continue;
    if (SKIP_ENTITY_IN[e.column] && e.key.split(" ").length < 2) continue;
    if (phrase && phrase.includes(e.key)) continue;
    if (groupBy === e.column) continue;
    const re = new RegExp(`(^|[^a-z0-9])${esc(e.key)}([^a-z0-9]|$)`);
    const mm = re.exec(q);
    if (!mm) continue;
    const s = mm.index + mm[1].length, en = s + e.key.length;
    if (consumed.some(([a, b]) => s < b && en > a)) continue;
    if (filters.some((f) => f.column === e.column && f.value === e.value)) continue;
    consumed.push([s, en]);
    const existing = filters.find((f) => f.column === e.column);
    if (existing) {
      existing.op = "in";
      existing.value = [...(Array.isArray(existing.value) ? existing.value : [existing.value as string]), e.value];
    } else filters.push({ column: e.column, op: "eq", value: e.value });
  }

  let sql: string;
  let compare: P.Period | undefined;
  let list: Plan["list"];
  if (metric) {
    interpretation.unshift(`KPI: ${metric.label} (${metric.key}) - ${metric.description}`);
    if (groupBy) interpretation.push(`Grouped by ${DIMENSIONS[dataset].find((d) => d.column === groupBy)?.label ?? groupBy}${limit ? `, ${asc ? "bottom" : "top"} ${limit}` : ""}.`);
    interpretation.push(`Period: ${note}${metric.kind === "snapshot" ? "" : ` (${period.key === "all" ? "all dates" : `${period.start} to ${period.end}`})`}.`);
    if (balanceTrend) {
      sql = metricTrendSql(metric.key, period, asOf, filters);
      interpretation.push("Trended month by month: a position like this is evaluated at each month end, not summed.");
    } else if (wantCompare && !groupBy && metric.kind !== "snapshot" && period.key !== "all") {
      compare = P.priorYear(period);
      const a = metricSql(metric.key, period, asOf, filters);
      const b = metricSql(metric.key, compare, asOf, filters);
      sql = `SELECT\n  (${a.replace(/\n/g, "\n   ")}) AS current_period,\n  (${b.replace(/\n/g, "\n   ")}) AS same_period_last_year`;
      interpretation.push(`Compared with the same days last year (${compare.start} to ${compare.end}).`);
    } else {
      sql = metricSql(metric.key, period, asOf, filters, groupBy, { limit: groupBy ? (limit ?? (["event_month", "month", "fy", "fy_quarter"].includes(groupBy) ? undefined : 25)) : undefined, asc });
    }
  } else {
    const spec = LIST_COLUMNS[dataset]!;
    list = { dataset, ...spec };
    const parts = filters.map((f) => (f.op === "eq" ? `"${f.column}" = '${String(f.value).replace(/'/g, "''")}'` : `"${f.column}" IN (${(f.value as string[]).map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")})`));
    if (explicit && period.key !== "all") parts.unshift(`event_date BETWEEN '${period.start}' AND '${period.end}'`);
    sql = `SELECT ${spec.columns.join(", ")}\nFROM ${dataset}${parts.length ? `\nWHERE ${parts.join("\n  AND ")}` : ""}\nORDER BY ${spec.orderBy} ${asc ? "ASC" : "DESC"}\nLIMIT ${limit ?? 25}`;
    interpretation.push(`Listing ${dataset} rows${explicit ? `, ${note}` : ""}, sorted by ${spec.orderBy}.`);
    confidence = "medium";
  }
  for (const f of filters) interpretation.push(`Filter: ${f.column} ${f.op === "in" ? "in" : "="} ${Array.isArray(f.value) ? f.value.join(", ") : f.value}.`);

  return { metric, list, groupBy, period, periodNote: note, filters, limit, asc, compare, sql, interpretation, confidence };
}

export const SUGGESTIONS = [
  "What is our revenue this year vs last year?",
  "Top 5 customers by revenue",
  "Revenue by region last quarter",
  "Gross margin by product",
  "Monthly revenue trend",
  "Win rate by lead source",
  "What is our open pipeline?",
  "MRR by plan",
  "Logo churn last 6 months",
  "AR overdue by customer",
  "Opex vs budget by department",
  "Attrition by department",
  "Headcount by location",
  "Cost per lead by channel",
  "CAC this quarter",
  "SLA compliance by priority",
  "Average resolution time by category",
  "CSAT by agent",
  "List overdue invoices",
  "How many P1 tickets in October?",
];
