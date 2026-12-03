import { json, safe } from "@/lib/api";
import { systemPrompt } from "@/lib/llm";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cached: { builtAt: string; prompt: string } | null = null;

// The schema + KPI definitions the local model needs. No row data beyond a
// handful of category values.
export const GET = safe(async () => {
  const w = await getWarehouse();
  if (!cached || cached.builtAt !== w.builtAt) cached = { builtAt: w.builtAt, prompt: systemPrompt(w) };
  return json({ prompt: cached.prompt });
});
