// Saved views: a dataset, a period, filters and either a row list or a grouped
// breakdown. Measures are metric keys, so a view's numbers always match Pulse.
// Adding a view is adding an object here - no SQL.

import type { Database } from "sql.js";
import { filterSql, grouped, type Dataset, type Domain, type Filter } from "./metrics";
import * as P from "./periods";
import { runQuery, type QueryResult } from "./warehouse";

type PeriodSpec =
  | { kind: "fy_ytd" } | { kind: "last_fy" } | { kind: "all" } | { kind: "mtd" }
  | { kind: "last_months"; n: number } | { kind: "next_months"; n: number } | { kind: "next_days"; n: number };

export interface ViewSpec {
  key: string;
  label: string;
  domain: Domain;
  kind: "list" | "breakdown";
  dataset: Dataset;
  period: PeriodSpec;
  dateColumn?: string; // which date the period applies to (lists only); default event_date
  filters?: Filter[];
  columns?: string[];
  orderBy?: string;
  asc?: boolean;
  groupBy?: string;
  measures?: string[];
  limit?: number;
  note?: string;
}

const SALES_COLS = ["order_date", "order_id", "customer", "segment", "region", "product", "sales_rep", "quantity", "revenue", "gross_profit", "order_status"];
const OPP_COLS = ["created_date", "opportunity_id", "account", "owner", "segment", "product", "stage", "probability", "amount", "expected_close_date", "lead_source"];
const SUB_COLS = ["subscription_id", "customer", "plan", "mrr", "billing_cycle", "start_date", "cancel_date", "status"];
const INV_COLS = ["invoice_no", "invoice_date", "due_date", "customer", "business_unit", "amount", "status", "days_overdue", "payment_date"];
const EMP_COLS = ["employee_id", "name", "department", "designation", "location", "hire_date", "exit_date", "exit_type", "tenure_years"];
const TCK_COLS = ["ticket_id", "created_date", "customer", "priority", "category", "channel", "assignee", "status", "resolution_hours", "csat"];

