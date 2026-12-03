// Server-side Ollama engine, for deployments that point OLLAMA_URL at an
// Ollama they host (a VM, a GPU box, an internal server). Same pipeline as
// the browser engine: focused prompt -> SQL -> read-only run -> repair ->
// summary. Off unless OLLAMA_URL is set.
//
//   OLLAMA_URL      e.g. https://ollama.internal.example.com   (required to enable)
//   OLLAMA_MODEL    default qwen2.5-coder:3b
//   OLLAMA_HEADERS  optional JSON of extra headers your proxy needs, e.g. {"Authorization":"Bearer ..."}

import { chartHint, columnKinds, describe } from "./answer";
import { fmt } from "./format";
import { focusedPrompt } from "./llm";
import { compilePlan, planPrompt, planSchema } from "./planner";
import { extractSql, ollamaChat, repairPrompt, summaryPrompt, type ChatMsg } from "./ollamaShared";
import { capped, MAX_ROWS, validateReadOnly } from "./sqlguard";
import { runQuery, type Warehouse } from "./warehouse";

export function serverOllama(): { url: string; model: string; headers: Record<string, string> } | null {
  const url = process.env.OLLAMA_URL;
  if (!url) return null;
  let headers: Record<string, string> = {};
  try { headers = process.env.OLLAMA_HEADERS ? JSON.parse(process.env.OLLAMA_HEADERS) : {}; } catch { headers = {}; }
  return { url, model: process.env.OLLAMA_MODEL || "qwen2.5-coder:3b", headers };
}

export function runReadOnly(w: Warehouse, sql: string) {
  const v = validateReadOnly(sql);
  if (!v.ok) return { error: v.error } as const;
  try {
    const r = runQuery(w.db, capped(v.sql));
    const kinds = columnKinds(r.columns, r.rows);
    return {
      sql: v.sql, ...r, kinds, truncated: r.rows.length >= MAX_ROWS,
      display: r.rows.slice(0, 50).map((row) => row.map((x, i) => fmt(x, kinds[i]))),
      chart: chartHint(r.columns, r.rows), answer: describe(r.columns, r.rows),
    } as const;
  } catch (e) {
    return { error: `SQL error: ${e instanceof Error ? e.message : String(e)}` } as const;
  }
}

export async function askServerOllama(w: Warehouse, question: string) {
  const cfg = serverOllama();
  if (!cfg) throw new Error("Server-side Ollama is not configured (set OLLAMA_URL).");
  const t0 = Date.now();

  // Stage 1: the model fills a schema-constrained plan; we compile it.
  let plan: unknown = null;
  try {
    const raw = await ollamaChat(cfg.url, cfg.model, [{ role: "system", content: planPrompt(w.company, w.asOf) }, { role: "user", content: question }], { headers: cfg.headers, format: planSchema() });
    plan = JSON.parse(raw);
    const c = compilePlan(w.db, plan, w.asOf);
    if (!("error" in c)) {
      const res = runReadOnly(w, c.sql);
      if (!("error" in res)) {
        let answer = describe(res.columns, res.rows, { periodNote: c.period.label, metricKey: c.metricKeys[0] });
        try {
          const s = await ollamaChat(cfg.url, cfg.model, [{ role: "user", content: summaryPrompt(question, res.sql, res.columns, res.display, res.rows.length) }], { headers: cfg.headers });
          if (s) answer = s;
        } catch { /* keep deterministic summary */ }
        return {
          engine: "ollama-server", model: cfg.model, question, plan, sql: res.sql, columns: res.columns, rows: res.rows, kinds: res.kinds,
          chart: res.chart, truncated: res.truncated, answer, ms: Date.now() - t0,
          interpretation: [`${cfg.model} understood the question; EIOS compiled it through the official KPI definitions.`, ...c.interpretation],
        };
      }
    }
  } catch { /* fall through to free-form SQL */ }

  // Stage 2: free-form SQL from a focused prompt, run read-only, with repair.
  const fp = focusedPrompt(w, question);
  const messages: ChatMsg[] = [{ role: "system", content: fp.system }, { role: "user", content: question }];
  let sql = extractSql(await ollamaChat(cfg.url, cfg.model, messages, { headers: cfg.headers }));
  let res = runReadOnly(w, sql);
  for (let i = 0; "error" in res && i < 2; i++) {
    messages.push({ role: "assistant", content: sql }, { role: "user", content: repairPrompt(res.error!) });
    sql = extractSql(await ollamaChat(cfg.url, cfg.model, messages, { headers: cfg.headers }));
    res = runReadOnly(w, sql);
  }
  if ("error" in res) return { engine: "ollama-server", model: cfg.model, question, plan, sql, error: res.error };
  let answer = res.answer;
  try {
    const s = await ollamaChat(cfg.url, cfg.model, [{ role: "user", content: summaryPrompt(question, res.sql, res.columns, res.display, res.rows.length) }], { headers: cfg.headers });
    if (s) answer = s;
  } catch { /* keep deterministic summary */ }
  return {
    engine: "ollama-server", model: cfg.model, question, sql: res.sql, columns: res.columns, rows: res.rows, kinds: res.kinds,
    chart: res.chart, truncated: res.truncated, answer, ms: Date.now() - t0,
    interpretation: [`Written by ${cfg.model} on the server's Ollama, starting from the built-in engine's draft. Ran read-only.`],
  };
}
