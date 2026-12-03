"use client";

import { useEffect, useState } from "react";
import Chart from "@/components/Chart";
import { delta, fmt, niceDate, type Kind } from "@/lib/format";

interface Tile { key: string; label: string; format: string; kind: "flow" | "balance" | "snapshot"; better: "up" | "down"; description: string; value: number | null; prior: number | null }
interface Pulse {
  asOf: string;
  period: { label: string; start: string; end: string; key: string };
  prior: { start: string; end: string } | null;
  domains: { domain: string; tiles: Tile[] }[];
  charts: {
    revenueByFyMonth: { thisLabel: string; lastLabel: string; data: Record<string, unknown>[] };
    mrrTrend: { month: string; value: number }[];
    headcountTrend: { month: string; value: number }[];
    opexByMonth: Record<string, unknown>[];
    pipelineByStage: Record<string, unknown>[];
    slaByMonth: Record<string, unknown>[];
  };
}

const PERIODS: [string, string][] = [["fy_ytd", "FY to date"], ["qtd", "Quarter to date"], ["mtd", "Month to date"], ["last_3m", "Last 3 months"], ["last_fy", "Last FY"]];
const kindOf = (f: string): Kind => (f === "days" || f === "hours" ? "num" : (f as Kind));
const unit = (f: string) => (f === "days" ? " days" : f === "hours" ? " hrs" : "");

function TileCard({ t }: { t: Tile }) {
  const k = kindOf(t.format);
  let deltaEl = <span className="faint">{t.kind === "snapshot" ? "live today" : "no prior period"}</span>;
  if (t.kind !== "snapshot" && t.value !== null && t.prior !== null) {
    if (k === "pct") {
      const pts = t.value - t.prior;
      const good = Math.abs(pts) < 0.05 ? null : (pts > 0) === (t.better === "up");
      deltaEl = (
        <>
          <span className={good === null ? "delta-flat" : good ? "delta-good" : "delta-bad"}>{pts > 0 ? "▲" : pts < 0 ? "▼" : "■"} {pts > 0 ? "+" : ""}{pts.toFixed(1)} pts</span>
          <span className="faint">vs {fmt(t.prior, k)}</span>
        </>
      );
    } else {
      const d = delta(t.value, t.prior);
      const good = d.dir === "flat" || d.dir === "na" ? null : (d.dir === "up") === (t.better === "up");
      deltaEl = (
        <>
          <span className={good === null ? "delta-flat" : good ? "delta-good" : "delta-bad"}>{d.dir === "up" ? "▲" : d.dir === "down" ? "▼" : "■"} {d.text}</span>
          <span className="faint">vs {fmt(t.prior, k)}{unit(t.format)}</span>
        </>
      );
    }
  }
  return (
    <div className="card tile" title={t.description}>
      <div className="tile-label">{t.label}</div>
      <div className="tile-value">{fmt(t.value, k)}<span className="faint" style={{ fontSize: 13, fontWeight: 500 }}>{t.value !== null ? unit(t.format) : ""}</span></div>
      <div className="tile-delta">{deltaEl}</div>
    </div>
  );
}

export default function PulsePage() {
  const [period, setPeriod] = useState("fy_ytd");
  const [data, setData] = useState<Pulse | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    setErr("");
    fetch(`/api/pulse?period=${period}`).then((r) => r.json()).then((d) => {
      if (!live) return;
      if (d.error) setErr(d.error); else setData(d);
    }).catch((e) => live && setErr(String(e)));
    return () => { live = false; };
  }, [period]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pulse</h1>
          <p>Every team&apos;s headline numbers from one warehouse. Deltas compare with the <b>same days last year</b>, so a part-period is never set against a whole one{data?.prior ? ` (${niceDate(data.prior.start)} – ${niceDate(data.prior.end)})` : ""}.</p>
        </div>
        <div className="seg" role="tablist" aria-label="Period">
          {PERIODS.map(([k, l]) => <button key={k} className={period === k ? "on" : ""} onClick={() => setPeriod(k)}>{l}</button>)}
        </div>
      </div>

      {err && <div className="notice">{err}</div>}
      {!data && !err && <div className="faint">Loading the warehouse…</div>}

      {data && (
        <>
          <div className="faint small" style={{ margin: "-8px 0 16px" }}>
            {data.period.label}: {niceDate(data.period.start)} – {niceDate(data.period.end)} · green/red reflect whether the move is good for that KPI
          </div>
          {data.domains.map((d) => (
            <section className="domain-block" key={d.domain}>
              <h2 className="domain-title">{d.domain}</h2>
              <div className="tiles">{d.tiles.map((t) => <TileCard key={t.key} t={t} />)}</div>
            </section>
          ))}

          <h2 className="domain-title" style={{ marginTop: 28 }}>Trends</h2>
          <div className="grid grid-2">
            <div className="card card-pad">
              <h3>Revenue by fiscal month</h3>
              <div className="sub">{data.charts.revenueByFyMonth.thisLabel} against {data.charts.revenueByFyMonth.lastLabel}, April first · the current month appears once it closes</div>
              <Chart type="line" kind="money" x="month" data={data.charts.revenueByFyMonth.data}
                series={[{ key: "this_fy", label: data.charts.revenueByFyMonth.thisLabel }, { key: "last_fy", label: data.charts.revenueByFyMonth.lastLabel, dashed: true }]} />
            </div>
            <div className="card card-pad">
              <h3>Monthly recurring revenue</h3>
              <div className="sub">MRR at each month end, trailing 12 months</div>
              <Chart type="line" kind="money" x="month" data={data.charts.mrrTrend} series={[{ key: "value", label: "MRR" }]} />
            </div>
            <div className="card card-pad">
              <h3>Opex against budget</h3>
              <div className="sub">Closed months this fiscal year</div>
              <Chart type="bar" kind="money" x="month" data={data.charts.opexByMonth} series={[{ key: "budget", label: "Budget" }, { key: "actual", label: "Actual" }]} />
            </div>
            <div className="card card-pad">
              <h3>Open pipeline by stage</h3>
              <div className="sub">Amount on open opportunities today, and probability-weighted</div>
              <Chart type="bar" kind="money" x="stage" data={data.charts.pipelineByStage} series={[{ key: "pipeline", label: "Pipeline" }, { key: "weighted", label: "Weighted" }]} />
            </div>
            <div className="card card-pad">
              <h3>Headcount</h3>
              <div className="sub">People on the roster at each month end, trailing 12 months</div>
              <Chart type="line" kind="int" x="month" data={data.charts.headcountTrend} series={[{ key: "value", label: "Headcount" }]} />
            </div>
            <div className="card card-pad">
              <h3>Support quality</h3>
              <div className="sub">SLA compliance and positive CSAT share by closed month, this fiscal year</div>
              <Chart type="line" kind="pct" x="month" data={data.charts.slaByMonth} series={[{ key: "sla", label: "SLA compliance" }, { key: "csat", label: "CSAT 4-5 share" }]} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
