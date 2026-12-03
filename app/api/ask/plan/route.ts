import { fail, json, safe } from "@/lib/api";
import { chartHint, columnKinds, describe } from "@/lib/answer";
import { fmt } from "@/lib/format";
import { compilePlan, planPrompt, planSchema } from "@/lib/planner";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: the stage-1 prompt + JSON schema the browser sends to Ollama.
export const GET = safe(async () => {
  const w = await getWarehouse();
  return json({ prompt: planPrompt(w.company, w.asOf), schema: planSchema() });
});

// POST: compile the model's plan through the KPI definitions, run it, answer.
export const POST = safe(async (req: Request) => {
  const { plan } = (await req.json()) as { plan?: unknown };
  const w = await getWarehouse();
  const c = compilePlan(w.db, plan, w.asOf);
  if ("error" in c) return json({ needsSql: c.error === "custom", error: c.error === "custom" ? undefined : c.error });
  let r;
  try { r = runQuery(w.db, c.sql); } catch (e) { return fail(`Compiled SQL failed: ${e instanceof Error ? e.message : String(e)}`); }
  const kinds = columnKinds(r.columns, r.rows);
  return json({
    sql: c.sql, interpretation: c.interpretation, columns: r.columns, rows: r.rows, kinds, chart: chartHint(r.columns, r.rows),
    display: r.rows.slice(0, 50).map((row) => row.map((x, i) => fmt(x, kinds[i]))),
    answer: describe(r.columns, r.rows, { periodNote: c.period.label, metricKey: c.metricKeys[0] }),
  });
});
