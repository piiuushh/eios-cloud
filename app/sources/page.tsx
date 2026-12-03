"use client";

import { useEffect, useState } from "react";
import DataTable from "@/components/DataTable";
import { loadMeta, useMeta, type Meta, type Result, type SourceInfo } from "@/components/useMeta";
import { niceDate } from "@/lib/format";

const SYS: Record<SourceInfo["system"], { tag: string; bg: string; fg: string }> = {
  excel: { tag: "XL", bg: "#1d6f42", fg: "#fff" },
  "google-sheets": { tag: "GS", bg: "#188038", fg: "#fff" },
  "aws-s3": { tag: "S3", bg: "#d97a00", fg: "#fff" },
  "azure-blob": { tag: "AZ", bg: "#0067b8", fg: "#fff" },
};

function Lineage({ meta }: { meta: Meta }) {
  const src = meta.sources;
  const rowH = 34, top = 30, h = top + src.length * rowH + 10;
  const midY = top + (src.length * rowH) / 2 - 4;
  const outs = ["Pulse", "Saved views", "Pivot", "Ask (English → SQL)"];
  return (
    <svg className="lineage" viewBox={`0 0 960 ${h}`} role="img" aria-label="Data lineage: eight sources across four systems flow through extract and normalise into one SQLite warehouse that feeds every page">
      <text x="10" y="16" fontSize="11" fill="var(--text-3)" letterSpacing="0.08em">SOURCE SYSTEMS</text>
      <text x="420" y="16" fontSize="11" fill="var(--text-3)" letterSpacing="0.08em">PIPELINE</text>
      <text x="770" y="16" fontSize="11" fill="var(--text-3)" letterSpacing="0.08em">CONSUMERS</text>
      {src.map((s, i) => {
        const y = top + i * rowH;
        const sys = SYS[s.system];
        return (
          <g key={s.id}>
            <rect x="10" y={y} width="300" height="26" rx="6" fill="var(--surface-2)" stroke="var(--border)" />
            <rect x="16" y={y + 4} width="18" height="18" rx="4" fill={sys.bg} />
            <text x="25" y={y + 16.5} fontSize="8.5" fontWeight="700" fill={sys.fg} textAnchor="middle">{sys.tag}</text>
            <text x="42" y={y + 17} fontSize="12" fill="var(--text)">{s.title}</text>
            <text x="302" y={y + 17} fontSize="11" fill="var(--text-3)" textAnchor="end">{s.quality.rowsLoaded.toLocaleString("en-IN")} rows</text>
            <path d={`M310 ${y + 13} C 360 ${y + 13}, 360 ${midY + 20}, 400 ${midY + 20}`} fill="none" stroke={s.error ? "var(--bad)" : "var(--border-strong)"} strokeWidth="1.5" />
          </g>
        );
      })}
      <rect x="400" y={midY - 20} width="150" height="80" rx="8" fill="var(--surface)" stroke="var(--accent)" />
      <text x="475" y={midY + 6} fontSize="12.5" fontWeight="600" fill="var(--text)" textAnchor="middle">Extract</text>
      <text x="475" y={midY + 24} fontSize="12.5" fontWeight="600" fill="var(--text)" textAnchor="middle">→ normalise</text>
      <text x="475" y={midY + 44} fontSize="10.5" fill="var(--text-3)" textAnchor="middle">types · names · dates</text>
      <path d={`M550 ${midY + 20} L 590 ${midY + 20}`} stroke="var(--accent)" strokeWidth="1.8" />
      <rect x="590" y={midY - 20} width="140" height="80" rx="8" fill="var(--accent-soft)" stroke="var(--accent)" />
      <text x="660" y={midY + 6} fontSize="12.5" fontWeight="600" fill="var(--accent)" textAnchor="middle">SQLite warehouse</text>
      <text x="660" y={midY + 24} fontSize="10.5" fill="var(--text-2)" textAnchor="middle">{meta.tables.length} tables</text>
      <text x="660" y={midY + 42} fontSize="10.5" fill="var(--text-2)" textAnchor="middle">{meta.metrics.length} KPI definitions</text>
      {outs.map((o, i) => {
        const y = midY - 40 + i * 38;
        return (
          <g key={o}>
            <path d={`M730 ${midY + 20} C 750 ${midY + 20}, 750 ${y + 13}, 770 ${y + 13}`} fill="none" stroke="var(--border-strong)" strokeWidth="1.5" />
            <rect x="770" y={y} width="180" height="26" rx="6" fill="var(--surface-2)" stroke="var(--border)" />
            <text x="782" y={y + 17} fontSize="12" fill="var(--text)">{o}</text>
          </g>
        );
      })}
    </svg>
  );
}

