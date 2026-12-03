"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Chart, { fromResult } from "@/components/Chart";
import DataTable from "@/components/DataTable";
import { DEFAULT_OLLAMA_URL, chat, ollamaStatus, summaryPrompt, type OllamaStatus } from "@/components/ollama";
import { useMeta, type Result } from "@/components/useMeta";

type Engine = "builtin" | "ollama";

interface Turn extends Partial<Result> {
  id: number;
  question: string;
  engine: Engine | "edited";
  status: "running" | "done" | "error";
  step?: string;
  answer?: string;
  sql?: string;
  interpretation?: string[];
  confidence?: string;
  error?: string;
  suggestions?: string[];
  ms?: number;
  model?: string;
  truncated?: boolean;
}

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json() as Promise<T>;
}

function choose(models: string[]): string {
  const order = ["qwen2.5-coder", "sqlcoder", "qwen2.5", "llama3.1", "llama3.2", "mistral", "gemma"];
  for (const fam of order) {
    const hit = models.filter((m) => m.startsWith(fam)).sort((a, b) => b.localeCompare(a))[0];
    if (hit) return hit;
  }
  return models[0] ?? "";
}

function TurnCard({ t, metricLabels, onRerun }: { t: Turn; metricLabels: Record<string, string>; onRerun: (id: number, sql: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(t.sql ?? "");
  useEffect(() => setDraft(t.sql ?? ""), [t.sql]);
  const chart = t.columns && t.rows && t.kinds ? fromResult({ columns: t.columns, rows: t.rows, kinds: t.kinds, chart: t.chart }, metricLabels) : null;
  const badge = t.engine === "builtin" ? "Built-in engine" : t.engine === "ollama" ? `Ollama · ${t.model}` : "Edited SQL";

  return (
    <div className="card turn">
      <div className="card-pad">
        <div className="row">
          <div className="turn-q">{t.question}</div>
          <span className="spacer" />
          <span className="badge badge-accent">{badge}</span>
          {t.confidence && <span className="badge">{t.confidence} confidence</span>}
        </div>

        {t.status === "running" && <div className="turn-a faint">{t.step ?? "Working…"}</div>}
        {t.status === "error" && (
          <div className="turn-a">
            <span className="error">{t.error}</span>
            {t.suggestions && <div className="small faint" style={{ marginTop: 8 }}>Try: {t.suggestions.join(" · ")}</div>}
          </div>
        )}
        {t.status === "done" && (
          <>
            <div className="turn-a">{t.answer}</div>
            {t.ms !== undefined && <div className="faint small">{t.rows?.length ?? 0} row{t.rows?.length === 1 ? "" : "s"}{t.truncated ? " (capped)" : ""} · {t.ms} ms</div>}
            {t.interpretation && t.interpretation.length > 0 && <ul className="interp">{t.interpretation.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          </>
        )}

        {chart && t.status === "done" && <div style={{ marginTop: 10 }}><Chart {...chart} /></div>}

        {t.sql && (
          <details className="sql" open={editing}>
            <summary>SQL that produced this answer</summary>
            {editing ? (
              <>
                <textarea className="textarea" rows={Math.min(14, draft.split("\n").length + 1)} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="btn btn-sm btn-primary" onClick={() => { onRerun(t.id, draft); setEditing(false); }}>Run edited SQL</button>
                  <button className="btn btn-sm" onClick={() => { setDraft(t.sql ?? ""); setEditing(false); }}>Cancel</button>
                  <span className="faint small">Read-only: only SELECT runs.</span>
                </div>
              </>
            ) : (
              <>
                <pre className="code">{t.sql}</pre>
                <div className="row">
                  <button className="btn btn-sm" onClick={() => setEditing(true)}>Edit and re-run</button>
                  <button className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(t.sql ?? "")}>Copy</button>
                </div>
              </>
            )}
          </details>
        )}
      </div>
      {t.status === "done" && t.columns && t.rows && t.kinds && t.rows.length > 1 && (
        <DataTable columns={t.columns} rows={t.rows} kinds={t.kinds} labels={metricLabels} filename="eios-answer" maxHeight={320} />
      )}
    </div>
  );
}

export default function AskPage() {
  const meta = useMeta();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [engine, setEngine] = useState<Engine>("builtin");
  const [url, setUrl] = useState(DEFAULT_OLLAMA_URL);
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [model, setModel] = useState("");
  const idRef = useRef(1);
  const ctxRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const metricLabels = Object.fromEntries((meta?.metrics ?? []).map((m) => [m.key, m.label]));

  useEffect(() => {
    setEngine((store.get("eios.engine") as Engine) || "builtin");
    setUrl(store.get("eios.ollamaUrl") || DEFAULT_OLLAMA_URL);
  }, []);

  const check = useCallback(async (base: string) => {
    setStatus(null);
    const s = await ollamaStatus(base);
    setStatus(s);
    if (s.ok) setModel((cur) => (cur && s.models.includes(cur) ? cur : store.get("eios.model") && s.models.includes(store.get("eios.model")!) ? store.get("eios.model")! : choose(s.models)));
  }, []);
  useEffect(() => { check(url); }, [url, check]);

  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const runOllama = async (id: number, question: string) => {
    if (!status?.ok || !model) throw new Error("Ollama is not reachable from this browser. Start Ollama, pull a model, and check the URL in the panel on the right.");
    update(id, { step: "Loading schema and KPI definitions…", model });
    if (!ctxRef.current) ctxRef.current = ((await (await fetch("/api/ask/context")).json()) as { prompt: string }).prompt;
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: ctxRef.current },
      { role: "user", content: question },
    ];
    const t0 = performance.now();
    update(id, { step: `Asking ${model} to write SQL (runs on your machine)…` });
    let sql = await chat(url, model, messages);
    type SqlRes = Result & { error?: string; sql?: string; answer?: string; truncated?: boolean };
    let res = await post<SqlRes>("/api/sql", { sql });
    for (let attempt = 0; res.error && attempt < 2; attempt++) {
      update(id, { step: `The query failed (${res.error}). Asking the model to fix it…` });
      messages.push({ role: "assistant", content: sql }, { role: "user", content: `That query failed: ${res.error}\nReply with a corrected SQLite SELECT only.` });
      sql = await chat(url, model, messages);
      res = await post<SqlRes>("/api/sql", { sql });
    }
    if (res.error) {
      update(id, { status: "error", error: res.error, sql });
      return;
    }
    update(id, { step: "Summarising the result…", sql: res.sql, columns: res.columns, rows: res.rows, kinds: res.kinds, chart: res.chart });
    let answer = res.answer ?? "";
    try {
      const s = await chat(url, model, [{ role: "user", content: summaryPrompt(question, res.sql ?? sql, res.columns, res.rows) }], 4096);
      if (s) answer = s.replace(/^answer:\s*/i, "");
    } catch { /* keep the deterministic summary */ }
    update(id, {
      status: "done", answer, sql: res.sql, columns: res.columns, rows: res.rows, kinds: res.kinds, chart: res.chart,
      truncated: res.truncated, ms: Math.round(performance.now() - t0),
      interpretation: ["Generated by a local model. The SQL ran read-only against the warehouse - check it below before relying on the number."],
    });
  };

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text) return;
    const id = idRef.current++;
    setTurns((ts) => [...ts, { id, question: text, engine, status: "running" }]);
    setQ("");
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    try {
      if (engine === "ollama") await runOllama(id, text);
      else {
        const r = await post<Turn & { error?: string }>("/api/ask", { question: text });
        if (r.error) update(id, { status: "error", error: r.error, suggestions: r.suggestions });
        else update(id, { ...r, id, engine: "builtin", status: "done" });
      }
    } catch (e) {
      update(id, { status: "error", error: e instanceof Error ? e.message : String(e) });
    }
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 80);
  };

  const rerun = async (id: number, sql: string) => {
    update(id, { status: "running", step: "Running your SQL…", engine: "edited" });
    const t0 = performance.now();
    const r = await post<Result & { error?: string; sql?: string; answer?: string; truncated?: boolean }>("/api/sql", { sql });
    if (r.error) update(id, { status: "error", error: r.error, sql });
    else update(id, { status: "done", sql: r.sql, columns: r.columns, rows: r.rows, kinds: r.kinds, chart: r.chart, answer: r.answer, truncated: r.truncated, ms: Math.round(performance.now() - t0), interpretation: ["You edited this query; it ran read-only."], confidence: undefined });
  };

  const setEng = (e: Engine) => { setEngine(e); store.set("eios.engine", e); };
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ask the warehouse</h1>
          <p>Plain English in, SQL out, answer back - over all eight sources at once. Every answer shows the exact SQL it ran, and you can edit it.</p>
        </div>
      </div>

      <div className="ask-layout">
        <div>
          {turns.length === 0 && (
            <div className="card card-pad" style={{ marginBottom: 14 }}>
              <h3>Try one of these</h3>
              <div className="row" style={{ marginTop: 10, gap: 8 }}>
                {(meta?.suggestions ?? []).map((s) => <button key={s} className="chip" onClick={() => ask(s)}>{s}</button>)}
              </div>
            </div>
          )}
          {turns.map((t) => <TurnCard key={t.id} t={t} metricLabels={metricLabels} onRerun={rerun} />)}
          <div ref={bottomRef} />
          <form className="card ask-box" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            <textarea rows={1} value={q} placeholder="e.g. Which region grew revenue fastest this quarter?" aria-label="Question"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(q); } }} />
            <button className="btn btn-primary" type="submit" disabled={!q.trim()}>Ask</button>
          </form>
        </div>

        <aside className="grid" style={{ gap: 14 }}>
          <div className="card card-pad">
            <h3>Engine</h3>
            <div className="seg" style={{ marginTop: 10, width: "100%" }}>
              <button style={{ flex: 1 }} className={engine === "builtin" ? "on" : ""} onClick={() => setEng("builtin")}>Built-in</button>
              <button style={{ flex: 1 }} className={engine === "ollama" ? "on" : ""} onClick={() => setEng("ollama")}>Ollama (local)</button>
            </div>
            {engine === "builtin" ? (
              <p className="small muted" style={{ marginBottom: 0 }}>
                A rule-based parser maps your question onto the official KPI definitions, periods and filters, then compiles SQL.
                No model, no key, instant - and its numbers always match the dashboard. Best for KPI questions.
              </p>
            ) : (
              <div className="small" style={{ marginTop: 10 }}>
                <p className="muted" style={{ marginTop: 0 }}>
                  A model on <b>your</b> computer writes the SQL - free-form questions, joins across sources. Your browser talks to Ollama directly; the server only receives the SQL, and runs it read-only.
                </p>
                <label className="faint">Ollama URL</label>
                <div className="row" style={{ marginTop: 4 }}>
                  <input className="input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => store.set("eios.ollamaUrl", url)} />
                  <button className="btn btn-sm" onClick={() => check(url)}>Check</button>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <span className={`dot ${status?.ok ? "dot-good" : status ? "dot-bad" : ""}`} />
                  <span>{status === null ? "Checking…" : status.ok ? `Connected · ${status.models.length} model${status.models.length === 1 ? "" : "s"}` : "Not reachable"}</span>
                </div>
                {status?.ok && status.models.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <label className="faint">Model</label>
                    <select className="select" style={{ width: "100%", marginTop: 4 }} value={model} onChange={(e) => { setModel(e.target.value); store.set("eios.model", e.target.value); }}>
                      {status.models.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                )}
                {status?.ok && status.models.length === 0 && <div className="notice" style={{ marginTop: 8 }}>Ollama is running but has no models. Run <code>ollama pull qwen2.5-coder:3b</code>.</div>}
                {status && !status.ok && (
                  <div className="notice" style={{ marginTop: 8 }}>
                    <div>1. Install Ollama from ollama.com</div>
                    <div>2. <code>ollama pull qwen2.5-coder:3b</code></div>
                    {origin && !origin.startsWith("http://localhost") && <div>3. Allow this site: set <code>OLLAMA_ORIGINS={origin}</code> and restart Ollama</div>}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="card card-pad small">
            <h3>Good to know</h3>
            <ul className="interp" style={{ marginTop: 8 }}>
              <li>&ldquo;This year&rdquo; means the fiscal year, April to March. Data runs to {meta ? meta.asOf : "the snapshot date"}.</li>
              <li>&ldquo;vs last year&rdquo; compares the same days last year, not the whole year.</li>
              <li>Headcount, MRR and AR are positions: trends evaluate them at each month end.</li>
              <li>All data is dummy data for a fictional company.</li>
            </ul>
          </div>
        </aside>
      </div>
    </>
  );
}
