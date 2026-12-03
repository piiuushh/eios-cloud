import { json, safe } from "@/lib/api";
import { DIMENSIONS, DOMAINS, METRICS } from "@/lib/metrics";
import { SUGGESTIONS } from "@/lib/nl2sql";
import { fyYtd } from "@/lib/periods";
import { VIEWS } from "@/lib/views";
import { getWarehouse } from "@/lib/warehouse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = safe(async () => {
  const w = await getWarehouse();
  return json({
    asOf: w.asOf,
    company: w.company,
    fyLabel: fyYtd(w.asOf).label,
    builtAt: w.builtAt,
    buildMs: w.buildMs,
    sources: w.sources,
    tables: w.tables,
    domains: DOMAINS,
    metrics: METRICS.map(({ synonyms: _s, ...m }) => m),
    dimensions: DIMENSIONS,
    views: VIEWS.map((v) => ({ key: v.key, label: v.label, domain: v.domain, kind: v.kind, dataset: v.dataset, note: v.note })),
    suggestions: SUGGESTIONS,
  });
});
