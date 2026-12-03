"use client";

import { useMemo, useState } from "react";
import { fmt, humanize, type Kind } from "@/lib/format";

interface Props {
  columns: string[];
  rows: (string | number | null)[][];
  kinds: Kind[];
  labels?: Record<string, string>;
  filename?: string;
  maxHeight?: number;
}

function toCsv(columns: string[], rows: (string | number | null)[][]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}

export default function DataTable({ columns, rows, kinds, labels = {}, filename = "eios-export", maxHeight }: Props) {
  const [sort, setSort] = useState<{ i: number; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const x = a[sort.i], y = b[sort.i];
      if (x === y) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, sort]);

  const download = () => {
    const blob = new Blob([toCsv(columns, rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${filename}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const isNum = (k: Kind) => k === "money" || k === "int" || k === "pct" || k === "num";

  return (
    <div>
      <div className="row" style={{ padding: "8px 12px" }}>
        <span className="faint small">{rows.length.toLocaleString("en-IN")} row{rows.length === 1 ? "" : "s"} · click a header to sort</span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={download} disabled={!rows.length}>Download CSV</button>
      </div>
      <div className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
        <table className="data">
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={c + i} className={isNum(kinds[i]) ? "num" : ""}
                  onClick={() => setSort((s) => (s?.i === i ? { i, dir: (s.dir * -1) as 1 | -1 } : { i, dir: isNum(kinds[i]) ? -1 : 1 }))}
                  aria-sort={sort?.i === i ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                  {labels[c] ?? humanize(c)}{sort?.i === i ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, ri) => (
              <tr key={ri}>
                {r.map((v, i) => (
                  <td key={i} className={isNum(kinds[i]) ? "num" : ""}>{fmt(v, kinds[i])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
