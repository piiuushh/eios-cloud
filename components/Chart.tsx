"use client";

// One chart component for the whole app. Rules it enforces:
//  - one y-axis, one unit (callers pass series of the same kind)
//  - fixed categorical order: series-1 blue, series-2 orange, series-3 aqua
//  - thin marks (2px lines, rounded bar ends), recessive grid
//  - hover tooltip on every chart; legend whenever there are 2+ series

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmt, humanize, type Kind } from "@/lib/format";

const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

export interface Series { key: string; label?: string; dashed?: boolean }

interface Props {
  type: "line" | "bar";
  data: Record<string, unknown>[];
  x: string;
  series: Series[];
  kind: Kind;
  height?: number;
  horizontal?: boolean;
}

function short(v: number, kind: Kind): string {
  if (kind === "money") {
    const a = Math.abs(v);
    if (a >= 1e7) return `₹${(v / 1e7).toFixed(a >= 1e9 ? 0 : 1)}Cr`;
    if (a >= 1e5) return `₹${(v / 1e5).toFixed(0)}L`;
    if (a >= 1e3) return `₹${(v / 1e3).toFixed(0)}k`;
    return `₹${v}`;
  }
  if (kind === "pct") return `${v.toFixed(0)}%`;
  if (Math.abs(v) >= 1e5) return `${(v / 1e5).toFixed(1)}L`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(Math.round(v * 10) / 10);
}

function TooltipBox({ active, payload, label, kind, series }: { active?: boolean; payload?: { dataKey: string; value: number; color: string }[]; label?: string; kind: Kind; series: Series[] }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="tt">
      <div className="tt-title">{label}</div>
      {payload.map((p) => (
        <div className="tt-row" key={p.dataKey}>
          <span><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: p.color, marginRight: 6 }} />{series.find((s) => s.key === p.dataKey)?.label ?? humanize(p.dataKey)}</span>
          <b>{fmt(p.value, kind)}</b>
        </div>
      ))}
    </div>
  );
}

export default function Chart({ type, data, x, series, kind, height = 260, horizontal }: Props) {
  const axis = { stroke: "var(--text-3)", fontSize: 11, tickLine: false, axisLine: false };
  const tooltip = <Tooltip cursor={{ fill: "var(--surface-2)", stroke: "var(--border-strong)" }} content={<TooltipBox kind={kind} series={series} />} />;
  return (
    <div>
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          {type === "line" ? (
            <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis dataKey={x} {...axis} minTickGap={12} />
              <YAxis {...axis} width={56} tickFormatter={(v: number) => short(v, kind)} />
              {tooltip}
              {series.map((s, i) => (
                <Line key={s.key} dataKey={s.key} type="monotone" stroke={SERIES[i]} strokeWidth={2} strokeDasharray={s.dashed ? "5 4" : undefined}
                  dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} connectNulls isAnimationActive={false} />
              ))}
            </LineChart>
          ) : (
            <BarChart data={data} layout={horizontal ? "vertical" : "horizontal"} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barGap={2} barCategoryGap="22%">
              <CartesianGrid stroke="var(--grid)" vertical={!!horizontal} horizontal={!horizontal} />
              {horizontal ? (
                <>
                  <XAxis type="number" {...axis} tickFormatter={(v: number) => short(v, kind)} />
                  <YAxis type="category" dataKey={x} {...axis} width={150} interval={0} />
                </>
              ) : (
                <>
                  <XAxis dataKey={x} {...axis} interval={0} tick={{ fontSize: data.length > 8 ? 10 : 11 }} />
                  <YAxis {...axis} width={56} tickFormatter={(v: number) => short(v, kind)} />
                </>
              )}
              {tooltip}
              {series.map((s, i) => (
                <Bar key={s.key} dataKey={s.key} fill={SERIES[i]} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} maxBarSize={horizontal ? 18 : 42} isAnimationActive={false} />
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
      {series.length > 1 && (
        <div className="legend">
          {series.map((s, i) => (
            <span key={s.key}><i style={{ background: SERIES[i], opacity: s.dashed ? 0.7 : 1 }} />{s.label ?? humanize(s.key)}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Builds chart props from an API result + its chart hint. */
export function fromResult(r: { columns: string[]; rows: (string | number | null)[][]; kinds: Kind[]; chart?: { type: string; x?: string; y?: string[] } }, labels: Record<string, string> = {}) {
  if (!r.chart || r.chart.type === "none" || !r.chart.x || !r.chart.y?.length) return null;
  const xi = r.columns.indexOf(r.chart.x);
  const ys = r.chart.y.map((k) => ({ key: k, i: r.columns.indexOf(k) }));
  const data = r.rows.map((row) => Object.fromEntries([[r.chart!.x!, row[xi]], ...ys.map((y) => [y.key, row[y.i]])]));
  const horizontal = r.chart.type === "bar" && (data.length > 7 || data.some((d) => String(d[r.chart!.x!]).length > 14));
  return {
    type: r.chart.type as "line" | "bar",
    data,
    x: r.chart.x,
    series: ys.map((y) => ({ key: y.key, label: labels[y.key] })),
    kind: r.kinds[ys[0].i],
    horizontal,
    height: horizontal ? Math.max(220, data.length * (ys.length > 1 ? 34 : 24) + 40) : 260,
  };
}
