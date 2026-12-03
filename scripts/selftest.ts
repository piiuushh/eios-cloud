// npm test - offline checks that print the values they compare.
// A check that only says PASS/FAIL cannot be diagnosed; every line here shows
// the numbers on both sides.

import { getWarehouse, runQuery, scalar } from "../lib/warehouse.ts";
import { METRICS, METRIC_BY_KEY, grouped, metricSql, metricValue } from "../lib/metrics.ts";
import { fyYtd, fyFull, priorYear, qtd, lastMonths, fyLabel, fyQuarter } from "../lib/periods.ts";
import { plan, SUGGESTIONS } from "../lib/nl2sql.ts";
import { validateReadOnly } from "../lib/sqlguard.ts";
import { VIEWS, runView } from "../lib/views.ts";
import { describe } from "../lib/answer.ts";
import { compilePlan } from "../lib/planner.ts";

let pass = 0, fail = 0;
const near = (a: number | null, b: number | null, tol = 0.5) => a !== null && b !== null && Math.abs(a - b) <= tol;
function check(name: string, ok: boolean, detail: string) {
  if (ok) pass++; else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ->  ${detail}`);
}

const w = await getWarehouse();
const { db, asOf } = w;
const ytd = fyYtd(asOf);

console.log(`\n== Load (${w.buildMs} ms)`);
for (const s of w.sources) {
  check(`source ${s.id} loaded`, !s.error && s.quality.rowsLoaded > 0, `${s.quality.rowsRead} read, ${s.quality.rowsLoaded} loaded${s.error ? `, error ${s.error}` : ""}`);
}
const q = (id: string) => w.sources.find((s) => s.id === id)!.quality;
check("excel spacer rows dropped", q("excel-sales").blankRowsDropped === 2, `${q("excel-sales").blankRowsDropped} blank rows`);
check("excel text amounts parsed", q("excel-sales").moneyTextParsed > 50, `${q("excel-sales").moneyTextParsed} cells`);
check("excel text dates parsed", q("excel-sales").datesFromText > 50, `${q("excel-sales").datesFromText} cells`);
check("opex unpivoted wide -> long", q("excel-opex").unpivotedCells === q("excel-opex").rowsLoaded * 2, `${q("excel-opex").unpivotedCells} cells -> ${q("excel-opex").rowsLoaded} rows`);
check("service-desk emails mapped to names", q("azure-servicedesk").unknownNames.length === 0, `unknown: [${q("azure-servicedesk").unknownNames.join(", ")}]`);
check("CRM owner names all on the roster", q("s3-crm").unknownNames.length === 0, `unknown: [${q("s3-crm").unknownNames.join(", ")}]`);
check("excel rep names all on the roster", q("excel-sales").unknownNames.length === 0, `unknown: [${q("excel-sales").unknownNames.join(", ")}]`);
const nullDates = scalar(db, "SELECT COUNT(*) FROM sales WHERE order_date IS NULL") ?? -1;
check("every sales row has a parsed date", nullDates === 0, `${nullDates} null order_date`);
const upperCust = scalar(db, "SELECT COUNT(*) FROM invoices WHERE customer = UPPER(customer)") ?? -1;
check("ERP upper-case customers restored", upperCust === 0, `${upperCust} still upper-case`);
const orphanInv = scalar(db, "SELECT COUNT(*) FROM invoices i LEFT JOIN customers c ON c.customer = i.customer WHERE c.customer IS NULL") ?? -1;
check("invoices join to the customer dimension", orphanInv === 0, `${orphanInv} orphan invoices`);
const invVsSales = scalar(db, "SELECT COUNT(*) FROM invoices i JOIN sales s ON s.order_id = i.sales_order_id WHERE s.customer <> i.customer") ?? -1;
check("invoice customer = its order's customer", invVsSales === 0, `${invVsSales} mismatches`);

console.log("\n== Periods");
check("FY label", fyLabel("2026-04-01") === "FY27" && fyLabel("2026-03-31") === "FY26", `${fyLabel("2026-04-01")}, ${fyLabel("2026-03-31")}`);
check("FY quarter", fyQuarter("2026-12-02") === "FY27 Q3" && fyQuarter("2026-04-01") === "FY27 Q1", `${fyQuarter("2026-12-02")}, ${fyQuarter("2026-04-01")}`);
check("YTD ends the day before the snapshot", ytd.end === "2026-12-02", `${ytd.start}..${ytd.end}`);
const ly = priorYear(ytd);
check("prior year covers the same days", ly.start === "2025-04-01" && ly.end === "2025-12-02", `${ly.start}..${ly.end}`);
check("leap day clamps", priorYear({ key: "x", label: "", start: "2024-02-29", end: "2024-02-29" }).start === "2023-02-28", priorYear({ key: "x", label: "", start: "2024-02-29", end: "2024-02-29" }).start);
check("QTD starts at fiscal quarter start", qtd(asOf).start === "2026-10-01", qtd(asOf).start);
check("last 3 complete months excludes current month", lastMonths(asOf, 3).end === "2026-11-30" && lastMonths(asOf, 3).start === "2026-09-01", `${lastMonths(asOf, 3).start}..${lastMonths(asOf, 3).end}`);

console.log("\n== Metric reconciliation");
const rev = metricValue(db, "revenue", ytd, asOf);
const byRegion = grouped(db, "sales", "region", ["revenue"], ytd, asOf).rows.reduce((s, r) => s + (r[1] as number), 0);
check("revenue = sum of revenue by region", near(rev, byRegion), `${rev} vs ${byRegion}`);
const byMonth = grouped(db, "sales", "event_month", ["revenue"], ytd, asOf).rows.reduce((s, r) => s + (r[1] as number), 0);
check("revenue = sum of revenue by month", near(rev, byMonth), `${rev} vs ${byMonth}`);
const gp = metricValue(db, "gross_profit", ytd, asOf)!, gm = metricValue(db, "gross_margin_pct", ytd, asOf)!;
check("gross margin = gross profit / revenue", near(gm, (100 * gp) / rev!, 0.01), `${gm.toFixed(3)}% vs ${((100 * gp) / rev!).toFixed(3)}%`);
const mrr = metricValue(db, "mrr", ytd, asOf)!, arr = metricValue(db, "arr", ytd, asOf)!;
check("ARR = 12 x MRR", near(arr, mrr * 12), `${arr} vs ${mrr * 12}`);
const hc = metricValue(db, "headcount", ytd, asOf);
const hcActive = scalar(db, "SELECT SUM(is_active) FROM employees");
check("headcount at YTD end = roster active flag", hc === hcActive, `${hc} vs ${hcActive}`);
const hcByDept = grouped(db, "employees", "department", ["headcount"], ytd, asOf).rows.reduce((s, r) => s + (r[1] as number), 0);
check("headcount = sum by department", hc === hcByDept, `${hc} vs ${hcByDept}`);
const arNow = metricValue(db, "ar_outstanding", ytd, asOf);
const arStatus = scalar(db, `SELECT SUM(amount) FROM invoices WHERE status IN ('Open','Overdue') AND invoice_date <= '${ytd.end}'`);
check("AR outstanding = unpaid invoices", near(arNow, arStatus, 1), `${arNow} vs ${arStatus}`);
const opexYtd = metricValue(db, "opex_actual", ytd, asOf), opexLy = metricValue(db, "opex_actual", ly, asOf);
const monthsThis = scalar(db, `SELECT COUNT(DISTINCT month) FROM opex WHERE event_date BETWEEN '${ytd.start}' AND '${ytd.end}' AND actual IS NOT NULL`);
const monthsLy = scalar(db, `SELECT COUNT(DISTINCT month) FROM opex WHERE event_date BETWEEN '${ly.start}' AND '${ly.end}' AND actual IS NOT NULL`);
check("opex YTD and prior compare the same closed months", monthsThis === monthsLy, `${monthsThis} vs ${monthsLy} months (₹${opexYtd} vs ₹${opexLy})`);
const persist = metricValue(db, "win_rate_pct", fyFull(asOf, -1), asOf)!;
check("win rate is a percentage", persist > 0 && persist < 100, `${persist.toFixed(1)}%`);
let allRun = true; const broken: string[] = [];
for (const m of METRICS) { try { metricValue(db, m.key, ytd, asOf); } catch (e) { allRun = false; broken.push(`${m.key}: ${(e as Error).message}`); } }
check(`all ${METRICS.length} KPIs compile and run`, allRun, broken.join("; ") || "ok");

console.log("\n== Views");
let viewsOk = true; const vbad: string[] = [];
for (const v of VIEWS) { try { const r = runView(db, v, asOf); if (!r.result.rows.length) vbad.push(`${v.key}: empty`); } catch (e) { viewsOk = false; vbad.push(`${v.key}: ${(e as Error).message}`); } }
check(`all ${VIEWS.length} saved views run and return rows`, viewsOk && vbad.length === 0, vbad.join("; ") || "ok");

console.log("\n== SQL guard");
for (const [sql, ok] of [
  ["SELECT 1", true], ["with x as (select 1) select * from x", true], ["  ```sql\nSELECT * FROM sales\n```", true],
  ["DELETE FROM sales", false], ["SELECT 1; DROP TABLE sales", true /* first statement only */], ["DROP TABLE sales", false],
  ["UPDATE sales SET revenue = 0", false], ["ATTACH DATABASE 'x' AS y", false], ["PRAGMA query_only = 0", false],
  ["SELECT * FROM sales WHERE customer = 'DROP TABLE'", true], ["select load_extension('x')", false],
] as [string, boolean][]) {
  const r = validateReadOnly(sql);
  check(`guard ${ok ? "allows" : "blocks"}: ${sql.replace(/\n/g, " ").slice(0, 46)}`, r.ok === ok, r.ok ? `ok -> ${r.sql.slice(0, 40)}` : r.error);
}
let writeBlocked = false;
try { runQuery(db, "DELETE FROM sales"); } catch { writeBlocked = true; }
check("connection itself refuses writes (query_only)", writeBlocked, writeBlocked ? "DELETE raised" : "DELETE succeeded!");

console.log("\n== Built-in English -> SQL");
for (const question of SUGGESTIONS) {
  const p = plan(db, question, asOf);
  if ("error" in p) { check(`plan: ${question}`, false, p.error); continue; }
  try {
    const r = runQuery(db, p.sql);
    check(`plan: ${question}`, r.rows.length > 0, `${p.metric?.key ?? "list:" + p.list?.dataset} ${p.groupBy ? "by " + p.groupBy : ""} | ${describe(r.columns, r.rows, { metricKey: p.metric?.key }).slice(0, 90)}`);
  } catch (e) { check(`plan: ${question}`, false, (e as Error).message); }
}
const pin: [string, (p: ReturnType<typeof plan>) => boolean, string][] = [
  ["revenue this year vs last year", (p) => !("error" in p) && p.period.key === "fy_ytd" && !!p.compare, "fy_ytd + compare"],
  ["churn rate fy26", (p) => !("error" in p) && p.metric?.key === "logo_churn_pct" && p.period.start === "2025-04-01", "logo_churn_pct, FY26"],
  ["how much did we spend on linkedin", (p) => !("error" in p) && p.metric?.key === "marketing_spend" && p.filters.some((f) => f.value === "LinkedIn"), "marketing_spend + LinkedIn"],
  ["headcount trend", (p) => !("error" in p) && /WITH RECURSIVE/.test(p.sql), "month-end trend SQL"],
  ["list overdue invoices", (p) => !("error" in p) && !!p.list && p.filters.some((f) => f.value === "Overdue"), "row list, status Overdue"],
  ["what's the weather", (p) => "error" in p, "refuses"],
];
for (const [question, ok, expect] of pin) {
  const p = plan(db, question, asOf);
  check(`pinned: ${question}`, ok(p), `expected ${expect}; got ${"error" in p ? "error" : `${p.metric?.key ?? "list"} ${p.period.start}..${p.period.end}`}`);
}
const nlRev = plan(db, "revenue this year", asOf);
if (!("error" in nlRev)) {
  const v = runQuery(db, nlRev.sql).rows[0][0] as number;
  check("assistant number == Pulse number", near(v, rev), `${v} vs ${rev}`);
}
check("metric SQL is inspectable", metricSql("revenue", ytd, asOf).includes("event_date"), metricSql("revenue", ytd, asOf).split("\n")[0]);

console.log("\n== Ollama plan compiler (no model needed)");
const base = { kind: "kpi", metrics: [] as string[], group_by: "none", period: "this_fiscal_year", compare_last_year: false, filters: [] as { dimension: string; value: string }[], sort: "desc", limit: 0, list_table: "none", require_all: false };
const runPlan = (p: object) => { const c = compilePlan(db, { ...base, ...p }, asOf); if ("error" in c) return { c, r: null }; return { c, r: runQuery(db, c.sql) }; };
{
  const { r } = runPlan({ metrics: ["revenue"] });
  check("plan: revenue this FY == Pulse revenue", !!r && near(r.rows[0][0] as number, rev), `${r?.rows[0][0]} vs ${rev}`);
}
{
  const { r } = runPlan({ metrics: ["tickets_created", "revenue"], group_by: "customer", limit: 5 });
  const top = r?.rows[0];
  const tk = top ? scalar(db, `SELECT COUNT(*) FROM tickets WHERE customer = ? AND event_date BETWEEN '${ytd.start}' AND '${ytd.end}'`, [top[0] as string]) : null;
  const rv = top ? metricValue(db, "revenue", ytd, asOf, [{ column: "customer", op: "eq", value: top[0] as string }]) : null;
  check("plan: cross-table join has no fan-out", !!top && top[1] === tk && near(top[2] as number ?? 0, rv ?? 0), `${top?.[0]}: tickets ${top?.[1]} vs ${tk}, revenue ${top?.[2]} vs ${rv}`);
}
{
  const { r } = runPlan({ metrics: ["ar_overdue", "ticket_backlog"], group_by: "customer", require_all: true });
  check("plan: require_all keeps only rows with every KPI", !!r && r.rows.every((x) => (x[1] as number) > 0 && (x[2] as number) > 0), `${r?.rows.length} rows, all non-zero`);
}
{
  const { r } = runPlan({ metrics: ["headcount", "hires"], group_by: "month" });
  const last = r?.rows[r.rows.length - 1];
  check("plan: balance + flow trend by month", !!r && r.rows.length >= 8 && last?.[1] === hc, `${r?.rows.length} months, last headcount ${last?.[1]} vs ${hc}`);
}
{
  const { r } = runPlan({ metrics: ["deals_won"], filters: [{ dimension: "lead_source", value: "linkedin" }] });
  const direct = scalar(db, `SELECT COUNT(*) FROM opportunities WHERE is_won = 1 AND lead_source = 'LinkedIn' AND closed_date BETWEEN '${ytd.start}' AND '${ytd.end}'`);
  check("plan: filter value matched case-insensitively", r?.rows[0][0] === direct, `${r?.rows[0][0]} vs ${direct}`);
}
{
  const { c, r } = runPlan({ metrics: ["revenue"], period: "this_quarter", compare_last_year: true });
  check("plan: compare uses the same days last year", !!r && r.columns.join() === "current_period,same_period_last_year" && !("error" in c) && c.sql.includes("2025-10-01"), r?.columns.join() ?? "");
}
{
  const { r } = runPlan({ kind: "list_rows", list_table: "invoices", period: "all_time", filters: [{ dimension: "status", value: "overdue" }], limit: 10 });
  check("plan: list rows with a status filter", !!r && r.rows.length === 10 && r.rows.every((x) => x[5] === "Overdue"), `${r?.rows.length} rows`);
}
{
  const c = compilePlan(db, { ...base, kind: "custom" }, asOf);
  check("plan: 'custom' hands over to free-form SQL", "error" in c && c.error === "custom", JSON.stringify(c).slice(0, 60));
}
void METRIC_BY_KEY;

console.log(`\n${pass}/${pass + fail} checks passed${fail ? ` - ${fail} FAILED` : " - ALL GOOD"}`);
process.exit(fail ? 1 : 0);
