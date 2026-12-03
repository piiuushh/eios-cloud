// Ollama helpers shared by the browser (local Ollama) and the server (an
// Ollama you host, via OLLAMA_URL). Pure fetch - no SDK, no API key.

export type ChatMsg = { role: "system" | "user" | "assistant"; content: string };

export async function ollamaChat(base: string, model: string, messages: ChatMsg[], opts: { numCtx?: number; headers?: Record<string, string>; signal?: AbortSignal; format?: unknown } = {}): Promise<string> {
  const r = await fetch(`${base.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
    body: JSON.stringify({ model, messages, stream: false, keep_alive: "30m", ...(opts.format ? { format: opts.format } : {}), options: { temperature: 0, num_ctx: opts.numCtx ?? 8192 } }),
    signal: opts.signal,
  });
  if (!r.ok) throw new Error(`Ollama returned HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = (await r.json()) as { message?: { content?: string } };
  return (d.message?.content ?? "").trim();
}

/** Small models sometimes chat around the SQL; keep just the query. */
export function extractSql(text: string): string {
  const fence = text.match(/```(?:sql|sqlite)?\s*([\s\S]*?)```/i);
  let s = fence ? fence[1] : text;
  const start = s.search(/\b(with|select)\b/i);
  if (start > 0) s = s.slice(start);
  return s.trim();
}

/** The summary step sees pre-formatted values (₹20.09 L), so the model never converts units. */
export function summaryPrompt(question: string, sql: string, columns: string[], display: string[][], total: number): string {
  const table = display.slice(0, 15).map((r) => r.join(" | ")).join("\n");
  return [
    `Question: ${question}`,
    `SQL that was run:\n${sql}`,
    `Result (${total} row${total === 1 ? "" : "s"}; columns: ${columns.join(" | ")}):\n${table || "(no rows)"}`,
    "",
    "Answer the question in at most two sentences, using only the values exactly as written above (keep their ₹, L, Cr and % as shown). Do not compute new numbers. If the result is empty or does not answer the question, say so plainly.",
  ].join("\n");
}

/** Ollama "cloud" models run on Ollama's servers, not this machine - excluded. */
export function localModels(models: string[]): string[] {
  return models.filter((m) => !/(:|-)cloud\b/i.test(m));
}

export function chooseModel(models: string[]): string {
  const local = localModels(models);
  for (const fam of ["qwen2.5-coder", "sqlcoder", "qwen2.5", "qwen3", "llama3.1", "llama3.2", "mistral", "gemma"]) {
    const hit = local.filter((m) => m.startsWith(fam)).sort((a, b) => b.localeCompare(a))[0];
    if (hit) return hit;
  }
  return local[0] ?? "";
}

export function repairPrompt(error: string): string {
  return `That query failed: ${error}\nReply with a corrected SQLite SELECT only, using only the tables and columns listed.`;
}
