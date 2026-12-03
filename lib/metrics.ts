// The semantic layer: one official definition per KPI.
//
// Every surface - Pulse, Views, Pivot, Explorer and both assistant engines -
// resolves *metric keys*, never its own expression. Changing what "attrition"
// means is a one-line edit here and every screen follows, which is what stops
// two screens quoting two different numbers for the same thing.
//
// Three kinds of metric, because companies measure three kinds of thing:
//   flow      activity inside the period, filtered on the row's event date
//             (revenue booked, tickets created, hires)
//   balance   a position at the period end, computed from start/end dates on
//             every row (headcount, MRR, AR outstanding). Uses {start}/{end}.
//   snapshot  the state right now, regardless of period (open pipeline, backlog)

import type { Database } from "sql.js";
import type { Period } from "./periods";
import { runQuery, type QueryResult } from "./warehouse";

export type Dataset = "sales" | "opportunities" | "subscriptions" | "invoices" | "opex" | "employees" | "campaigns" | "tickets" | "customers";
export type Domain = "Sales" | "Finance" | "Customer Success" | "People" | "Marketing" | "Support";
export type Format = "money" | "int" | "pct" | "num" | "days" | "hours";

export interface Metric {
  key: string;
  label: string;
  domain: Domain;
  dataset: Dataset;
  kind: "flow" | "balance" | "snapshot";
  expr: string;
  format: Format;
  better: "up" | "down";
  description: string;
  synonyms: string[];
}

// ---------------------------------------------------------------- shared fragments
const VALID = "order_status NOT IN ('Cancelled','Returned')";
const REV = `SUM(CASE WHEN ${VALID} THEN revenue ELSE 0 END)`;
const ORDERS = `SUM(CASE WHEN ${VALID} THEN 1 ELSE 0 END)`;
const ACTIVE_EMP = (at: string) => `hire_date <= ${at} AND (exit_date IS NULL OR exit_date > ${at})`;
const ACTIVE_SUB = (at: string) => `start_date <= ${at} AND (cancel_date IS NULL OR cancel_date > ${at})`;
const DAYS = "(julianday({end}) - julianday({start}) + 1)";
const CLOSED_IN = "closed_date BETWEEN {start} AND {end}";
const AR_AT = (at: string) => `invoice_date <= ${at} AND (payment_date IS NULL OR payment_date > ${at})`;

const m = (key: string, label: string, domain: Domain, dataset: Dataset, kind: Metric["kind"], expr: string, format: Format, description: string, synonyms: string[], better: "up" | "down" = "up"): Metric =>
  ({ key, label, domain, dataset, kind, expr, format, better, description, synonyms });

