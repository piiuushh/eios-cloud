// Raw source records -> one canonical, typed table per dataset.
//
// Rules, in the order they matter:
//  1. Deterministic parsing. Dates use an explicit ordered format list per
//     source, never "let the library guess": 03/04/2026 must land in the same
//     month on every row.
//  2. Every fix is counted. The Sources page shows how many money cells were
//     typed as text, how many names were matched, how many rows were blank, so
//     a reviewer can see what the pipeline did instead of trusting it.
//  3. One spelling per entity. A sales rep is "Priya Nair" whether Excel typed
//     "PRIYA NAIR ", the CRM wrote "Priya Nair" or the service desk wrote
//     "priya.nair@kestrel.example". Customers likewise.
//  4. Every row gets the same derived columns (event_date, event_month, fy,
//     fy_quarter) so any dataset can be cut by the same period logic.

import type { Extract, Person, RawRecord } from "./sources";
import { fyLabel, fyQuarter } from "./periods";

export type Row = Record<string, string | number | null>;

export interface Quality {
  rowsRead: number;
  rowsLoaded: number;
  blankRowsDropped: number;
  moneyTextParsed: number;
  nullTokens: number;
  datesFromText: number;
  namesMatched: number;
  unpivotedCells: number;
  unknownNames: string[];
}

export interface Transformed { table: string; rows: Row[]; quality: Quality }

const NULL_TOKENS = new Set(["", "na", "n/a", "-", "--", "null", "none", "nan", "#n/a"]);
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

type DateFmt = "dmy" | "ymd" | "yyyymmdd" | "d-mon-y" | "iso-ts" | "pg-ts";

class Ctx {
  q: Quality;
  private unknown = new Set<string>();
  private byLower = new Map<string, string>();
  private byEmail = new Map<string, string>();
  private people: Person[];
  constructor(people: Person[], emailDomain: string, rowsRead: number) {
    this.people = people;
    this.q = { rowsRead, rowsLoaded: 0, blankRowsDropped: 0, moneyTextParsed: 0, nullTokens: 0, datesFromText: 0, namesMatched: 0, unpivotedCells: 0, unknownNames: [] };
    for (const p of people) {
      this.byLower.set(p.name.toLowerCase(), p.name);
      this.byEmail.set(`${p.name.toLowerCase().replace(/ /g, ".")}@${emailDomain}`, p.name);
    }
  }

  isNull(v: unknown): boolean {
    if (v === null || v === undefined) return true;
    if (typeof v === "string" && NULL_TOKENS.has(v.trim().toLowerCase())) {
      if (v.trim() !== "") this.q.nullTokens++;
      return true;
    }
    return false;
  }

  str(v: unknown): string | null {
    if (this.isNull(v)) return null;
    return String(v).trim().replace(/\s+/g, " ");
  }

  num(v: unknown): number | null {
    if (this.isNull(v)) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const s = String(v).trim();
    const cleaned = s.replace(/^(rs\.?|inr|₹)\s*/i, "").replace(/,/g, "").trim();
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return null;
    if (cleaned !== s) this.q.moneyTextParsed++;
    return n;
  }

  int(v: unknown): number | null {
    const n = this.num(v);
    return n === null ? null : Math.round(n);
  }

  // Ordered formats; first match wins. Never guess.
  date(v: unknown, formats: DateFmt[]): string | null {
    if (this.isNull(v)) return null;
    if (v instanceof Date) return excelDate(v);
    if (typeof v === "number") return null;
    const s = String(v).trim();
    for (const f of formats) {
      let m: RegExpMatchArray | null;
      if (f === "dmy" && (m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/))) return ymd(+m[3], +m[2], +m[1]);
      if (f === "ymd" && (m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return ymd(+m[1], +m[2], +m[3]);
      if (f === "yyyymmdd" && (m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return ymd(+m[1], +m[2], +m[3]);
      if (f === "d-mon-y" && (m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/)) && MON[m[2].toLowerCase()]) return ymd(+m[3], MON[m[2].toLowerCase()], +m[1]);
      if (f === "pg-ts" && (m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T]\d{2}:\d{2}:\d{2}/))) return ymd(+m[1], +m[2], +m[3]);
      if (f === "iso-ts" && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const d = new Date(s);
        if (!Number.isNaN(d.getTime())) return istDate(d);
      }
    }
    return null;
  }

