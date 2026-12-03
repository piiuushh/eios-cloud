"use client";

// The Ollama engine as it runs in the browser. The page talks to Ollama on
// the viewer's own machine; our server only ever receives a plan (compiled
// through the KPI definitions) or a SQL query (run read-only). No API keys.
//
// For the deployed site to reach a local Ollama, Ollama must allow the site's
// origin: OLLAMA_ORIGINS=https://<your-app>.vercel.app (see README).

import type { Result } from "./useMeta";
import { chooseModel, extractSql, localModels, ollamaChat, repairPrompt, summaryPrompt, type ChatMsg } from "@/lib/ollamaShared";

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";
export { chooseModel, localModels };

export interface OllamaStatus { ok: boolean; models: string[]; error?: string }

export async function ollamaStatus(base: string): Promise<OllamaStatus> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(`${base.replace(/\/$/, "")}/api/tags`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return { ok: false, models: [], error: `HTTP ${r.status}` };
    const d = (await r.json()) as { models?: { name: string }[] };
    return { ok: true, models: localModels((d.models ?? []).map((m) => m.name)) };
  } catch (e) {
    return { ok: false, models: [], error: e instanceof Error ? e.message : String(e) };
  }
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json() as Promise<T>;
}

type Served = Result & { sql?: string; answer?: string; display?: string[][]; truncated?: boolean; interpretation?: string[]; error?: string; needsSql?: boolean };

export interface OllamaAnswer extends Partial<Served> {
  plan?: unknown;
  stage: "plan" | "sql";
  error?: string;
}

let planCtx: Promise<{ prompt: string; schema: unknown }> | null = null;

/** Full browser pipeline: plan -> compile/run -> (fallback: SQL -> run -> repair) -> summary. */
export async function askOllama(base: string, model: string, question: string, onStep: (s: string) => void): Promise<OllamaAnswer> {
  planCtx ??= fetch("/api/ask/plan").then((r) => r.json());
  const ctx = await planCtx;

  // Stage 1 - understand: a schema-constrained JSON plan.
  onStep(`${model} is reading the question (on your machine)…`);
  let plan: unknown = null;
  let res: Served | null = null;
  try {
    plan = JSON.parse(await ollamaChat(base, model, [{ role: "system", content: ctx.prompt }, { role: "user", content: question }], { format: ctx.schema }));
    onStep("Compiling the plan through the KPI definitions…");
    res = await post<Served>("/api/ask/plan", { plan });
    if (res.needsSql || res.error) res = null;
  } catch {
    res = null;
  }

  let stage: "plan" | "sql" = "plan";
  if (!res) {
    // Stage 2 - the plan could not express it: write SQL from a focused prompt.
    stage = "sql";
    onStep(`Writing custom SQL with ${model}…`);
    const fp = await post<{ prompt: string }>("/api/ask/context", { question });
    const messages: ChatMsg[] = [{ role: "system", content: fp.prompt }, { role: "user", content: question }];
    let sql = extractSql(await ollamaChat(base, model, messages));
    let r = await post<Served>("/api/sql", { sql });
    for (let i = 0; r.error && i < 2; i++) {
      onStep(`The query failed (${r.error}). Asking ${model} to fix it…`);
      messages.push({ role: "assistant", content: sql }, { role: "user", content: repairPrompt(r.error) });
      sql = extractSql(await ollamaChat(base, model, messages));
      r = await post<Served>("/api/sql", { sql });
    }
    if (r.error) return { stage, plan, sql, error: r.error };
    res = { ...r, interpretation: ["The plan format could not express this question, so the model wrote SQL directly. It ran read-only - check it below."] };
  }

  return { ...res, plan, stage };
}

/** The model rewrites the exact answer in plain words, from pre-formatted values.
 *  Called after the result is already on screen, so nobody waits for it. */
export async function summarizeOllama(base: string, model: string, question: string, r: OllamaAnswer): Promise<string | null> {
  try {
    const s = await ollamaChat(base, model, [{ role: "user", content: summaryPrompt(question, r.sql ?? "", r.columns ?? [], r.display ?? [], r.rows?.length ?? 0) }]);
    return s || null;
  } catch {
    return null;
  }
}
