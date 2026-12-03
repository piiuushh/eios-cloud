import { fail, json, safe } from "@/lib/api";
import { chartHint, columnKinds } from "@/lib/answer";
import { VIEWS, runView } from "@/lib/views";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = safe(async (req: Request) => {
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const v = VIEWS.find((x) => x.key === key);
  if (!v) return fail("Unknown view", 404);
  const w = await getWarehouse();
  const r = runView(w.db, v, w.asOf);
  return json({
    key: v.key, label: v.label, note: v.note, kind: v.kind, dataset: v.dataset, period: r.period, total: r.total,
    columns: r.result.columns, rows: r.result.rows, kinds: columnKinds(r.result.columns, r.result.rows),
    chart: v.kind === "breakdown" ? chartHint(r.result.columns, r.result.rows) : { type: "none" },
  });
});
