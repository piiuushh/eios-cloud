"use client";

import { useEffect, useMemo, useState } from "react";
import Chart, { fromResult } from "@/components/Chart";
import DataTable from "@/components/DataTable";
import { useMeta, type Result } from "@/components/useMeta";
import { niceDate } from "@/lib/format";

const DATASETS: [string, string][] = [
  ["sales", "Sales orders"], ["opportunities", "CRM opportunities"], ["subscriptions", "Subscriptions"], ["invoices", "Invoices"],
  ["opex", "Opex"], ["employees", "Employees"], ["campaigns", "Campaigns"], ["tickets", "Support tickets"],
];
const PERIODS: [string, string][] = [["fy_ytd", "This FY to date"], ["qtd", "Quarter to date"], ["mtd", "Month to date"], ["last_3m", "Last 3 months"], ["last_fy", "Last FY"], ["all", "All time"]];

export default function PivotPage() {
  const meta = useMeta();
  const [dataset, setDataset] = useState("sales");
  const [groupBy, setGroupBy] = useState("region");
  const [metrics, setMetrics] = useState<string[]>(["revenue", "orders", "gross_margin_pct"]);
  const [period, setPeriod] = useState("fy_ytd");
  const [res, setRes] = useState<(Result & { period: { start: string; end: string; key: string }; error?: string }) | null>(null);

  const available = useMemo(() => (meta?.metrics ?? []).filter((m) => m.dataset === dataset), [meta, dataset]);
  const hasBalance = available.some((m) => m.kind === "balance");
  const dims = useMemo(() => {
    const d = meta?.dimensions[dataset] ?? [];
    return hasBalance && !d.some((x) => x.column === "event_month") ? [...d, { column: "__month_end", label: "Month end (trend)" }] : d;
  }, [meta, dataset, hasBalance]);

  const changeDataset = (ds: string) => {
    setDataset(ds);
    const ms = (meta?.metrics ?? []).filter((m) => m.dataset === ds);
    setMetrics(ms.slice(0, 2).map((m) => m.key));
    setGroupBy(meta?.dimensions[ds]?.[0]?.column ?? "");
  };

  useEffect(() => {
    if (!metrics.length || !groupBy) return;
    let live = true;
    fetch("/api/pivot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dataset, groupBy, metrics, period }) })
      .then((r) => r.json()).then((d) => live && setRes(d));
    return () => { live = false; };
  }, [dataset, groupBy, metrics, period]);

  const labels = Object.fromEntries((meta?.metrics ?? []).map((m) => [m.key, m.label]));
  const chart = res && !res.error ? fromResult(res, labels) : null;
  const toggle = (k: string) => setMetrics((ms) => (ms.includes(k) ? ms.filter((x) => x !== k) : ms.length >= 6 ? ms : [...ms, k]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pivot</h1>
          <p>Any KPI against any dimension, for any period. Pick a dataset, a breakdown and up to six KPIs.</p>
        </div>
      </div>
      <div className="card card-pad" style={{ marginBottom: 14 }}>
        <div className="row" style={{ gap: 14 }}>
          <label className="small faint">Dataset<br />
            <select className="select" value={dataset} onChange={(e) => changeDataset(e.target.value)}>{DATASETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <label className="small faint">Break down by<br />
            <select className="select" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>{dims.map((d) => <option key={d.column} value={d.column}>{d.label}</option>)}</select>
          </label>
          <label className="small faint">Period<br />
            <select className="select" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
        </div>
        <div className="small faint" style={{ marginTop: 14 }}>KPIs</div>
        <div className="row" style={{ gap: 8, marginTop: 6 }}>
          {available.map((m) => (
            <button key={m.key} className="chip" style={metrics.includes(m.key) ? { borderColor: "var(--accent)", color: "var(--accent)", background: "var(--accent-soft)" } : undefined}
              onClick={() => toggle(m.key)} title={m.description}>{metrics.includes(m.key) ? "✓ " : ""}{m.label}</button>
          ))}
        </div>
      </div>
      {res?.error && <div className="notice">{res.error}</div>}
      {res && !res.error && (
        <div className="card">
          <div className="card-pad">
            <div className="sub">{res.period.key === "all" ? "All dates" : `${niceDate(res.period.start)} – ${niceDate(res.period.end)}`}{chart ? ` · chart shows ${labels[chart.series[0].key]}${chart.series.length > 1 ? " and KPIs in the same unit" : ""}` : ""}</div>
            {chart && <div style={{ marginTop: 8 }}><Chart {...chart} /></div>}
          </div>
          <DataTable columns={res.columns} rows={res.rows} kinds={res.kinds} labels={labels} filename={`pivot-${dataset}-${groupBy}`} />
        </div>
      )}
    </>
  );
}
