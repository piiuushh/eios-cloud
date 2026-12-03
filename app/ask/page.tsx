"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Chart, { fromResult } from "@/components/Chart";
import DataTable from "@/components/DataTable";
import { DEFAULT_OLLAMA_URL, askOllama, chooseModel, ollamaStatus, summarizeOllama, type OllamaStatus } from "@/components/ollama";
import { useMeta, type Result } from "@/components/useMeta";

type Engine = "ollama" | "server" | "builtin";

interface Turn extends Partial<Result> {
  id: number;
  question: string;
  engine: Engine | "edited";
  status: "running" | "done" | "error";
  step?: string;
  answer?: string;
  sql?: string;
  plan?: unknown;
  stage?: "plan" | "sql";
  interpretation?: string[];
  confidence?: string;
  error?: string;
  suggestions?: string[];
  ms?: number;
  model?: string;
  truncated?: boolean;
  summarizing?: boolean;
}

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json() as Promise<T>;
}

function TurnCard({ t, metricLabels, onRerun }: { t: Turn; metricLabels: Record<string, string>; onRerun: (id: number, sql: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(t.sql ?? "");
  useEffect(() => setDraft(t.sql ?? ""), [t.sql]);
  const chart = t.columns && t.rows && t.kinds ? fromResult({ columns: t.columns, rows: t.rows, kinds: t.kinds, chart: t.chart }, metricLabels) : null;
  const badge = t.engine === "builtin" ? "Built-in engine" : t.engine === "ollama" ? `Ollama · ${t.model} · your machine` : t.engine === "server" ? `Ollama · ${t.model} · server` : "Edited SQL";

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
            {t.ms !== undefined && <div className="faint small">{t.rows?.length ?? 0} row{t.rows?.length === 1 ? "" : "s"}{t.truncated ? " (capped)" : ""} · {(t.ms / 1000).toFixed(1)} s{t.summarizing ? ` · ${t.model} is phrasing the answer…` : ""}</div>}
            {t.interpretation && t.interpretation.length > 0 && <ul className="interp">{t.interpretation.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          </>
        )}

        {chart && t.status === "done" && <div style={{ marginTop: 10 }}><Chart {...chart} /></div>}

        {t.plan != null && (
          <details className="sql">
            <summary>What the model understood (query plan)</summary>
            <pre className="code">{JSON.stringify(t.plan, null, 2)}</pre>
          </details>
        )}
        {t.sql && (
          <details className="sql" open={editing}>
            <summary>SQL that produced this answer</summary>
            {editing ? (
              <>
                <textarea className="textarea" rows={Math.min(16, draft.split("\n").length + 1)} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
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
  const [server, setServer] = useState<{ available: boolean; model: string | null } | null>(null);
  const [model, setModel] = useState("");
  const idRef = useRef(1);
  const bottomRef = useRef<HTMLDivElement>(null);
  const metricLabels = Object.fromEntries((meta?.metrics ?? []).map((m) => [m.key, m.label]));

  // Pick the engine: the viewer's own Ollama if reachable, else a server
  // Ollama if this deployment has one, else the built-in parser. An explicit
  // choice the viewer made earlier wins.
  const detect = useCallback(async (base: string) => {
    setStatus(null);
    const [s, srv] = await Promise.all([
      ollamaStatus(base),
      fetch("/api/ask/ollama").then((r) => r.json()).catch(() => ({ available: false, model: null })),
    ]);
    setStatus(s);
    setServer(srv);
    if (s.ok) {
      const saved = store.get("eios.model");
      setModel(saved && s.models.includes(saved) ? saved : chooseModel(s.models));
    }
    const chosen = store.get("eios.engine") as Engine | null;
    const localOk = s.ok && s.models.length > 0;
    if (chosen === "builtin") setEngine("builtin");
    else if (chosen === "ollama" && localOk) setEngine("ollama");
    else if (chosen === "server" && srv.available) setEngine("server");
    else setEngine(localOk ? "ollama" : srv.available ? "server" : "builtin");
  }, []);

  useEffect(() => {
    const saved = store.get("eios.ollamaUrl") || DEFAULT_OLLAMA_URL;
    setUrl(saved);
    detect(saved);
  }, [detect]);

  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const scroll = () => setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 60);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text) return;
    const id = idRef.current++;
    setTurns((ts) => [...ts, { id, question: text, engine, status: "running", model: engine === "server" ? server?.model ?? "" : model }]);
    setQ("");
    scroll();
    const t0 = performance.now();
    try {
      if (engine === "ollama") {
        const r = await askOllama(url, model, text, (step) => update(id, { step }));
        if (r.error) update(id, { status: "error", error: r.error, sql: r.sql, plan: r.plan });
        else {
          update(id, {
            status: "done", answer: r.answer, sql: r.sql, plan: r.plan, stage: r.stage, columns: r.columns, rows: r.rows, kinds: r.kinds, chart: r.chart,
            truncated: r.truncated, ms: Math.round(performance.now() - t0), summarizing: true,
            interpretation: r.stage === "plan" ? [`${model} understood the question; EIOS compiled it through the official KPI definitions.`, ...(r.interpretation ?? [])] : r.interpretation,
          });
          scroll();
          const s = await summarizeOllama(url, model, text, r);
          update(id, s ? { answer: s, summarizing: false } : { summarizing: false });
        }
      } else if (engine === "server") {
        update(id, { step: `${server?.model} is working on the server's Ollama…` });
        const r = await post<Turn & { error?: string }>("/api/ask/ollama", { question: text });
        if (r.error) update(id, { status: "error", error: r.error, sql: r.sql, plan: r.plan });
        else update(id, { ...r, id, engine: "server", status: "done", ms: Math.round(performance.now() - t0) });
      } else {
        const r = await post<Turn & { error?: string }>("/api/ask", { question: text });
        if (r.error) update(id, { status: "error", error: r.error, suggestions: r.suggestions });
        else update(id, { ...r, id, engine: "builtin", status: "done", ms: Math.round(performance.now() - t0) });
      }
    } catch (e) {
      update(id, { status: "error", error: e instanceof Error ? e.message : String(e) });
    }
    scroll();
  };

  const rerun = async (id: number, sql: string) => {
    update(id, { status: "running", step: "Running your SQL…", engine: "edited" });
    const t0 = performance.now();
    const r = await post<Result & { error?: string; sql?: string; answer?: string; truncated?: boolean }>("/api/sql", { sql });
    if (r.error) update(id, { status: "error", error: r.error, sql });
    else update(id, { status: "done", sql: r.sql, columns: r.columns, rows: r.rows, kinds: r.kinds, chart: r.chart, answer: r.answer, truncated: r.truncated, ms: Math.round(performance.now() - t0), interpretation: ["You edited this query; it ran read-only."], confidence: undefined });
  };

  const choose = (e: Engine) => { setEngine(e); store.set("eios.engine", e); };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const localOk = !!status?.ok && status.models.length > 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ask the warehouse</h1>
          <p>Plain English in, SQL out, answer back - over all eight sources at once. A local model (Ollama) reads the question; every answer shows what it understood and the exact SQL that ran.</p>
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
            <textarea rows={1} value={q} placeholder="e.g. Which 5 customers raised the most tickets this year, and what revenue did they bring?" aria-label="Question"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(q); } }} />
            <button className="btn btn-primary" type="submit" disabled={!q.trim() || (engine === "ollama" && !model)}>Ask</button>
          </form>
        </div>

        <aside className="grid" style={{ gap: 14 }}>
          <div className="card card-pad">
            <h3>Engine</h3>
            <div className="grid" style={{ gap: 6, marginTop: 10 }}>
              <button className={`list-btn ${engine === "ollama" ? "on" : ""}`} style={{ border: "1px solid var(--border)", borderRadius: 8 }} onClick={() => choose("ollama")} disabled={!localOk}>
                <div className="row"><span className={`dot ${localOk ? "dot-good" : status ? "dot-bad" : ""}`} /><b>Ollama · this computer</b></div>
                <div className="faint small">{status === null ? "Checking…" : localOk ? `${status.models.length} local model${status.models.length === 1 ? "" : "s"} found` : status.ok ? "Running, but no local model" : "Not reachable from this browser"}</div>
              </button>
              {server?.available && (
                <button className={`list-btn ${engine === "server" ? "on" : ""}`} style={{ border: "1px solid var(--border)", borderRadius: 8 }} onClick={() => choose("server")}>
                  <div className="row"><span className="dot dot-good" /><b>Ollama · server</b></div>
                  <div className="faint small">{server.model} hosted for this deployment</div>
                </button>
              )}
              <button className={`list-btn ${engine === "builtin" ? "on" : ""}`} style={{ border: "1px solid var(--border)", borderRadius: 8 }} onClick={() => choose("builtin")}>
                <div className="row"><span className="dot dot-good" /><b>Built-in parser</b></div>
                <div className="faint small">No model - instant, KPI questions</div>
              </button>
            </div>

            {engine === "ollama" && localOk && (
              <div style={{ marginTop: 12 }}>
                <label className="faint small">Model</label>
                <select className="select" style={{ width: "100%", marginTop: 4 }} value={model} onChange={(e) => { setModel(e.target.value); store.set("eios.model", e.target.value); }}>
                  {status!.models.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <p className="small muted" style={{ marginBottom: 0 }}>
                  The model reads your question and returns a structured plan (KPIs, breakdown, period, filters); EIOS compiles it through the official KPI definitions. If the plan can&apos;t express the question, the model writes SQL itself. Your browser talks to Ollama directly; the server only runs SQL, read-only.
                </p>
              </div>
            )}

            <details style={{ marginTop: 12 }} open={!localOk && status !== null}>
              <summary className="small" style={{ cursor: "pointer" }}>Ollama connection</summary>
              <div className="small" style={{ marginTop: 8 }}>
                <label className="faint">Ollama URL</label>
                <div className="row" style={{ marginTop: 4 }}>
                  <input className="input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => store.set("eios.ollamaUrl", url)} />
                  <button className="btn btn-sm" onClick={() => detect(url)}>Check</button>
                </div>
                {status && !localOk && (
                  <div className="notice" style={{ marginTop: 8 }}>
                    <div>1. Install Ollama from ollama.com and keep it running</div>
                    <div>2. <code>ollama pull qwen2.5-coder:3b</code></div>
                    {origin && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(origin) && <div>3. Allow this site: set <code>OLLAMA_ORIGINS={origin}</code>, then quit and reopen Ollama</div>}
                  </div>
                )}
              </div>
            </details>
          </div>
          <div className="card card-pad small">
            <h3>Good to know</h3>
            <ul className="interp" style={{ marginTop: 8 }}>
              <li>&ldquo;This year&rdquo; means the fiscal year, April to March. Data runs to {meta ? meta.asOf : "the snapshot date"}.</li>
              <li>&ldquo;vs last year&rdquo; compares the same days last year, not the whole year.</li>
              <li>Headcount, MRR and AR are positions: trends evaluate them at each month end.</li>
              <li>The first Ollama question loads the model and can take a minute on a laptop CPU; later ones take seconds.</li>
              <li>All data is dummy data for a fictional company.</li>
            </ul>
          </div>
        </aside>
      </div>
    </>
  );
}
