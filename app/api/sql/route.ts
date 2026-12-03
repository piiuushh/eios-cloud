import { fail, json, safe } from "@/lib/api";
import { runReadOnly } from "@/lib/ollamaServer";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Runs SQL that did not come from our own code (the local LLM, or a user
// editing a generated query). Read-only, single statement, row-capped.
export const POST = safe(async (req: Request) => {
  const { sql } = (await req.json()) as { sql?: string };
  if (typeof sql !== "string") return fail("Missing sql");
  const w = await getWarehouse();
  const t0 = Date.now();
  const r = runReadOnly(w, sql);
  if ("error" in r) return fail(r.error!);
  return json({ ...r, ms: Date.now() - t0 });
});
