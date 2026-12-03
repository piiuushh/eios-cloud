// Turns a result table into a one-line answer and a chart suggestion.
// Deterministic: used by the built-in engine, and as the fallback when the
// local model's own summary is unavailable.

import { fmt, humanize, kindForColumn, type Kind } from "./format";
import { METRIC_BY_KEY } from "./metrics";

export interface ChartHint { type: "bar" | "line" | "none"; x?: string; y?: string[] }

export function columnKinds(columns: string[], rows: unknown[][]): Kind[] {
  return columns.map((c, i) => {
    const m = METRIC_BY_KEY[c];
    if (m) return m.format === "days" || m.format === "hours" ? "num" : m.format;
    if (c === "current_period" || c === "same_period_last_year") return kindForColumn("value", rows.map((r) => r[i]));
    return kindForColumn(c, rows.map((r) => r[i]));
  });
}

export function chartHint(columns: string[], rows: unknown[][]): ChartHint {
  if (rows.length < 2 || rows.length > 60 || columns.length < 2) return { type: "none" };
  const kinds = columnKinds(columns, rows);
  if (kinds[0] !== "text" && kinds[0] !== "date") return { type: "none" };
  const numeric = columns.slice(1).filter((_, i) => ["money", "int", "pct", "num"].includes(kinds[i + 1]));
  if (!numeric.length) return { type: "none" };
  const isTime = /month|date|week|quarter|^fy$/.test(columns[0]) || /^\d{4}-\d{2}/.test(String(rows[0][0]));
  // One unit per chart: plotting ₹ crore and a percentage on one axis misleads.
  const firstKind = kinds[columns.indexOf(numeric[0])];
  const y = numeric.filter((c) => kinds[columns.indexOf(c)] === firstKind).slice(0, 3);
  return { type: isTime ? "line" : "bar", x: columns[0], y };
}

const label = (col: string) => METRIC_BY_KEY[col]?.label ?? humanize(col);

export function describe(columns: string[], rows: unknown[][], context: { periodNote?: string; metricKey?: string } = {}): string {
  const kinds = columnKinds(columns, rows);
  const when = context.periodNote ? ` (${context.periodNote.split(" - ")[0]})` : "";
  if (!rows.length) return "No rows matched. Try a wider period or fewer filters.";

  if (columns[0] === "current_period" && columns[1] === "same_period_last_year") {
    const [a, b] = rows[0] as (number | null)[];
    const m = context.metricKey ? METRIC_BY_KEY[context.metricKey] : undefined;
    const k: Kind = m ? (m.format === "days" || m.format === "hours" ? "num" : m.format) : kinds[0];
    if (a === null || b === null) return `This period: ${fmt(a, k)}. Same period last year: ${fmt(b, k)}.`;
    if (k === "pct") {
      const pts = a - b;
      return `${fmt(a, k)} this period vs ${fmt(b, k)} for the same days last year (${pts >= 0 ? "+" : ""}${pts.toFixed(1)} pts).`;
    }
    const ch = b !== 0 ? ((a - b) / Math.abs(b)) * 100 : null;
    const dir = ch === null ? "" : ch >= 0 ? `up ${ch.toFixed(1)}%` : `down ${Math.abs(ch).toFixed(1)}%`;
    return `${fmt(a, k)} this period vs ${fmt(b, k)} for the same days last year${dir ? ` - ${dir}` : ""}.`;
  }

  if (rows.length === 1 && columns.length === 1) return `${label(columns[0])}${when}: ${fmt(rows[0][0], kinds[0])}.`;

  if (columns.length >= 2 && (kinds[0] === "text" || kinds[0] === "date")) {
    const numIdx = kinds.findIndex((k, i) => i > 0 && ["money", "int", "pct", "num"].includes(k));
    if (numIdx > 0) {
      const isTime = /month|week|quarter|^fy$/.test(columns[0]) || /^\d{4}-\d{2}$/.test(String(rows[0][0]));
      if (isTime && rows.length > 1) {
        const first = rows[0], last = rows[rows.length - 1];
        const peak = rows.reduce((p, r) => ((r[numIdx] as number) > (p[numIdx] as number) ? r : p));
        return `${label(columns[numIdx])} went from ${fmt(first[numIdx], kinds[numIdx])} in ${first[0]} to ${fmt(last[numIdx], kinds[numIdx])} in ${last[0]}; the high was ${fmt(peak[numIdx], kinds[numIdx])} in ${peak[0]}.`;
      }
      // Keep the query's order when it is already sorted on this column (it
      // may be ascending for "worst"); otherwise rank by value ourselves.
      const vs = rows.map((r) => r[numIdx] as number);
      const sorted = vs.every((v, i) => i === 0 || v <= vs[i - 1]) || vs.every((v, i) => i === 0 || v >= vs[i - 1]);
      const ranked = sorted ? rows : [...rows].sort((a, b) => ((b[numIdx] as number) ?? -Infinity) - ((a[numIdx] as number) ?? -Infinity));
      const numCols = kinds.map((k, i) => (i > 0 && ["money", "int", "pct", "num"].includes(k) ? i : -1)).filter((i) => i > 0).slice(0, 3);
      const cell = (r: unknown[]) => numCols.length > 1
        ? `${r[0]} (${numCols.map((i) => `${label(columns[i])} ${fmt(r[i], kinds[i])}`).join(", ")})`
        : `${r[0]} (${fmt(r[numIdx], kinds[numIdx])})`;
      const top = ranked.slice(0, numCols.length > 1 ? 2 : 3).map(cell).join("; ");
      const vals = rows.map((r) => r[numIdx]).filter((v): v is number => typeof v === "number");
      const total = ["money", "int"].includes(kinds[numIdx]) && rows.length > 1 && numCols.length === 1 ? ` Total across the ${rows.length} shown: ${fmt(vals.reduce((a, b) => a + b, 0), kinds[numIdx])}.` : "";
      return `${rows.length === 1 ? "Result" : "First"}${when}: ${top}.${total}`;
    }
  }
  return `${rows.length} row${rows.length === 1 ? "" : "s"} returned${when}.`;
}
