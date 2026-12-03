import { fail, json, safe } from "@/lib/api";
import { chartHint, columnKinds, describe } from "@/lib/answer";
import { plan } from "@/lib/nl2sql";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Built-in engine: English -> plan -> SQL (through the metric layer) -> answer.
export const POST = safe(async (req: Request) => {
  const { question } = (await req.json()) as { question?: string };
  if (!question || typeof question !== "string" || !question.trim()) return fail("Ask a question");
  if (question.length > 400) return fail("Please keep questions under 400 characters");
  const w = await getWarehouse();
  const t0 = Date.now();
  const p = plan(w.db, question, w.asOf);
  if ("error" in p) return json({ engine: "builtin", error: p.error, suggestions: p.suggestions });
  const r = runQuery(w.db, p.sql);
  return json({
    engine: "builtin",
    question,
    sql: p.sql,
    interpretation: p.interpretation,
    confidence: p.confidence,
    columns: r.columns,
    rows: r.rows,
    kinds: columnKinds(r.columns, r.rows),
    chart: chartHint(r.columns, r.rows),
    answer: describe(r.columns, r.rows, { periodNote: p.metric?.kind === "snapshot" ? undefined : p.periodNote, metricKey: p.metric?.key }),
    ms: Date.now() - t0,
  });
});
