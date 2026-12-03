"use client";

import { useMemo, useState } from "react";
import { useMeta } from "@/components/useMeta";

const KIND_TEXT: Record<string, string> = {
  flow: "Flow - activity inside the period, filtered on each row's date",
  balance: "Balance - a position at the period end, from start/end dates on every row",
  snapshot: "Snapshot - the state right now, whatever period is chosen",
};

export default function KpiPage() {
  const meta = useMeta();
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState("All");
  const list = useMemo(() => {
    const s = search.toLowerCase();
    return (meta?.metrics ?? []).filter((m) => (domain === "All" || m.domain === domain) && (!s || `${m.label} ${m.key} ${m.description}`.toLowerCase().includes(s)));
  }, [meta, search, domain]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>KPI catalogue</h1>
          <p>One official definition per KPI. Pulse, Views, Pivot and the Ask assistant all resolve these keys - none of them carries its own formula - so no two screens can quote different numbers for the same thing.</p>
        </div>
      </div>
      <div className="row" style={{ marginBottom: 14 }}>
        <input className="input" placeholder="Search KPIs…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 260 }} />
        <div className="seg">
          {["All", ...(meta?.domains ?? [])].map((d) => <button key={d} className={domain === d ? "on" : ""} onClick={() => setDomain(d)}>{d}</button>)}
        </div>
        <span className="faint small">{list.length} KPIs</span>
      </div>
      <div className="grid grid-2">
        {list.map((m) => (
          <div className="card card-pad" key={m.key}>
            <div className="row">
              <h3>{m.label}</h3>
              <span className="spacer" />
              <span className="badge">{m.domain}</span>
              <span className="badge" title={KIND_TEXT[m.kind]}>{m.kind}</span>
            </div>
            <div className="muted" style={{ marginTop: 6 }}>{m.description}</div>
            <div className="faint small" style={{ marginTop: 6 }}>
              key <code>{m.key}</code> · table <code>{m.dataset}</code> · {m.better === "up" ? "higher is better" : "lower is better"}
            </div>
            <pre className="code">{m.expr.replace(/\s+/g, " ")}</pre>
          </div>
        ))}
      </div>
    </>
  );
}
