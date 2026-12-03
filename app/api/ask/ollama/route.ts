import { fail, json, safe } from "@/lib/api";
import { askServerOllama, serverOllama } from "@/lib/ollamaServer";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Server-side Ollama engine. Available only when OLLAMA_URL is set.
export const GET = safe(async () => {
  const cfg = serverOllama();
  return json({ available: !!cfg, model: cfg?.model ?? null });
});

export const POST = safe(async (req: Request) => {
  if (!serverOllama()) return fail("Server-side Ollama is not configured on this deployment.", 404);
  const { question } = (await req.json()) as { question?: string };
  if (!question || question.length > 400) return fail("Ask a question under 400 characters");
  const w = await getWarehouse();
  return json(await askServerOllama(w, question));
});
