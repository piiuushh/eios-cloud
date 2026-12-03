import { fail, json, safe } from "@/lib/api";
import { chartHint, columnKinds } from "@/lib/answer";
import { DIMENSIONS, METRIC_BY_KEY, grouped, metricTrendSql, type Dataset } from "@/lib/metrics";
import { resolvePeriod } from "@/lib/periods";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Self-serve breakdown: any KPIs of one dataset against one of its dimensions.
export const POST = safe(async (req: Request) => {
  const body = (await req.json()) as { dataset: Dataset; groupBy: string; metrics: string[]; period: string };
  const dims = DIMENSIONS[body.dataset];
  if (!dims) return fail("Unknown dataset");
  const metrics = (body.metrics ?? []).filter((k) => METRIC_BY_KEY[k]?.dataset === body.dataset).slice(0, 6);
  if (!metrics.length) return fail("Pick at least one KPI from this dataset");
  const w = await getWarehouse();
  const period = resolvePeriod(body.period, w.asOf);

  let result: { columns: string[]; rows: (string | number | null)[][] };
  if (body.groupBy === "__month_end") {
    // Positions over time: evaluate each KPI at every month end, then merge.
    const merged = new Map<string, (number | null)[]>();
    metrics.forEach((k, i) => {
      for (const [mo, v] of runQuery(w.db, metricTrendSql(k, period, w.asOf)).rows) {
        if (!merged.has(String(mo))) merged.set(String(mo), Array(metrics.length).fill(null));
        merged.get(String(mo))![i] = typeof v === "number" ? v : null;
      }
    });
    result = { columns: ["month", ...metrics], rows: [...merged.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([m, vals]) => [m, ...vals]) };
  } else {
    if (!dims.some((d) => d.column === body.groupBy)) return fail("Unknown dimension for this dataset");
    result = grouped(w.db, body.dataset, body.groupBy, metrics, period, w.asOf, [], { limit: 50 });
  }
  return json({ period, ...result, kinds: columnKinds(result.columns, result.rows), chart: chartHint(result.columns, result.rows) });
});
