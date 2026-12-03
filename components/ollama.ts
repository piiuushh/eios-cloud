"use client";

// Talks to Ollama running on the *viewer's* machine, straight from the
// browser. Nothing goes through our server except the generated SQL, which
// /api/sql validates as read-only before running. No API keys anywhere.
//
// For the deployed site to reach a local Ollama, Ollama must allow the
// site's origin: set OLLAMA_ORIGINS=https://<your-app>.vercel.app (see README).

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";

export interface OllamaStatus { ok: boolean; models: string[]; error?: string }

export async function ollamaStatus(base: string): Promise<OllamaStatus> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(`${base.replace(/\/$/, "")}/api/tags`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return { ok: false, models: [], error: `HTTP ${r.status}` };
    const d = (await r.json()) as { models?: { name: string }[] };
    return { ok: true, models: (d.models ?? []).map((m) => m.name) };
  } catch (e) {
    return { ok: false, models: [], error: e instanceof Error ? e.message : String(e) };
  }
}

type Msg = { role: "system" | "user" | "assistant"; content: string };

export async function chat(base: string, model: string, messages: Msg[], numCtx = 12288): Promise<string> {
  const r = await fetch(`${base.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, stream: false, options: { temperature: 0, num_ctx: numCtx } }),
  });
  if (!r.ok) throw new Error(`Ollama returned HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = (await r.json()) as { message?: { content?: string } };
  return (d.message?.content ?? "").trim();
}

export function summaryPrompt(question: string, sql: string, columns: string[], rows: unknown[][]): string {
  const sample = rows.slice(0, 15).map((r) => r.map((v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)).join(" | ")).join("\n");
  return [
    `Question: ${question}`,
    `SQL that was run:\n${sql}`,
    `Result (${rows.length} rows; columns: ${columns.join(" | ")}):\n${sample || "(no rows)"}`,
    "",
    "Answer the question in at most two sentences using only these numbers. Money is in Indian rupees: write large values in lakh (L) or crore (Cr). Do not invent numbers. If the result is empty or does not answer the question, say so plainly.",
  ].join("\n");
}