export const VIEWS: ViewSpec[] = [
  // ---- Sales
  { key: "rep_leaderboard_fy", label: "Sales rep leaderboard - this FY", domain: "Sales", kind: "breakdown", dataset: "sales", period: { kind: "fy_ytd" }, groupBy: "sales_rep", measures: ["revenue", "orders", "aov", "gross_margin_pct", "avg_discount_pct"] },
  { key: "top_customers_fy", label: "Top 25 customers by revenue - this FY", domain: "Sales", kind: "breakdown", dataset: "sales", period: { kind: "fy_ytd" }, groupBy: "customer", measures: ["revenue", "orders", "gross_margin_pct"], limit: 25 },
  { key: "revenue_by_month_fy", label: "Revenue by month - this FY", domain: "Sales", kind: "breakdown", dataset: "sales", period: { kind: "fy_ytd" }, groupBy: "event_month", measures: ["revenue", "orders", "gross_profit", "gross_margin_pct"] },
  { key: "revenue_by_product_fy", label: "Revenue and margin by product - this FY", domain: "Sales", kind: "breakdown", dataset: "sales", period: { kind: "fy_ytd" }, groupBy: "product", measures: ["revenue", "units_sold", "gross_margin_pct", "avg_discount_pct"] },
  { key: "revenue_by_region_fy", label: "Revenue by region - this FY", domain: "Sales", kind: "breakdown", dataset: "sales", period: { kind: "fy_ytd" }, groupBy: "region", measures: ["revenue", "orders", "active_customers", "aov"] },
  { key: "large_orders_3m", label: "Orders above ₹10 L - last 3 months", domain: "Sales", kind: "list", dataset: "sales", period: { kind: "last_months", n: 3 }, filters: [{ column: "revenue", op: "gte", value: 1000000 }], columns: SALES_COLS, orderBy: "revenue" },
  { key: "cancelled_orders_3m", label: "Cancelled and returned orders - last 3 months", domain: "Sales", kind: "list", dataset: "sales", period: { kind: "last_months", n: 3 }, filters: [{ column: "order_status", op: "in", value: ["Cancelled", "Returned"] }], columns: SALES_COLS, orderBy: "revenue" },
  { key: "deals_closing_30d", label: "Open deals expected to close - next 30 days", domain: "Sales", kind: "list", dataset: "opportunities", period: { kind: "next_days", n: 30 }, dateColumn: "expected_close_date", filters: [{ column: "is_open", op: "eq", value: 1 }], columns: OPP_COLS, orderBy: "amount" },
  { key: "deals_overdue_close", label: "Open deals past their expected close date", domain: "Sales", kind: "list", dataset: "opportunities", period: { kind: "all" }, filters: [{ column: "is_open", op: "eq", value: 1 }, { column: "expected_close_date", op: "lte", value: "{asof}" }], columns: OPP_COLS, orderBy: "amount",
    note: "Still open after the date the rep said it would close. Either the forecast is stale or the deal is." },
  { key: "pipeline_by_stage", label: "Open pipeline by stage", domain: "Sales", kind: "breakdown", dataset: "opportunities", period: { kind: "all" }, groupBy: "stage", filters: [{ column: "is_open", op: "eq", value: 1 }], measures: ["open_opps", "pipeline_value", "weighted_pipeline"] },
  { key: "win_rate_by_source_fy", label: "Win rate by lead source - this FY", domain: "Sales", kind: "breakdown", dataset: "opportunities", period: { kind: "fy_ytd" }, groupBy: "lead_source", measures: ["deals_won", "won_value", "win_rate_pct", "sales_cycle_days"] },
  { key: "loss_reasons_fy", label: "Why deals were lost - this FY", domain: "Sales", kind: "breakdown", dataset: "opportunities", period: { kind: "fy_ytd" }, groupBy: "loss_reason", filters: [{ column: "stage", op: "eq", value: "Closed Lost" }], measures: ["opps_created"] },

  // ---- Customer success
  { key: "mrr_by_plan", label: "MRR by plan - today", domain: "Customer Success", kind: "breakdown", dataset: "subscriptions", period: { kind: "fy_ytd" }, groupBy: "plan", measures: ["mrr", "active_subscriptions", "arpa", "logo_churn_pct"] },
  { key: "mrr_movement_by_month", label: "MRR movement by month - this FY", domain: "Customer Success", kind: "breakdown", dataset: "subscriptions", period: { kind: "fy_ytd" }, groupBy: "event_month", measures: ["new_subscriptions", "new_mrr"] },
  { key: "churned_6m", label: "Subscriptions cancelled - last 6 months", domain: "Customer Success", kind: "list", dataset: "subscriptions", period: { kind: "last_months", n: 6 }, dateColumn: "cancel_date", columns: SUB_COLS, orderBy: "mrr" },
  { key: "top_subscribers", label: "Largest active subscriptions", domain: "Customer Success", kind: "list", dataset: "subscriptions", period: { kind: "all" }, filters: [{ column: "status", op: "eq", value: "Active" }], columns: SUB_COLS, orderBy: "mrr", limit: 50 },

  // ---- Finance
  { key: "overdue_invoices", label: "Overdue invoices - collect these", domain: "Finance", kind: "list", dataset: "invoices", period: { kind: "all" }, filters: [{ column: "status", op: "eq", value: "Overdue" }], columns: INV_COLS, orderBy: "amount" },
  { key: "top_debtors", label: "Top debtors - AR outstanding today", domain: "Finance", kind: "breakdown", dataset: "invoices", period: { kind: "fy_ytd" }, groupBy: "customer", measures: ["ar_outstanding", "ar_overdue"], limit: 25 },
  { key: "collections_by_month", label: "Invoiced vs collected by month - this FY", domain: "Finance", kind: "breakdown", dataset: "invoices", period: { kind: "fy_ytd" }, groupBy: "event_month", measures: ["invoiced"] },
  { key: "opex_by_department_fy", label: "Opex vs budget by department - this FY", domain: "Finance", kind: "breakdown", dataset: "opex", period: { kind: "fy_ytd" }, groupBy: "department", measures: ["opex_actual", "opex_budget", "opex_variance_pct", "payroll_cost"] },
  { key: "opex_by_category_fy", label: "Opex vs budget by cost category - this FY", domain: "Finance", kind: "breakdown", dataset: "opex", period: { kind: "fy_ytd" }, groupBy: "cost_category", measures: ["opex_actual", "opex_budget", "opex_variance_pct"] },
  { key: "opex_by_month_fy", label: "Opex by month - this FY", domain: "Finance", kind: "breakdown", dataset: "opex", period: { kind: "fy_ytd" }, groupBy: "month", measures: ["opex_actual", "opex_budget", "opex_variance_pct"] },

  // ---- People
  { key: "headcount_by_department", label: "Headcount, hiring and attrition by department - this FY", domain: "People", kind: "breakdown", dataset: "employees", period: { kind: "fy_ytd" }, groupBy: "department", measures: ["headcount", "hires", "exits", "attrition_pct", "avg_tenure_years"] },
  { key: "headcount_by_location", label: "Headcount by location", domain: "People", kind: "breakdown", dataset: "employees", period: { kind: "fy_ytd" }, groupBy: "location", measures: ["headcount", "women_pct", "avg_ctc"] },
  { key: "leavers_6m", label: "Leavers - last 6 months", domain: "People", kind: "list", dataset: "employees", period: { kind: "last_months", n: 6 }, dateColumn: "exit_date", columns: EMP_COLS, orderBy: "exit_date" },
  { key: "joiners_3m", label: "New joiners - last 3 months", domain: "People", kind: "list", dataset: "employees", period: { kind: "last_months", n: 3 }, dateColumn: "hire_date", columns: EMP_COLS, orderBy: "hire_date" },

  // ---- Marketing
  { key: "channel_performance_fy", label: "Channel performance - this FY", domain: "Marketing", kind: "breakdown", dataset: "campaigns", period: { kind: "fy_ytd" }, groupBy: "channel", measures: ["marketing_spend", "mqls", "cpl", "ctr_pct", "mql_to_sql_pct"] },
  { key: "campaign_leaderboard_fy", label: "Campaign leaderboard - this FY", domain: "Marketing", kind: "breakdown", dataset: "campaigns", period: { kind: "fy_ytd" }, groupBy: "campaign", measures: ["marketing_spend", "mqls", "sqls", "cpl"], orderBy: "sqls" },
  { key: "marketing_by_month_fy", label: "Spend and leads by month - this FY", domain: "Marketing", kind: "breakdown", dataset: "campaigns", period: { kind: "fy_ytd" }, groupBy: "event_month", measures: ["marketing_spend", "mqls", "cpl"] },

  // ---- Support
  { key: "tickets_by_category_fy", label: "Tickets by category - this FY", domain: "Support", kind: "breakdown", dataset: "tickets", period: { kind: "fy_ytd" }, groupBy: "category", measures: ["tickets_created", "avg_resolution_hours", "sla_compliance_pct", "csat_avg"] },
  { key: "agent_scorecard_fy", label: "Support agent scorecard - this FY", domain: "Support", kind: "breakdown", dataset: "tickets", period: { kind: "fy_ytd" }, groupBy: "assignee", measures: ["tickets_created", "avg_resolution_hours", "sla_compliance_pct", "csat_avg"] },
  { key: "sla_by_priority_fy", label: "SLA compliance by priority - this FY", domain: "Support", kind: "breakdown", dataset: "tickets", period: { kind: "fy_ytd" }, groupBy: "priority", measures: ["tickets_created", "first_response_mins", "avg_resolution_hours", "sla_compliance_pct"], orderBy: "tickets_created" },
  { key: "open_tickets", label: "Open tickets - oldest first", domain: "Support", kind: "list", dataset: "tickets", period: { kind: "all" }, filters: [{ column: "is_open", op: "eq", value: 1 }], columns: TCK_COLS, orderBy: "created_date", asc: true },
];

