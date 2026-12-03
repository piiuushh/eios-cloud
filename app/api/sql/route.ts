import { fail, json, safe } from "@/lib/api";
import { chartHint, columnKinds, describe } from "@/lib/answer";
import { MAX_ROWS, capped, validateReadOnly } from "@/lib/sqlguard";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Runs SQL that did not come from our own code (the local LLM, or a user
// editing a generated query). Read-only, single statement, row-capped.
export const POST = safe(async (req: Request) => {
  const { sql } = (await req.json()) as { sql?: string };
  if (typeof sql !== "string") return fail("Missing sql");
  const v = validateReadOnly(sql);
  if (!v.ok) return fail(v.error);
  const w = await getWarehouse();
  const t0 = Date.now();
  try {
    const r = runQuery(w.db, capped(v.sql));
    return json({
      sql: v.sql, ...r, truncated: r.rows.length >= MAX_ROWS, ms: Date.now() - t0,
      kinds: columnKinds(r.columns, r.rows), chart: chartHint(r.columns, r.rows), answer: describe(r.columns, r.rows),
    });
  } catch (e) {
    return fail(`SQL error: ${e instanceof Error ? e.message : String(e)}`);
  }
});
