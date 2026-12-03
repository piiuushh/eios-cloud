"use client";

import { useEffect, useMemo, useState } from "react";
import Chart, { fromResult } from "@/components/Chart";
import DataTable from "@/components/DataTable";
import { useMeta, type Result } from "@/components/useMeta";
import { niceDate } from "@/lib/format";

interface ViewRes extends Result { key: string; label: string; note?: string; kind: string; dataset: string; total: number; period: { key: string; start: string; end: string; label: string }; error?: string }

export default function ViewsPage() {
  const meta = useMeta();
  const [search, setSearch] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const [res, setRes] = useState<ViewRes | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("v");
    if (k) setKey(k);
  }, []);
  useEffect(() => {
    if (!key && meta?.views.length) setKey(meta.views[0].key);
  }, [meta, key]);
  useEffect(() => {
    if (!key) return;
    let live = true;
    setLoading(true);
    history.replaceState(null, "", `/views?v=${key}`);
    fetch(`/api/view?key=${key}`).then((r) => r.json()).then((d) => { if (live) { setRes(d); setLoading(false); } });
    return () => { live = false; };
  }, [key]);

  const groups = useMemo(() => {
    const s = search.toLowerCase();
    const vs = (meta?.views ?? []).filter((v) => !s || v.label.toLowerCase().includes(s) || v.domain.toLowerCase().includes(s));
    const out: Record<string, typeof vs> = {};
    for (const v of vs) (out[v.domain] ??= []).push(v);
    return out;
  }, [meta, search]);

  const labels = Object.fromEntries((meta?.metrics ?? []).map((m) => [m.key, m.label]));
  const chart = res && !res.error ? fromResult(res, labels) : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Saved views</h1>
          <p>Curated lists and breakdowns each team checks every week. Each view is a dataset, a period and filters; its figures come from the same KPI definitions as Pulse.</p>
        </div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: "minmax(240px, 300px) minmax(0, 1fr)", alignItems: "start" }}>
        <div className="card" style={{ position: "sticky", top: 16, maxHeight: "calc(100vh - 40px)", overflow: "auto" }}>
          <div style={{ padding: 10 }}>
            <input className="input" style={{ width: "100%" }} placeholder="Search views…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {Object.entries(groups).map(([domain, vs]) => (
            <div key={domain}>
              <div className="domain-title" style={{ padding: "10px 12px 4px", margin: 0 }}>{domain}</div>
              {vs.map((v) => (
                <button key={v.key} className={`list-btn ${key === v.key ? "on" : ""}`} onClick={() => setKey(v.key)}>
                  <div>{v.label}</div>
                  <div className="faint small">{v.kind === "list" ? "Row list" : "Breakdown"}</div>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div>
          {res && !res.error && (
            <div className="card">
              <div className="card-pad">
                <div className="row">
                  <h2 style={{ fontSize: 16 }}>{res.label}</h2>
                  <span className="spacer" />
                  {loading && <span className="faint small">Loading…</span>}
                </div>
                <div className="sub">
                  {res.period.key === "all" ? "All dates" : `${niceDate(res.period.start)} – ${niceDate(res.period.end)}`}
                  {res.kind === "list" ? ` · ${res.total.toLocaleString("en-IN")} matching rows${res.total > res.rows.length ? `, showing ${res.rows.length}` : ""}` : ""}
                </div>
                {res.note && <div className="notice" style={{ marginTop: 10 }}>{res.note}</div>}
                {chart && <div style={{ marginTop: 8 }}><Chart {...chart} /></div>}
              </div>
              <DataTable columns={res.columns} rows={res.rows} kinds={res.kinds} labels={labels} filename={res.key} />
            </div>
          )}
          {res?.error && <div className="notice">{res.error}</div>}
        </div>
      </div>
    </>
  );
}
