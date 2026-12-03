// Indian fiscal year (April to March) and period-aligned comparisons.
//
// The rule that matters: a comparison period must cover the same days as the
// current one. FY YTD to 2 Dec is compared with last FY to 2 Dec, never with
// the whole of last FY; this month-to-date with the same days last year.
// Comparing a part-period with a whole one is a bug that looks like a trend.

export const FY_START_MONTH = 4; // April

export interface Period {
  key: string;
  label: string;
  start: string; // ISO date, inclusive
  end: string; // ISO date, inclusive
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (s: string) => s.split("-").map(Number) as [number, number, number];
const dim = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function fyStartYear(date: string): number {
  const [y, m] = parts(date);
  return m >= FY_START_MONTH ? y : y - 1;
}

/** FY27 = April 2026 to March 2027. */
export function fyLabel(date: string): string {
  return `FY${String((fyStartYear(date) + 1) % 100).padStart(2, "0")}`;
}

export function fyQuarter(date: string): string {
  const [, m] = parts(date);
  const fyMonth = (m - FY_START_MONTH + 12) % 12; // 0 = April
  return `${fyLabel(date)} Q${Math.floor(fyMonth / 3) + 1}`;
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Shift by whole years, clamping 29 Feb to 28 Feb. */
export function shiftYears(date: string, years: number): string {
  const [y, m, d] = parts(date);
  return iso(y + years, m, Math.min(d, dim(y + years, m)));
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return iso(ny, nm, Math.min(d, dim(ny, nm)));
}

const monthStart = (date: string) => date.slice(0, 8) + "01";
const monthEnd = (date: string) => { const [y, m] = parts(date); return iso(y, m, dim(y, m)); };

// "today" is the snapshot date. Data is complete up to the day before it.
export function lastCompleteDay(asOf: string): string {
  return addDays(asOf, -1);
}

export function fyYtd(asOf: string): Period {
  const end = lastCompleteDay(asOf);
  const y = fyStartYear(end);
  return { key: "fy_ytd", label: `${fyLabel(end)} YTD`, start: iso(y, FY_START_MONTH, 1), end };
}

export function fyFull(asOf: string, offset = 0): Period {
  const y = fyStartYear(lastCompleteDay(asOf)) + offset;
  const start = iso(y, FY_START_MONTH, 1);
  return { key: offset === 0 ? "fy_full" : `fy_${offset}`, label: fyLabel(start), start, end: addDays(iso(y + 1, FY_START_MONTH, 1), -1) };
}

export function mtd(asOf: string): Period {
  const end = lastCompleteDay(asOf);
  return { key: "mtd", label: "Month to date", start: monthStart(end), end };
}

export function qtd(asOf: string): Period {
  const end = lastCompleteDay(asOf);
  const [y, m] = parts(end);
  const fyMonth = (m - FY_START_MONTH + 12) % 12;
  const qStartMonthIdx = fyMonth - (fyMonth % 3);
  const start = addMonths(iso(fyStartYear(end), FY_START_MONTH, 1), qStartMonthIdx);
  void y;
  return { key: "qtd", label: `${fyQuarter(end).split(" ")[1]} to date`, start, end };
}

/** Last N complete calendar months (excludes the current, partial month). */
export function lastMonths(asOf: string, n: number): Period {
  const end = addDays(monthStart(lastCompleteDay(asOf)), -1);
  const start = monthStart(addMonths(monthStart(end), -(n - 1)));
  return { key: `last_${n}m`, label: `Last ${n} complete months`, start, end };
}

/** Next N months starting with the current month (forward-looking books). */
export function nextMonths(asOf: string, n: number): Period {
  const start = asOf;
  const end = monthEnd(addMonths(monthStart(asOf), n - 1));
  return { key: `next_${n}m`, label: `Next ${n} months`, start, end };
}

export function nextDays(asOf: string, n: number): Period {
  return { key: `next_${n}d`, label: `Next ${n} days`, start: asOf, end: addDays(asOf, n - 1) };
}

export function lastDays(asOf: string, n: number): Period {
  const end = lastCompleteDay(asOf);
  return { key: `last_${n}d`, label: `Last ${n} days`, start: addDays(end, -(n - 1)), end };
}

/** Same days, one year earlier. */
export function priorYear(p: Period): Period {
  return { key: `${p.key}_ly`, label: `${p.label} (last year)`, start: shiftYears(p.start, -1), end: shiftYears(p.end, -1) };
}

export function allTime(): Period {
  return { key: "all", label: "All time", start: "1900-01-01", end: "2999-12-31" };
}

export const PERIOD_CHOICES = ["fy_ytd", "qtd", "mtd", "last_fy", "last_3m", "all"] as const;
export type PeriodChoice = (typeof PERIOD_CHOICES)[number];

export function resolvePeriod(choice: string, asOf: string): Period {
  switch (choice) {
    case "fy_ytd": return fyYtd(asOf);
    case "qtd": return qtd(asOf);
    case "mtd": return mtd(asOf);
    case "last_fy": return fyFull(asOf, -1);
    case "last_3m": return lastMonths(asOf, 3);
    case "all": return allTime();
    default: return fyYtd(asOf);
  }
}

/** Fiscal month order for charts: Apr, May, ... Mar. */
export function fyMonths(fyStart: number): string[] {
  return Array.from({ length: 12 }, (_, i) => addMonths(iso(fyStart, FY_START_MONTH, 1), i).slice(0, 7));
}

export function monthName(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-IN", { month: "short", timeZone: "UTC" });
}
