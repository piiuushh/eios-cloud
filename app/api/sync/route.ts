import { json, safe } from "@/lib/api";
import { rebuildWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Re-extracts every source, re-runs every transform and reloads the warehouse.
export const POST = safe(async () => {
  const w = await rebuildWarehouse();
  return json({ builtAt: w.builtAt, buildMs: w.buildMs, sources: w.sources, tables: w.tables.map((t) => ({ name: t.name, rows: t.rows })) });
});
