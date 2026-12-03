// Number formatting shared by server and browser. Indian conventions:
// crore (1,00,00,000) and lakh (1,00,000), which is how the desk reads money.

export type Kind = "money" | "int" | "pct" | "num" | "text" | "date";

export function money(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(digits)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(digits)} L`;
  return `${sign}₹${Math.round(a).toLocaleString("en-IN")}`;
}

export function int(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return Math.round(v).toLocaleString("en-IN");
}

export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return `${v.toFixed(digits)}%`;
}

export function fmt(v: unknown, kind: Kind): string {
  if (v === null || v === undefined || v === "") return "-";
  if (typeof v === "number") {
    if (kind === "money") return money(v);
    if (kind === "int") return int(v);
    if (kind === "pct") return pct(v);
    if (kind === "num") return Number.isInteger(v) ? int(v) : v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }
  if (kind === "date" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return niceDate(v);
  return String(v);
}

export function niceDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const MONEY_COL = /(premium|revenue|value|amount|quote|ticket|pipeline|_inr|at_risk)/i;
const PCT_COL = /(_pct|pct_|percent|rate|persistency|conversion|share)/i;
const COUNT_COL = /(count|_won|_lost|_open|leads|meetings|done|overdue|scheduled|^n$|^rows$|lives|renewed|wip|quotes_received|policies|due$)/i;
const DATE_COL = /(date|_at$|due$|follow_up)/i;

/** Best guess at how to display a result column, by name and values. */
export function kindForColumn(name: string, values: unknown[]): Kind {
  const sample = values.find((v) => v !== null && v !== undefined);
  if (typeof sample === "string") {
    if (DATE_COL.test(name) && /^\d{4}-\d{2}-\d{2}$/.test(sample)) return "date";
    return "text";
  }
  if (typeof sample !== "number") return "text";
  if (PCT_COL.test(name) && !MONEY_COL.test(name)) return "pct";
  if (MONEY_COL.test(name)) return "money";
  if (COUNT_COL.test(name)) return "int";
  return "num";
}

export function delta(current: number | null, prior: number | null): { text: string; dir: "up" | "down" | "flat" | "na" } {
  if (current === null || prior === null || prior === 0) return { text: "no prior", dir: "na" };
  const ch = ((current - prior) / Math.abs(prior)) * 100;
  if (Math.abs(ch) < 0.05) return { text: "0.0%", dir: "flat" };
  return { text: `${ch > 0 ? "+" : ""}${ch.toFixed(1)}%`, dir: ch > 0 ? "up" : "down" };
}

export function humanize(col: string): string {
  return col.replace(/_pct$/, " %").replace(/_/g, " ").replace(/\b\w/, (c) => c.toUpperCase());
}