export function resolveViewPeriod(p: PeriodSpec, asOf: string): P.Period {
  switch (p.kind) {
    case "fy_ytd": return P.fyYtd(asOf);
    case "last_fy": return P.fyFull(asOf, -1);
    case "all": return P.allTime();
    case "mtd": return P.mtd(asOf);
    case "last_months": return P.lastMonths(asOf, p.n);
    case "next_months": return P.nextMonths(asOf, p.n);
    case "next_days": return P.nextDays(asOf, p.n);
  }
}

const withAsOf = (filters: Filter[] = [], asOf: string): Filter[] =>
  filters.map((f) => (f.value === "{asof}" ? { ...f, value: asOf } : f));

export interface ViewResult { period: P.Period; result: QueryResult; total: number; sql: string }

export function runView(db: Database, v: ViewSpec, asOf: string, limit = 500): ViewResult {
  const period = resolveViewPeriod(v.period, asOf);
  const filters = withAsOf(v.filters, asOf);
  if (v.kind === "breakdown") {
    const result = grouped(db, v.dataset, v.groupBy!, v.measures!, period, asOf, filters, { orderBy: v.orderBy, limit: v.limit });
    return { period, result, total: result.rows.length, sql: "" };
  }
  const parts = filterSql(filters);
  if (period.key !== "all") parts.unshift(`"${v.dateColumn ?? "event_date"}" BETWEEN '${period.start}' AND '${period.end}'`);
  const where = parts.length ? `WHERE ${parts.join(" AND ")}` : "";
  const cols = (v.columns ?? ["*"]).map((c) => `"${c}"`).join(", ");
  const order = v.orderBy ? `ORDER BY "${v.orderBy}" ${v.asc ? "ASC" : "DESC"}` : "";
  const total = Number(runQuery(db, `SELECT COUNT(*) FROM ${v.dataset} ${where}`).rows[0][0]);
  const sql = `SELECT ${cols}\nFROM ${v.dataset}\n${where}\n${order}\nLIMIT ${Math.min(limit, v.limit ?? limit)}`;
  return { period, result: runQuery(db, sql), total, sql };
}
