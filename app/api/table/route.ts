import { fail, json, safe } from "@/lib/api";
import { columnKinds } from "@/lib/answer";
import { getWarehouse, runQuery } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sample rows from one warehouse table, for the Sources page.
export const GET = safe(async (req: Request) => {
  const name = new URL(req.url).searchParams.get("name") ?? "";
  const w = await getWarehouse();
  if (!w.tables.some((t) => t.name === name)) return fail("Unknown table");
  const r = runQuery(w.db, `SELECT * FROM ${name} LIMIT 25`);
  return json({ ...r, kinds: columnKinds(r.columns, r.rows) });
});
