import { json, safe } from "@/lib/api";
import { DOMAINS, METRIC_BY_KEY, grouped, metricTrendSql, metricValue, type Domain } from "@/lib/metrics";
import { fyFull, fyMonths, fyStartYear, fyYtd, lastCompleteDay, lastMonths, monthName, priorYear, resolvePeriod } from "@/lib/periods";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADLINES: Record<Domain, string[]> = {
  Sales: ["revenue", "gross_margin_pct", "orders", "new_customers", "won_value", "win_rate_pct", "pipeline_value"],
  "Customer Success": ["mrr", "active_subscriptions", "new_mrr", "logo_churn_pct", "revenue_churn_pct"],
  Finance: ["invoiced", "collected", "ar_overdue", "dso", "opex_actual", "opex_variance_pct"],
  People: ["headcount", "hires", "attrition_pct", "revenue_per_employee"],
  Marketing: ["marketing_spend", "mqls", "cpl", "cac"],
  Support: ["tickets_created", "sla_compliance_pct", "csat_avg", "avg_resolution_hours", "ticket_backlog"],
};

export const GET = safe(async (req: Request) => {
  const choice = new URL(req.url).searchParams.get("period") ?? "fy_ytd";
  const w = await getWarehouse();
  const { db, asOf } = w;
  const period = resolvePeriod(choice, asOf);
  const prior = period.key === "all" ? null : priorYear(period);

  const domains = DOMAINS.map((d) => ({
    domain: d,
    tiles: HEADLINES[d].map((key) => {
      const m = METRIC_BY_KEY[key];
      const value = metricValue(db, key, period, asOf);
      const previous = m.kind === "snapshot" || !prior ? null : metricValue(db, key, prior, asOf);
      return { key, label: m.label, format: m.format, kind: m.kind, better: m.better, description: m.description, value, prior: previous };
    }),
  }));

  // ---- charts (fixed windows, labelled in the UI)
  const ytd = fyYtd(asOf);
  const thisFyStart = fyStartYear(ytd.end);
  const lastFy = fyFull(asOf, -1);
  const months = fyMonths(thisFyStart);
  const lastMonthsList = fyMonths(thisFyStart - 1);
  const revThis = new Map(grouped(db, "sales", "event_month", ["revenue"], ytd, asOf).rows.map((r) => [String(r[0]), r[1] as number]));
  const revLast = new Map(grouped(db, "sales", "event_month", ["revenue"], lastFy, asOf).rows.map((r) => [String(r[0]), r[1] as number]));
  // The current month is partial (a few days); plotting it as a month would
  // look like a collapse. It joins the chart once it closes.
  const currentMonth = asOf.slice(0, 7);
  const revenueByFyMonth = months.map((m, i) => ({
    month: monthName(m), this_fy: m >= currentMonth ? null : revThis.get(m) ?? null, last_fy: revLast.get(lastMonthsList[i]) ?? null,
  }));

  const twelve = lastMonths(asOf, 12);
  const trailing = { ...twelve, end: lastCompleteDay(asOf) };
  const trend = (key: string) => runQuery(db, metricTrendSql(key, trailing, asOf)).rows.map((r) => ({ month: String(r[0]), value: r[1] as number }));
  const mrrTrend = trend("mrr");
  const headcountTrend = trend("headcount");

  const opexRows = grouped(db, "opex", "month", ["opex_actual", "opex_budget"], ytd, asOf).rows;
  const opexByMonth = opexRows.map((r) => ({ month: monthName(String(r[0])), actual: r[1], budget: r[2] }));

  const stageOrder = ["Prospecting", "Qualification", "Proposal", "Negotiation"];
  const pipe = grouped(db, "opportunities", "stage", ["pipeline_value", "weighted_pipeline"], period, asOf, [{ column: "is_open", op: "eq", value: 1 }]).rows;
  const pipelineByStage = stageOrder.map((s) => {
    const r = pipe.find((x) => x[0] === s);
    return { stage: s, pipeline: r?.[1] ?? 0, weighted: r?.[2] ?? 0 };
  });

  const slaByMonth = grouped(db, "tickets", "event_month", ["sla_compliance_pct", "csat_positive_pct"], ytd, asOf).rows
    .filter((r) => String(r[0]) < currentMonth)
    .map((r) => ({ month: monthName(String(r[0])), sla: r[1], csat: r[2] }));

  return json({
    asOf, period, prior, domains,
    charts: {
      revenueByFyMonth: { thisLabel: ytd.label.replace(" YTD", ""), lastLabel: lastFy.label, data: revenueByFyMonth },
      mrrTrend, headcountTrend, opexByMonth, pipelineByStage, slaByMonth,
    },
  });
});