  /** A date that arrived as text in a system that normally stores real date cells. */
  cellDate(v: unknown): string | null {
    const d = this.date(v, ["dmy", "ymd"]);
    if (d && typeof v === "string") this.q.datesFromText++;
    return d;
  }

  person(v: unknown): string | null {
    const raw = this.str(v);
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const hit = this.byEmail.get(lower) ?? this.byLower.get(lower);
    if (hit) {
      if (hit !== raw) this.q.namesMatched++;
      return hit;
    }
    this.unknown.add(raw);
    return raw;
  }

  /** ERP writes customer names in upper case; restore the master spelling. */
  customer(v: unknown): string | null {
    const raw = this.str(v);
    if (!raw) return null;
    if (raw === raw.toUpperCase() && /[A-Z]/.test(raw)) {
      this.q.namesMatched++;
      return raw.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bLlp\b/g, "LLP");
    }
    return raw;
  }

  teamOf(name: string | null): string | null {
    return this.people.find((p) => p.name === name)?.team ?? null;
  }

  done(rows: Row[]): Quality {
    this.q.rowsLoaded = rows.length;
    this.q.unknownNames = [...this.unknown].sort().slice(0, 20);
    return this.q;
  }
}

function ymd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31/02 and friends
  return dt.toISOString().slice(0, 10);
}
function excelDate(d: Date): string {
  // xlsx date cells come back as local-midnight Dates; nudging by 12h keeps the
  // calendar day stable in whatever timezone the server runs in.
  return new Date(d.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10);
}
function istDate(d: Date): string {
  // System timestamps are UTC; the business day is Indian time.
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}
function monthEnd(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function daysBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}
function hoursBetween(a: unknown, b: unknown): number | null {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const t1 = Date.parse(a), t2 = Date.parse(b);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.round(((t2 - t1) / 3600000) * 10) / 10;
}
function titleCase(s: string | null): string | null {
  return s ? s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}
function withEvent(row: Row, eventDate: string | null): Row {
  row.event_date = eventDate;
  row.event_month = eventDate ? eventDate.slice(0, 7) : null;
  row.fy = eventDate ? fyLabel(eventDate) : null;
  row.fy_quarter = eventDate ? fyQuarter(eventDate) : null;
  return row;
}
function isBlank(r: RawRecord): boolean {
  return Object.values(r).every((v) => v === null || v === undefined || String(v).trim() === "");
}
/** Human-typed headers ("Net Amount ", "Unit Price (₹)") -> net_amount, unit_price. */
function norm(r: RawRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    out[k.replace(/\(.*?\)/g, "").trim().toLowerCase().replace(/%/g, "pct").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")] = v;
  }
  return out;
}