export const METRICS: Metric[] = [
  // ---------------------------------------------------------------- Sales: orders (Excel)
  m("revenue", "Revenue", "Sales", "sales", "flow", REV, "money", "Net order value excluding cancelled and returned orders.", ["revenue", "sales", "sold", "sell", "net sales", "turnover", "topline", "top line", "income", "billing", "business"]),
  m("orders", "Orders", "Sales", "sales", "flow", ORDERS, "int", "Orders excluding cancelled and returned.", ["orders", "order count", "number of orders", "how many orders", "deals booked", "sales count"]),
  m("aov", "Avg order value", "Sales", "sales", "flow", `${REV} / NULLIF(${ORDERS}, 0)`, "money", "Revenue per valid order.", ["aov", "average order value", "avg order value", "average order", "order size", "ticket size", "basket size"]),
  m("gross_profit", "Gross profit", "Sales", "sales", "flow", `SUM(CASE WHEN ${VALID} THEN gross_profit ELSE 0 END)`, "money", "Revenue minus cost of goods sold.", ["gross profit", "profit", "gp", "contribution"]),
  m("gross_margin_pct", "Gross margin", "Sales", "sales", "flow", `100.0 * SUM(CASE WHEN ${VALID} THEN gross_profit ELSE 0 END) / NULLIF(${REV}, 0)`, "pct", "Gross profit as a share of revenue.", ["gross margin", "margin", "gm", "profit margin", "margin percentage"]),
  m("units_sold", "Units sold", "Sales", "sales", "flow", `SUM(CASE WHEN ${VALID} THEN quantity ELSE 0 END)`, "int", "Units shipped on valid orders.", ["units", "units sold", "quantity", "volume", "devices sold"]),
  m("avg_discount_pct", "Avg discount", "Sales", "sales", "flow", `AVG(CASE WHEN ${VALID} THEN discount_pct END)`, "pct", "Average discount given on valid orders.", ["discount", "average discount", "avg discount", "discounting"], "down"),
  m("cancellation_rate_pct", "Cancellation rate", "Sales", "sales", "flow", "100.0 * SUM(CASE WHEN order_status = 'Cancelled' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)", "pct", "Share of orders cancelled.", ["cancellation", "cancellation rate", "cancelled orders", "cancellations"], "down"),
  m("active_customers", "Buying customers", "Sales", "sales", "flow", `COUNT(DISTINCT CASE WHEN ${VALID} THEN customer END)`, "int", "Distinct customers with at least one valid order.", ["active customers", "buying customers", "customers who bought", "unique customers", "customer count"]),
  m("new_customers", "New customers", "Sales", "customers", "balance", "SUM(CASE WHEN first_order_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "Customers whose first ever order falls in the period.", ["new customers", "new logos", "customers acquired", "first time customers", "acquisitions"]),

  // ---------------------------------------------------------------- Sales: CRM (AWS S3)
  m("opps_created", "Opportunities created", "Sales", "opportunities", "flow", "COUNT(*)", "int", "New opportunities opened in the CRM.", ["opportunities", "opportunities created", "new opportunities", "opps", "deals created", "leads created", "new deals"]),
  m("pipeline_value", "Open pipeline", "Sales", "opportunities", "snapshot", "SUM(CASE WHEN is_open = 1 THEN amount ELSE 0 END)", "money", "Amount on every opportunity still open today.", ["pipeline", "open pipeline", "pipeline value", "sales pipeline", "open deals value"]),
  m("weighted_pipeline", "Weighted pipeline", "Sales", "opportunities", "snapshot", "SUM(CASE WHEN is_open = 1 THEN amount * COALESCE(probability, 0) / 100.0 ELSE 0 END)", "money", "Open amount x stage probability. Unscored deals count as zero.", ["weighted pipeline", "forecast", "sales forecast", "expected pipeline", "probable revenue"]),
  m("open_opps", "Open opportunities", "Sales", "opportunities", "snapshot", "SUM(is_open)", "int", "Opportunities not yet closed.", ["open opportunities", "open deals", "active deals", "deals in pipeline"]),
  m("deals_won", "Deals won", "Sales", "opportunities", "balance", `SUM(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN 1 ELSE 0 END)`, "int", "Opportunities closed-won in the period.", ["deals won", "won deals", "wins", "closed won", "deals closed"]),
  m("won_value", "Closed-won value", "Sales", "opportunities", "balance", `SUM(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN amount ELSE 0 END)`, "money", "Amount on opportunities closed-won in the period.", ["won value", "closed won value", "bookings", "won amount", "value won"]),
  m("win_rate_pct", "Win rate", "Sales", "opportunities", "balance", `100.0 * SUM(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN is_open = 0 AND ${CLOSED_IN} THEN 1 ELSE 0 END), 0)`, "pct", "Won / all closed in the period.", ["win rate", "close rate", "conversion rate", "hit rate", "success rate", "deal conversion", "conversion"]),
  m("avg_deal_size", "Avg deal size", "Sales", "opportunities", "balance", `SUM(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN amount END) / NULLIF(SUM(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN 1 ELSE 0 END), 0)`, "money", "Average amount of deals won in the period.", ["deal size", "average deal size", "avg deal size", "average deal", "acv"]),
  m("sales_cycle_days", "Sales cycle", "Sales", "opportunities", "balance", `AVG(CASE WHEN is_won = 1 AND ${CLOSED_IN} THEN cycle_days END)`, "days", "Average days from creation to close-won.", ["sales cycle", "cycle time", "days to close", "time to close", "sales cycle length"], "down"),

  // ---------------------------------------------------------------- Customer success: subscriptions (AWS S3)
  m("mrr", "MRR", "Customer Success", "subscriptions", "balance", `SUM(CASE WHEN ${ACTIVE_SUB("{end}")} THEN mrr ELSE 0 END)`, "money", "Monthly recurring revenue from subscriptions active at period end.", ["mrr", "monthly recurring revenue", "recurring revenue", "subscription revenue"]),
  m("arr", "ARR", "Customer Success", "subscriptions", "balance", `12 * SUM(CASE WHEN ${ACTIVE_SUB("{end}")} THEN mrr ELSE 0 END)`, "money", "MRR x 12.", ["arr", "annual recurring revenue", "annualised revenue", "run rate"]),
  m("active_subscriptions", "Active subscriptions", "Customer Success", "subscriptions", "balance", `SUM(CASE WHEN ${ACTIVE_SUB("{end}")} THEN 1 ELSE 0 END)`, "int", "Subscriptions live at period end.", ["active subscriptions", "subscribers", "active subscribers", "subscriptions", "paying customers", "live accounts"]),
  m("new_mrr", "New MRR", "Customer Success", "subscriptions", "balance", "SUM(CASE WHEN start_date BETWEEN {start} AND {end} THEN mrr ELSE 0 END)", "money", "MRR from subscriptions started in the period.", ["new mrr", "new recurring revenue", "mrr added"]),
  m("new_subscriptions", "New subscriptions", "Customer Success", "subscriptions", "balance", "SUM(CASE WHEN start_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "Subscriptions started in the period.", ["new subscriptions", "new subscribers", "signups", "sign ups"]),
  m("churned_subscriptions", "Churned subscriptions", "Customer Success", "subscriptions", "balance", "SUM(CASE WHEN cancel_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "Subscriptions cancelled in the period.", ["churned", "churned subscriptions", "cancellations", "lost customers", "churned customers", "cancelled subscriptions"], "down"),
  m("churned_mrr", "Churned MRR", "Customer Success", "subscriptions", "balance", "SUM(CASE WHEN cancel_date BETWEEN {start} AND {end} THEN mrr ELSE 0 END)", "money", "MRR lost to cancellations in the period.", ["churned mrr", "lost mrr", "mrr lost", "revenue churned"], "down"),
  m("logo_churn_pct", "Logo churn", "Customer Success", "subscriptions", "balance", `100.0 * SUM(CASE WHEN cancel_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN ${ACTIVE_SUB("date({start}, '-1 day')")} THEN 1 ELSE 0 END), 0)`, "pct", "Subscriptions cancelled in the period / active at its start.", ["churn", "churn rate", "logo churn", "customer churn", "attrition of customers"], "down"),
  m("revenue_churn_pct", "Revenue churn", "Customer Success", "subscriptions", "balance", `100.0 * SUM(CASE WHEN cancel_date BETWEEN {start} AND {end} THEN mrr ELSE 0 END) / NULLIF(SUM(CASE WHEN ${ACTIVE_SUB("date({start}, '-1 day')")} THEN mrr ELSE 0 END), 0)`, "pct", "MRR churned in the period / MRR at its start.", ["revenue churn", "mrr churn", "gross revenue churn", "dollar churn"], "down"),
  m("arpa", "ARPA", "Customer Success", "subscriptions", "balance", `SUM(CASE WHEN ${ACTIVE_SUB("{end}")} THEN mrr ELSE 0 END) / NULLIF(SUM(CASE WHEN ${ACTIVE_SUB("{end}")} THEN 1 ELSE 0 END), 0)`, "money", "Average MRR per active subscription.", ["arpa", "arpu", "average revenue per account", "average revenue per user", "revenue per customer"]),

  // ---------------------------------------------------------------- Finance: invoices (Azure)
  m("invoiced", "Invoiced", "Finance", "invoices", "flow", "SUM(amount)", "money", "Invoice value raised in the period (credit notes net off).", ["invoiced", "invoice value", "billed", "billing amount", "invoices raised", "amount invoiced"]),
  m("collected", "Collected", "Finance", "invoices", "balance", "SUM(CASE WHEN payment_date BETWEEN {start} AND {end} THEN amount ELSE 0 END)", "money", "Cash received against invoices in the period.", ["collected", "collections", "cash collected", "payments received", "receipts", "cash in"]),
  m("ar_outstanding", "AR outstanding", "Finance", "invoices", "balance", `SUM(CASE WHEN ${AR_AT("{end}")} THEN amount ELSE 0 END)`, "money", "Unpaid invoice value at period end.", ["ar", "accounts receivable", "receivables", "outstanding", "outstanding amount", "unpaid invoices", "dues"], "down"),
  m("ar_overdue", "AR overdue", "Finance", "invoices", "balance", `SUM(CASE WHEN ${AR_AT("{end}")} AND due_date < {end} THEN amount ELSE 0 END)`, "money", "Unpaid invoices past their due date at period end.", ["overdue", "overdue receivables", "overdue invoices", "overdue amount", "past due", "bad debt risk"], "down"),
  m("dso", "DSO", "Finance", "invoices", "balance", `SUM(CASE WHEN ${AR_AT("{end}")} THEN amount ELSE 0 END) * ${DAYS} / NULLIF(SUM(CASE WHEN invoice_date BETWEEN {start} AND {end} THEN amount ELSE 0 END), 0)`, "days", "Days sales outstanding: AR at period end / invoicing per day in the period.", ["dso", "days sales outstanding", "debtor days", "collection period"], "down"),
  m("avg_days_to_pay", "Avg days to pay", "Finance", "invoices", "balance", "AVG(CASE WHEN payment_date BETWEEN {start} AND {end} THEN days_to_pay END)", "days", "Average days from invoice to payment, for payments in the period.", ["days to pay", "payment days", "average days to pay", "time to pay"], "down"),
  m("on_time_payment_pct", "Paid on time", "Finance", "invoices", "balance", "100.0 * SUM(CASE WHEN payment_date BETWEEN {start} AND {end} AND payment_date <= due_date THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN payment_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END), 0)", "pct", "Share of payments received on or before due date.", ["on time payment", "paid on time", "on-time collection", "payment discipline"]),

  // ---------------------------------------------------------------- Finance: opex (Excel)
  m("opex_actual", "Opex (actual)", "Finance", "opex", "flow", "SUM(actual)", "money", "Operating expenses booked.", ["opex", "operating expenses", "expenses", "spend", "costs", "actual spend", "expenditure", "burn"], "down"),
  m("opex_budget", "Opex budget (to date)", "Finance", "opex", "flow", "SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END)", "money", "Budget for months that have closed, so it compares like-for-like with actuals.", ["budget", "opex budget", "planned spend", "plan"]),
  m("opex_variance_pct", "Opex vs budget", "Finance", "opex", "flow", "100.0 * (SUM(actual) - SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END)) / NULLIF(SUM(CASE WHEN actual IS NOT NULL THEN budget ELSE 0 END), 0)", "pct", "Actual over (+) or under (-) budget for closed months.", ["budget variance", "variance", "over budget", "under budget", "budget vs actual", "overspend"], "down"),
  m("opex_full_budget", "Full budget", "Finance", "opex", "flow", "SUM(budget)", "money", "Total budget for every month in the period, closed or not.", ["full budget", "annual budget", "total budget", "fy budget"]),
  m("payroll_cost", "Payroll cost", "Finance", "opex", "flow", "SUM(CASE WHEN cost_category = 'Salaries' THEN actual ELSE 0 END)", "money", "Salary expense booked.", ["payroll", "salary cost", "salaries", "people cost", "staff cost"], "down"),

  // ---------------------------------------------------------------- People: HR roster (Google Sheets)
  m("headcount", "Headcount", "People", "employees", "balance", `SUM(CASE WHEN ${ACTIVE_EMP("{end}")} THEN 1 ELSE 0 END)`, "int", "Employees on the roster at period end.", ["headcount", "employees", "employee count", "staff", "team size", "people", "how many employees", "workforce", "fte"]),
  m("hires", "Hires", "People", "employees", "balance", "SUM(CASE WHEN hire_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "People who joined in the period.", ["hires", "new hires", "joiners", "hiring", "recruits", "onboarded"]),
  m("exits", "Exits", "People", "employees", "balance", "SUM(CASE WHEN exit_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "People who left in the period.", ["exits", "leavers", "resignations", "people who left", "separations", "terminations"], "down"),
  m("attrition_pct", "Attrition (annualised)", "People", "employees", "balance",
    `100.0 * SUM(CASE WHEN exit_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END) / NULLIF((SUM(CASE WHEN ${ACTIVE_EMP("date({start}, '-1 day')")} THEN 1 ELSE 0 END) + SUM(CASE WHEN ${ACTIVE_EMP("{end}")} THEN 1 ELSE 0 END)) / 2.0, 0) * 365.0 / ${DAYS}`,
    "pct", "Exits / average headcount, scaled to a year so any period compares with any other.", ["attrition", "attrition rate", "employee turnover", "turnover", "employee churn", "staff turnover"], "down"),
  m("voluntary_attrition_pct", "Voluntary attrition", "People", "employees", "balance",
    `100.0 * SUM(CASE WHEN exit_type = 'Voluntary' AND exit_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END) / NULLIF((SUM(CASE WHEN ${ACTIVE_EMP("date({start}, '-1 day')")} THEN 1 ELSE 0 END) + SUM(CASE WHEN ${ACTIVE_EMP("{end}")} THEN 1 ELSE 0 END)) / 2.0, 0) * 365.0 / ${DAYS}`,
    "pct", "Resignations only, annualised.", ["voluntary attrition", "resignation rate", "regretted attrition"], "down"),
  m("avg_tenure_years", "Avg tenure", "People", "employees", "balance", `AVG(CASE WHEN ${ACTIVE_EMP("{end}")} THEN (julianday({end}) - julianday(hire_date)) / 365.25 END)`, "num", "Average years of service of people on the roster at period end.", ["tenure", "average tenure", "avg tenure", "years of service", "experience"]),
  m("avg_ctc", "Avg CTC", "People", "employees", "balance", `AVG(CASE WHEN ${ACTIVE_EMP("{end}")} THEN annual_ctc END)`, "money", "Average annual cost-to-company of people on the roster.", ["average salary", "avg salary", "ctc", "average ctc", "avg ctc", "compensation", "average pay"]),
  m("women_pct", "Women in workforce", "People", "employees", "balance", `100.0 * SUM(CASE WHEN ${ACTIVE_EMP("{end}")} AND gender = 'Female' THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN ${ACTIVE_EMP("{end}")} THEN 1 ELSE 0 END), 0)`, "pct", "Share of women on the roster at period end.", ["women", "gender ratio", "gender diversity", "female ratio", "diversity", "female employees"]),
  m("revenue_per_employee", "Revenue per employee", "People", "sales", "flow", `${REV} / NULLIF((SELECT SUM(CASE WHEN ${ACTIVE_EMP("{end}")} THEN 1 ELSE 0 END) FROM employees), 0)`, "money", "Revenue in the period / headcount at period end.", ["revenue per employee", "productivity", "revenue per head", "sales per employee"]),

  // ---------------------------------------------------------------- Marketing: campaigns (Google Sheets)
  m("marketing_spend", "Marketing spend", "Marketing", "campaigns", "flow", "SUM(spend)", "money", "Paid campaign spend.", ["marketing spend", "spend on", "spent on", "ad spend", "campaign spend", "media spend", "marketing cost", "advertising"], "down"),
  m("impressions", "Impressions", "Marketing", "campaigns", "flow", "SUM(impressions)", "int", "Ad impressions served.", ["impressions", "reach", "views"]),
  m("clicks", "Clicks", "Marketing", "campaigns", "flow", "SUM(clicks)", "int", "Ad clicks.", ["clicks", "traffic", "visits"]),
  m("ctr_pct", "CTR", "Marketing", "campaigns", "flow", "100.0 * SUM(clicks) / NULLIF(SUM(impressions), 0)", "pct", "Clicks / impressions.", ["ctr", "click through rate", "click-through rate"]),
  m("mqls", "Marketing leads (MQL)", "Marketing", "campaigns", "flow", "SUM(leads)", "int", "Marketing-qualified leads generated.", ["mql", "mqls", "marketing leads", "leads", "leads generated", "inbound leads"]),
  m("sqls", "Sales-qualified leads", "Marketing", "campaigns", "flow", "SUM(sqls)", "int", "Leads accepted by sales.", ["sql", "sqls", "sales qualified leads", "qualified leads"]),
  m("cpl", "Cost per lead", "Marketing", "campaigns", "flow", "SUM(spend) / NULLIF(SUM(leads), 0)", "money", "Spend / MQLs.", ["cpl", "cost per lead", "lead cost", "cost per mql"], "down"),
  m("mql_to_sql_pct", "MQL to SQL", "Marketing", "campaigns", "flow", "100.0 * SUM(sqls) / NULLIF(SUM(leads), 0)", "pct", "Share of MQLs accepted by sales.", ["mql to sql", "lead quality", "lead conversion", "lead to sql"]),
  m("cac", "CAC", "Marketing", "campaigns", "flow", "SUM(spend) / NULLIF((SELECT COUNT(*) FROM customers WHERE first_order_date BETWEEN {start} AND {end}), 0)", "money", "Marketing spend / new customers in the same period.", ["cac", "customer acquisition cost", "acquisition cost", "cost per customer", "cost of acquisition"], "down"),

  // ---------------------------------------------------------------- Support: tickets (Azure)
  m("tickets_created", "Tickets created", "Support", "tickets", "flow", "COUNT(*)", "int", "Support tickets raised.", ["tickets", "tickets created", "support tickets", "ticket volume", "complaints", "issues", "cases", "how many tickets"], "down"),
  m("tickets_resolved", "Tickets resolved", "Support", "tickets", "balance", "SUM(CASE WHEN resolved_date BETWEEN {start} AND {end} THEN 1 ELSE 0 END)", "int", "Tickets resolved in the period.", ["tickets resolved", "resolved tickets", "closed tickets", "tickets closed"]),
  m("ticket_backlog", "Open tickets", "Support", "tickets", "snapshot", "SUM(is_open)", "int", "Tickets still open today.", ["backlog", "open tickets", "ticket backlog", "pending tickets", "unresolved tickets"], "down"),
  m("avg_resolution_hours", "Avg resolution time", "Support", "tickets", "flow", "AVG(resolution_hours)", "hours", "Hours from creation to resolution, resolved tickets only.", ["resolution time", "time to resolve", "avg resolution time", "average resolution time", "mttr", "turnaround time", "tat"], "down"),
  m("first_response_mins", "Avg first response", "Support", "tickets", "flow", "AVG(first_response_mins)", "num", "Minutes to first response.", ["first response", "response time", "first response time", "frt"], "down"),
  m("sla_compliance_pct", "SLA compliance", "Support", "tickets", "flow", "100.0 * (1 - AVG(sla_breached))", "pct", "Share of tickets handled within SLA.", ["sla", "sla compliance", "sla adherence", "within sla", "sla met"]),
  m("csat_avg", "CSAT score", "Support", "tickets", "flow", "AVG(csat)", "num", "Average customer rating, 1 to 5.", ["csat", "csat score", "customer satisfaction", "satisfaction", "rating", "customer rating"]),
  m("csat_positive_pct", "CSAT positive", "Support", "tickets", "flow", "100.0 * SUM(CASE WHEN csat >= 4 THEN 1 ELSE 0 END) / NULLIF(COUNT(csat), 0)", "pct", "Share of ratings that are 4 or 5.", ["positive csat", "csat positive", "happy customers", "satisfied customers"]),
];

export const METRIC_BY_KEY = Object.fromEntries(METRICS.map((x) => [x.key, x])) as Record<string, Metric>;
export const DOMAINS: Domain[] = ["Sales", "Finance", "Customer Success", "People", "Marketing", "Support"];

// ---------------------------------------------------------------- dimensions
export interface Dimension { column: string; label: string; synonyms: string[] }
const TIME: Dimension[] = [
  { column: "event_month", label: "Month", synonyms: ["month", "monthly", "months", "month wise", "monthwise", "each month", "per month", "trend", "over time"] },
  { column: "fy_quarter", label: "Quarter", synonyms: ["quarter", "quarterly", "quarters", "quarter wise"] },
  { column: "fy", label: "Fiscal year", synonyms: ["year", "fiscal year", "financial year", "fy", "yearly", "annual", "year wise"] },
];
export const DIMENSIONS: Record<Dataset, Dimension[]> = {
  sales: [
    { column: "sales_rep", label: "Sales rep", synonyms: ["rep", "reps", "sales rep", "salesperson", "sales person", "account executive", "who"] },
    { column: "region", label: "Region", synonyms: ["region", "regions", "zone", "territory", "team"] },
    { column: "product", label: "Product", synonyms: ["product", "products", "sku", "item"] },
    { column: "category", label: "Category", synonyms: ["category", "categories", "product line", "line of business", "business line", "segment of product"] },
    { column: "segment", label: "Segment", synonyms: ["segment", "segments", "customer segment", "customer type", "company size"] },
    { column: "channel", label: "Channel", synonyms: ["channel", "channels", "sales channel", "route to market"] },
    { column: "city", label: "City", synonyms: ["city", "cities", "location"] },
    { column: "customer", label: "Customer", synonyms: ["customer", "customers", "client", "clients", "account", "accounts", "company", "companies"] },
    { column: "order_status", label: "Order status", synonyms: ["status", "order status"] },
    ...TIME,
  ],
  opportunities: [
    { column: "owner", label: "Owner", synonyms: ["rep", "reps", "owner", "sales rep", "salesperson", "who"] },
    { column: "region", label: "Region", synonyms: ["region", "regions", "zone", "territory", "team"] },
    { column: "stage", label: "Stage", synonyms: ["stage", "stages", "funnel", "pipeline stage", "status"] },
    { column: "lead_source", label: "Lead source", synonyms: ["source", "sources", "lead source", "lead sources", "channel", "origin"] },
    { column: "product", label: "Product", synonyms: ["product", "products"] },
    { column: "segment", label: "Segment", synonyms: ["segment", "segments", "customer segment", "company size"] },
    { column: "loss_reason", label: "Loss reason", synonyms: ["reason", "reasons", "loss reason", "why lost", "lost reason", "why"] },
    { column: "account", label: "Account", synonyms: ["customer", "customers", "account", "accounts", "client", "company"] },
    ...TIME,
  ],
  subscriptions: [
    { column: "plan", label: "Plan", synonyms: ["plan", "plans", "tier", "tiers", "pricing plan"] },
    { column: "billing_cycle", label: "Billing cycle", synonyms: ["billing cycle", "billing", "cycle", "frequency"] },
    { column: "customer", label: "Customer", synonyms: ["customer", "customers", "account", "client"] },
    { column: "status", label: "Status", synonyms: ["status"] },
    ...TIME,
  ],
  invoices: [
    { column: "customer", label: "Customer", synonyms: ["customer", "customers", "client", "clients", "account", "debtor", "debtors"] },
    { column: "business_unit", label: "Business unit", synonyms: ["business unit", "bu", "category", "division"] },
    { column: "status", label: "Status", synonyms: ["status", "payment status"] },
    ...TIME,
  ],
  opex: [
    { column: "department", label: "Department", synonyms: ["department", "departments", "dept", "function", "team", "teams"] },
    { column: "cost_category", label: "Cost category", synonyms: ["category", "categories", "cost category", "expense type", "cost head", "line item"] },
    { column: "month", label: "Month", synonyms: ["month", "monthly", "months", "month wise", "trend", "over time"] },
    { column: "fy_quarter", label: "Quarter", synonyms: ["quarter", "quarterly"] },
    { column: "fy", label: "Fiscal year", synonyms: ["year", "fiscal year", "fy", "yearly"] },
  ],
  employees: [
    { column: "department", label: "Department", synonyms: ["department", "departments", "dept", "function", "team", "teams"] },
    { column: "location", label: "Location", synonyms: ["location", "locations", "office", "offices", "city", "site"] },
    { column: "designation", label: "Designation", synonyms: ["designation", "role", "roles", "title", "job title", "position"] },
    { column: "gender", label: "Gender", synonyms: ["gender", "sex"] },
    { column: "employment_type", label: "Employment type", synonyms: ["employment type", "contract type", "type"] },
    { column: "exit_type", label: "Exit type", synonyms: ["exit type", "exit reason"] },
    { column: "manager", label: "Manager", synonyms: ["manager", "managers", "reporting manager"] },
    { column: "rating", label: "Rating", synonyms: ["rating", "performance", "performance rating"] },
  ],
  campaigns: [
    { column: "channel", label: "Channel", synonyms: ["channel", "channels", "platform", "medium", "source"] },
    { column: "campaign", label: "Campaign", synonyms: ["campaign", "campaigns"] },
    ...TIME,
  ],
  tickets: [
    { column: "priority", label: "Priority", synonyms: ["priority", "priorities", "severity"] },
    { column: "category", label: "Category", synonyms: ["category", "categories", "issue type", "type", "topic"] },
    { column: "channel", label: "Channel", synonyms: ["channel", "channels", "medium", "source"] },
    { column: "assignee", label: "Agent", synonyms: ["agent", "agents", "assignee", "support agent", "engineer", "who"] },
    { column: "status", label: "Status", synonyms: ["status"] },
    { column: "customer", label: "Customer", synonyms: ["customer", "customers", "client", "account"] },
    ...TIME,
  ],
  customers: [
    { column: "segment", label: "Segment", synonyms: ["segment", "segments", "customer segment"] },
    { column: "region", label: "Region", synonyms: ["region", "regions", "zone"] },
    { column: "city", label: "City", synonyms: ["city", "cities"] },
  ],
};

export const DATASET_LABEL: Record<Dataset, string> = {
  sales: "Sales orders", opportunities: "CRM opportunities", subscriptions: "Subscriptions", invoices: "Invoices",
  opex: "Opex", employees: "Employees", campaigns: "Campaigns", tickets: "Support tickets", customers: "Customers",
};

// ---------------------------------------------------------------- SQL building
export interface Filter { column: string; op: "eq" | "in" | "not_in" | "is_null" | "not_null" | "gte" | "lte" | "like"; value?: string | number | (string | number)[] }

const SAFE_COL = /^[a-z_][a-z0-9_]*$/;
const lit = (v: string | number) => (typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** Metric expression with {start}/{end} replaced by literal dates. */
export function boundExpr(metric: Metric, period: Period, asOf: string): string {
  const start = period.key === "all" ? "1900-01-01" : period.start;
  const end = period.key === "all" ? asOf : period.end;
  return metric.expr.replace(/\{start\}/g, lit(start)).replace(/\{end\}/g, lit(end));
}

export function filterSql(filters: Filter[]): string[] {
  return filters.map((f) => {
    if (!SAFE_COL.test(f.column)) throw new Error(`bad column ${f.column}`);
    const col = `"${f.column}"`;
    const vals = (Array.isArray(f.value) ? f.value : [f.value]) as (string | number)[];
    switch (f.op) {
      case "eq": return `${col} = ${lit(vals[0])}`;
      case "gte": return `${col} >= ${lit(vals[0])}`;
      case "lte": return `${col} <= ${lit(vals[0])}`;
      case "like": return `LOWER(${col}) LIKE ${lit(`%${String(vals[0]).toLowerCase()}%`)}`;
      case "in": return `${col} IN (${vals.map(lit).join(", ")})`;
      case "not_in": return `${col} NOT IN (${vals.map(lit).join(", ")})`;
      case "is_null": return `${col} IS NULL`;
      case "not_null": return `${col} IS NOT NULL`;
    }
  });
}

/** WHERE for one metric: the period only filters rows for flow metrics. */
export function metricWhere(metric: Metric, period: Period, filters: Filter[], dateCol = "event_date"): string {
  const parts = filterSql(filters);
  if (metric.kind === "flow" && period.key !== "all") parts.unshift(`"${dateCol}" BETWEEN ${lit(period.start)} AND ${lit(period.end)}`);
  return parts.length ? `WHERE ${parts.join("\n  AND ")}` : "";
}

/** The SQL for one metric, fully inlined - what the assistants show users. */
export function metricSql(key: string, period: Period, asOf: string, filters: Filter[] = [], groupBy?: string, opts: { limit?: number; asc?: boolean } = {}): string {
  const metric = METRIC_BY_KEY[key];
  if (!metric) throw new Error(`Unknown metric ${key}`);
  const where = metricWhere(metric, period, filters);
  const expr = boundExpr(metric, period, asOf);
  if (!groupBy) return `SELECT ${expr} AS ${metric.key}\nFROM ${metric.dataset}${where ? "\n" + where : ""}`;
  if (!SAFE_COL.test(groupBy)) throw new Error(`bad column ${groupBy}`);
  const timeDim = ["event_month", "month", "fy", "fy_quarter"].includes(groupBy);
  const order = timeDim ? `"${groupBy}"` : `${metric.key} ${opts.asc ? "ASC" : "DESC"}`;
  return `SELECT COALESCE("${groupBy}", '(blank)') AS ${groupBy}, ${expr} AS ${metric.key}\nFROM ${metric.dataset}${where ? "\n" + where : ""}\nGROUP BY 1\nORDER BY ${order}${opts.limit ? `\nLIMIT ${Math.floor(opts.limit)}` : ""}`;
}

/** A balance metric (headcount, MRR, AR...) evaluated at every month end in
 *  the period - the only honest way to trend a position over time. */
export function metricTrendSql(key: string, period: Period, asOf: string, filters: Filter[] = []): string {
  const metric = METRIC_BY_KEY[key];
  if (!metric) throw new Error(`Unknown metric ${key}`);
  const lastDay = new Date(Date.parse(asOf) - 86400000).toISOString().slice(0, 10);
  const start = period.key === "all" ? "2024-04-01" : period.start;
  const end = period.key === "all" || period.end > lastDay ? lastDay : period.end;
  const expr = metric.expr
    .replace(/{start}/g, "date(m.month_end, 'start of month')")
    .replace(/{end}/g, "m.month_end");
  const where = filterSql(filters);
  return `WITH RECURSIVE m(month_end) AS (
  SELECT MIN(date('${start}', 'start of month', '+1 month', '-1 day'), '${end}')
  UNION ALL
  SELECT MIN(date(month_end, '+1 day', '+1 month', '-1 day'), '${end}') FROM m WHERE month_end < '${end}'
)
SELECT strftime('%Y-%m', m.month_end) AS month,
  (SELECT ${expr} FROM ${metric.dataset}${where.length ? " WHERE " + where.join(" AND ") : ""}) AS ${metric.key}
FROM m
ORDER BY 1`;
}

export function metricValue(db: Database, key: string, period: Period, asOf: string, filters: Filter[] = []): number | null {
  const v = runQuery(db, metricSql(key, period, asOf, filters)).rows[0]?.[0];
  return typeof v === "number" ? v : null;
}

/** Several metrics of one dataset, grouped by a dimension. One query per metric,
 *  merged on the group key - flow and balance metrics need different WHEREs. */
export function grouped(db: Database, dataset: Dataset, groupBy: string, keys: string[], period: Period, asOf: string,
  filters: Filter[] = [], opts: { orderBy?: string; limit?: number; asc?: boolean } = {}): QueryResult {
  const ms = keys.map((k) => METRIC_BY_KEY[k]).filter((x) => x && x.dataset === dataset);
  const merged = new Map<string, Record<string, number | null>>();
  for (const metric of ms) {
    const r = runQuery(db, metricSql(metric.key, period, asOf, filters, groupBy));
    for (const [g, v] of r.rows) {
      const k = String(g);
      if (!merged.has(k)) merged.set(k, {});
      merged.get(k)![metric.key] = typeof v === "number" ? v : null;
    }
  }
  let rows = [...merged.entries()].map(([g, vals]) => [g, ...ms.map((x) => vals[x.key] ?? null)] as (string | number | null)[]);
  const timeDim = ["event_month", "month", "fy", "fy_quarter"].includes(groupBy);
  if (timeDim) rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  else {
    const idx = Math.max(0, ms.findIndex((x) => x.key === opts.orderBy)) + 1;
    rows.sort((a, b) => ((opts.asc ? 1 : -1) * (((a[idx] as number) ?? -Infinity) - ((b[idx] as number) ?? -Infinity))));
  }
  // Balance metrics evaluate every row; drop groups that are entirely zero/null.
  rows = rows.filter((r) => r.slice(1).some((v) => v !== null && v !== 0));
  if (opts.limit) rows = rows.slice(0, opts.limit);
  return { columns: [groupBy, ...ms.map((x) => x.key)], rows };
}