function SourceCard({ s }: { s: SourceInfo }) {
  const q = s.quality;
  const sys = SYS[s.system];
  const fixes: string[] = [];
  if (q.blankRowsDropped) fixes.push(`${q.blankRowsDropped} blank rows dropped`);
  if (q.moneyTextParsed) fixes.push(`${q.moneyTextParsed} text amounts parsed`);
  if (q.nullTokens) fixes.push(`${q.nullTokens} 'NA'/'-' cells nulled`);
  if (q.datesFromText) fixes.push(`${q.datesFromText} text dates parsed`);
  if (q.namesMatched) fixes.push(`${q.namesMatched.toLocaleString("en-IN")} names matched to master`);
  if (q.unpivotedCells) fixes.push(`${q.unpivotedCells.toLocaleString("en-IN")} month cells unpivoted`);
  return (
    <div className="card source-card">
      <div className="row">
        <span className="sys"><span className="sys-logo" style={{ background: sys.bg, color: sys.fg }}>{sys.tag}</span>{s.systemLabel}</span>
        <span className="spacer" />
        <span className="badge">{s.domain}</span>
        <span className={`badge ${s.mode === "live" ? "badge-accent" : ""}`}>{s.mode === "live" ? "Live" : "Bundled"}</span>
      </div>
      <div><b>{s.title}</b> <span className="faint">→ table <code>{s.dataset}</code></span></div>
      {s.error ? <div className="error small">{s.error}</div> : null}
      <dl className="kv">
        <dt>Location</dt><dd className="small" style={{ wordBreak: "break-all" }}>{s.location}</dd>
        <dt>Format</dt><dd>{s.format}</dd>
        <dt>Owner</dt><dd>{s.owner}</dd>
        <dt>Rows</dt><dd>{q.rowsRead.toLocaleString("en-IN")} read → {q.rowsLoaded.toLocaleString("en-IN")} loaded</dd>
        <dt>Size · time</dt><dd>{(s.bytes / 1024).toFixed(0)} KB · {s.ms} ms</dd>
        <dt>Live mode</dt><dd className="small">set <code>{s.envVar}</code></dd>
      </dl>
      <div className="small faint">Known quirks of this source</div>
      <div className="fixes">{s.conventions.map((c) => <span className="fix" key={c}>{c}</span>)}</div>
      {fixes.length > 0 && <>
        <div className="small faint">What the pipeline fixed on the last sync</div>
        <div className="fixes">{fixes.map((f) => <span className="fix" key={f} style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>{f}</span>)}</div>
      </>}
    </div>
  );
}

export default function SourcesPage() {
  const initial = useMeta();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [table, setTable] = useState("sales");
  const [sample, setSample] = useState<Result | null>(null);
  useEffect(() => { if (initial) setMeta(initial); }, [initial]);
  useEffect(() => {
    let live = true;
    fetch(`/api/table?name=${table}`).then((r) => r.json()).then((d) => live && setSample(d));
    return () => { live = false; };
  }, [table]);

  const sync = async () => {
    setSyncing(true);
    await fetch("/api/sync", { method: "POST" });
    setMeta(await loadMeta(true));
    setSyncing(false);
  };

  const t = meta?.tables.find((x) => x.name === table);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Data sources</h1>
          <p>Eight datasets kept by six teams in four systems. Each sync pulls every source in its native format, fixes what that system gets wrong, and loads one warehouse that every page reads.</p>
        </div>
        <div className="row">
          {meta && <span className="faint small">Last sync {new Date(meta.builtAt).toLocaleTimeString("en-IN")} · {meta.buildMs} ms</span>}
          <button className="btn btn-primary" onClick={sync} disabled={syncing}>{syncing ? "Syncing…" : "Sync all sources"}</button>
        </div>
      </div>

      {meta && (
        <>
          <div className="card card-pad" style={{ marginBottom: 16 }}>
            <h3>Lineage</h3>
            <div className="sub">Every number on every page traces back to one of these files. Data snapshot: {niceDate(meta.asOf)}.</div>
            <div style={{ marginTop: 10 }}><Lineage meta={meta} /></div>
          </div>
          <div className="notice" style={{ marginBottom: 16 }}>
            This demo bundles dummy files that imitate each system&apos;s export. Point any connector at a real file by setting its env var to a URL - a published Google Sheet CSV link, a pre-signed S3 URL, an Azure SAS URL or a hosted .xlsx - and the same pipeline reads it. No SDKs or API keys involved.
          </div>
          <div className="grid grid-2" style={{ marginBottom: 22 }}>
            {meta.sources.map((s) => <SourceCard key={s.id} s={s} />)}
          </div>

          <h2 className="domain-title">Warehouse tables</h2>
          <div className="card">
            <div className="card-pad">
              <div className="row" style={{ gap: 6 }}>
                {meta.tables.map((x) => (
                  <button key={x.name} className="chip" onClick={() => setTable(x.name)}
                    style={table === x.name ? { borderColor: "var(--accent)", color: "var(--accent)", background: "var(--accent-soft)" } : undefined}>
                    {x.name} <span className="faint">{x.rows.toLocaleString("en-IN")}</span>
                  </button>
                ))}
              </div>
              {t && (
                <div className="small muted" style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: "4px 14px" }}>
                  {t.columns.map((c) => <span key={c.name} style={{ whiteSpace: "nowrap" }}><code>{c.name}</code> <span className="faint">{c.type.toLowerCase()}</span></span>)}
                </div>
              )}
            </div>
            {sample && sample.columns && <DataTable columns={sample.columns} rows={sample.rows} kinds={sample.kinds} filename={`${table}-sample`} maxHeight={360} />}
          </div>
        </>
      )}
      {!meta && <div className="faint">Loading…</div>}
    </>
  );
}