export function transform(ex: Extract, people: Person[], emailDomain: string, asOf: string): Transformed {
  const c = new Ctx(people, emailDomain, ex.records.length);
  const rows: Row[] = [];

  switch (ex.source.dataset) {
    case "sales": {
      for (const raw of ex.records) {
        if (isBlank(raw)) { c.q.blankRowsDropped++; continue; }
        const r = norm(raw);
        const rep = c.person(r.sales_rep);
        const date = c.cellDate(r.order_date);
        const qty = c.int(r.qty);
        const price = c.num(r.unit_price);
        const revenue = c.num(r.net_amount);
        const cogs = c.num(r.cogs);
        rows.push(withEvent({
          order_date: date, order_id: c.str(r.order_id), customer: c.str(r.customer), segment: c.str(r.segment),
          region: c.str(r.region), city: c.str(r.city), product: c.str(r.product), category: c.str(r.category),
          sales_rep: rep, channel: c.str(r.channel), quantity: qty, unit_price: price, discount_pct: c.num(r.discount_pct),
          gross_amount: qty !== null && price !== null ? qty * price : null, revenue, cogs,
          gross_profit: revenue !== null && cogs !== null ? Math.round(revenue - cogs) : null,
          order_status: c.str(r.order_status),
        }, date));
      }
      break;
    }

    case "opex": {
      // Find the header row (first row whose first cell is "Department"), then
      // unpivot every month column into its own row.
      const grid = ex.records.map((r) => r.cells as unknown[]);
      const h = grid.findIndex((cells) => String(cells[0] ?? "").trim().toLowerCase() === "department");
      if (h < 0) throw new Error("Opex sheet: no 'Department' header row found");
      const header = grid[h].map((x) => String(x ?? "").trim());
      const monthCols: { idx: number; ym: string }[] = [];
      header.forEach((label, idx) => {
        const m = label.match(/^([A-Za-z]{3})-(\d{2})$/);
        if (m && MON[m[1].toLowerCase()]) monthCols.push({ idx, ym: `20${m[2]}-${String(MON[m[1].toLowerCase()]).padStart(2, "0")}` });
      });
      const acc = new Map<string, Row>();
      for (const cells of grid.slice(h + 1)) {
        const dept = c.str(cells[0]), cat = c.str(cells[1]), type = c.str(cells[2])?.toLowerCase();
        if (!dept || !cat || (type !== "budget" && type !== "actual")) { c.q.blankRowsDropped++; continue; }
        for (const { idx, ym } of monthCols) {
          const key = `${dept}|${cat}|${ym}`;
          // Monthly figures are dated to the month END: a month only counts once it
          // has closed, so "YTD to 2 Dec" compares Apr-Nov with Apr-Nov.
          if (!acc.has(key)) acc.set(key, withEvent({ month: ym, department: dept, cost_category: cat, budget: null, actual: null, variance: null }, monthEnd(ym)));
          const row = acc.get(key)!;
          const v = c.num(cells[idx]);
          row[type] = v;
          c.q.unpivotedCells++;
        }
      }
      for (const row of acc.values()) {
        if (row.budget !== null && row.actual !== null) row.variance = (row.actual as number) - (row.budget as number);
        rows.push(row);
      }
      c.q.rowsRead = grid.length;
      break;
    }

    case "employees": {
      for (const r of ex.records) {
        const hire = c.date(r["Date of Joining"], ["d-mon-y", "dmy"]);
        const exit = c.date(r["Exit Date"], ["d-mon-y", "dmy"]);
        const end = exit ?? asOf;
        rows.push(withEvent({
          employee_id: c.str(r["Emp ID"]), name: c.str(r["Full Name"]), department: c.str(r["Department"]),
          designation: c.str(r["Designation"]), location: c.str(r["Location"]), hire_date: hire, exit_date: exit,
          exit_type: c.str(r["Exit Type"]), employment_type: c.str(r["Employment Type"]), gender: c.str(r["Gender"]),
          manager: c.str(r["Reporting Manager"]), annual_ctc: c.num(r["Annual CTC"]), rating: c.int(r["Last Rating"]),
          tenure_years: hire ? Math.round(((Date.parse(end) - Date.parse(hire)) / (365.25 * 86400000)) * 10) / 10 : null,
          is_active: exit && exit <= asOf ? 0 : 1,
        }, hire));
      }
      break;
    }

    case "campaigns": {
      for (const r of ex.records) {
        const wk = c.date(r["Week Starting"], ["dmy"]);
        rows.push(withEvent({
          week_start: wk, campaign: c.str(r["Campaign"]), channel: c.str(r["Channel"]), spend: c.num(r["Spend (INR)"]),
          impressions: c.int(r["Impressions"]), clicks: c.int(r["Clicks"]), leads: c.int(r["Leads (MQL)"]), sqls: c.int(r["SQLs"]),
        }, wk));
      }
      break;
    }

    case "opportunities": {
      for (const r of ex.records) {
        const owner = c.person(r.ownerName);
        const created = c.date(r.createdAt, ["iso-ts"]);
        const closed = c.date(r.closedAt, ["iso-ts"]);
        const stage = c.str(r.stage);
        rows.push(withEvent({
          opportunity_id: c.str(r.opportunityId), created_date: created, account: c.str(r.accountName), owner,
          team: c.teamOf(owner), segment: c.str(r.segment), region: c.str(r.region), product: c.str(r.productInterest),
          lead_source: c.str(r.leadSource), stage, probability: c.num(r.probability), amount: c.num(r.amount),
          expected_close_date: c.date(r.expectedCloseDate, ["ymd"]), closed_date: closed,
          is_open: stage?.startsWith("Closed") ? 0 : 1, is_won: stage === "Closed Won" ? 1 : 0,
          loss_reason: c.str(r.lossReason), cycle_days: daysBetween(created, closed),
        }, created));
      }
      break;
    }

    case "subscriptions": {
      for (const r of ex.records) {
        const start = c.date(r.start_date, ["ymd"]);
        rows.push(withEvent({
          subscription_id: c.str(r.subscription_id), customer: c.str(r.customer_name), plan: c.str(r.plan),
          mrr: c.num(r.mrr_inr), billing_cycle: c.str(r.billing_cycle), start_date: start,
          cancel_date: c.date(r.cancelled_at, ["pg-ts", "ymd"]), status: titleCase(c.str(r.status)),
        }, start));
      }
      break;
    }

    case "invoices": {
      for (const r of ex.records) {
        const inv = c.date(r.INVOICE_DATE, ["yyyymmdd"]);
        const due = c.date(r.DUE_DATE, ["yyyymmdd"]);
        const paid = c.date(r.PAYMENT_DATE, ["yyyymmdd"]);
        const status = paid && paid <= asOf ? "Paid" : due && due < asOf ? "Overdue" : "Open";
        rows.push(withEvent({
          invoice_no: c.str(r.INVOICE_NO), invoice_date: inv, due_date: due, payment_date: paid,
          customer: c.customer(r.CUSTOMER_NAME), sales_order_id: c.str(r.SALES_ORDER), business_unit: titleCase(c.str(r.BU)),
          amount: c.num(r.AMOUNT_EXCL_TAX), gst: c.num(r.GST), status,
          days_to_pay: daysBetween(inv, paid), days_late: paid ? Math.max(0, daysBetween(due, paid) ?? 0) : null,
          days_overdue: status === "Overdue" ? daysBetween(due, asOf) : null,
        }, inv));
      }
      break;
    }

    case "tickets": {
      for (const r of ex.records) {
        const created = c.date(r.CREATED_AT, ["iso-ts"]);
        const resolved = c.date(r.RESOLVED_AT, ["iso-ts"]);
        const assignee = c.person(r.ASSIGNEE);
        const status = c.str(r.STATUS);
        rows.push(withEvent({
          ticket_id: c.str(r.TICKET_ID), created_date: created, resolved_date: resolved, customer: c.str(r.CUSTOMER),
          priority: c.str(r.PRIORITY), category: c.str(r.CATEGORY), channel: c.str(r.CHANNEL), assignee, status,
          first_response_mins: c.int(r.FIRST_RESPONSE_MINS), resolution_hours: hoursBetween(r.CREATED_AT, r.RESOLVED_AT),
          csat: c.int(r.CSAT), sla_breached: String(r.SLA_BREACHED).toUpperCase() === "Y" ? 1 : 0,
          is_open: resolved ? 0 : 1,
        }, created));
      }
      break;
    }
  }

  return { table: ex.source.dataset, rows, quality: c.done(rows) };
}
