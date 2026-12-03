"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMeta } from "./useMeta";
import { niceDate } from "@/lib/format";

const I = {
  pulse: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12h4l3-8 4 16 3-8h4" /></svg>,
  ask: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" /></svg>,
  views: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 10v10" /></svg>,
  pivot: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>,
  kpi: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 6h16M4 12h10M4 18h13" /></svg>,
  sources: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" /></svg>,
};

const LINKS: [string, string, keyof typeof I][] = [
  ["/", "Pulse", "pulse"],
  ["/ask", "Ask", "ask"],
  ["/views", "Saved views", "views"],
  ["/pivot", "Pivot", "pivot"],
  ["/kpis", "KPI catalogue", "kpi"],
  ["/sources", "Data sources", "sources"],
];

export default function Nav() {
  const path = usePathname();
  const meta = useMeta();
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-name">EIOS</div>
        <div className="brand-sub">Enterprise intelligence OS</div>
      </div>
      <nav className="nav">
        {LINKS.map(([href, label, icon]) => (
          <Link key={href} href={href} className={path === href ? "active" : ""} title={label}>
            {I[icon]}
            <span>{label}</span>
          </Link>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div><b>{meta?.company.replace(" (fictional)", "") ?? "Loading…"}</b></div>
        <div>Dummy data · fictional company</div>
        {meta && <div style={{ marginTop: 6 }}>Snapshot {niceDate(meta.asOf)}</div>}
        {meta && <div>{meta.sources.length} sources · {meta.tables.reduce((s, t) => s + t.rows, 0).toLocaleString("en-IN")} rows</div>}
      </div>
    </aside>
  );
}
