import { fail, json, safe } from "@/lib/api";
import { focusedPrompt } from "@/lib/llm";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The focused prompt for one question: relevant tables, KPI definitions,
// joins, dates and a draft query. No row data beyond a few category values.
export const POST = safe(async (req: Request) => {
  const { question } = (await req.json()) as { question?: string };
  if (!question || question.length > 400) return fail("Ask a question under 400 characters");
  const w = await getWarehouse();
  const fp = focusedPrompt(w, question);
  return json({ prompt: fp.system, draft: fp.draft ?? null, tables: fp.tables, metrics: fp.metrics });
});
