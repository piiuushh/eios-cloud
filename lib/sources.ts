// Source connectors. One per upstream system.
//
// Each connector reads its system's native format - an .xlsx workbook, a
// Google Sheets CSV export, an S3 object, an Azure Blob JSON export - and
// hands back raw records exactly as that system shaped them. Nothing is
// cleaned here; that is transform.ts's job, so the mess each system
// introduces stays visible and testable in one place.
//
// Bundled mode (default): reads the dummy files under data/sources.
// Live mode: set the connector's env var to a URL (a published Google Sheet
// CSV link, a pre-signed S3 URL, an Azure SAS URL, a hosted .xlsx) and the
// same connector fetches it instead. No SDKs and no API keys in either mode.

import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";

export type RawRecord = Record<string, unknown>;
export type SourceSystem = "excel" | "google-sheets" | "aws-s3" | "azure-blob";
export type DatasetKey = "sales" | "opex" | "employees" | "campaigns" | "opportunities" | "subscriptions" | "invoices" | "tickets";

export interface SourceDef {
  id: string;
  dataset: DatasetKey;
  domain: "Sales" | "Finance" | "People" | "Marketing" | "Customer Success" | "Support";
  system: SourceSystem;
  systemLabel: string;
  title: string;
  location: string; // where it would live in the real system
  format: string;
  parser: "xlsx-table" | "xlsx-wide" | "csv" | "jsonl" | "odata-json";
  sheet?: string;
  bundledPath: string; // relative to project root
  envVar: string;
  owner: string;
  conventions: string[]; // the quirks this system is known for
}

export const SOURCES: SourceDef[] = [
  {
    id: "excel-sales", dataset: "sales", domain: "Sales", system: "excel", systemLabel: "Microsoft Excel",
    title: "Sales register", location: "SharePoint › Sales Ops › sales_register.xlsx › 'Orders'", format: "XLSX workbook",
    parser: "xlsx-table", sheet: "Orders", bundledPath: "data/sources/excel/sales_register.xlsx", envVar: "EIOS_SALES_XLSX_URL", owner: "Sales operations",
    conventions: ["Human-typed headers with units and trailing spaces", "Some amounts typed as text ('₹ 1,23,450')", "Some dates typed as text", "Blank spacer rows", "Rep names in mixed case"],
  },
  {
    id: "excel-opex", dataset: "opex", domain: "Finance", system: "excel", systemLabel: "Microsoft Excel",
    title: "Opex budget vs actual", location: "SharePoint › Finance › finance_opex.xlsx › 'Opex FY25-FY27'", format: "XLSX workbook (wide)",
    parser: "xlsx-wide", sheet: "Opex FY25-FY27", bundledPath: "data/sources/excel/finance_opex.xlsx", envVar: "EIOS_OPEX_XLSX_URL", owner: "Finance",
    conventions: ["One column per month ('Apr-24'), unpivoted on load", "Title row above the header", "Budget and Actual as separate rows", "Future months have budget but no actual"],
  },
  {
    id: "gsheets-hr", dataset: "employees", domain: "People", system: "google-sheets", systemLabel: "Google Sheets",
    title: "HR roster", location: "Drive › People Ops › Employee Master › tab 'Roster'", format: "CSV (Sheets export)",
    parser: "csv", bundledPath: "data/sources/google-sheets/hr_roster.csv", envVar: "EIOS_HR_CSV_URL", owner: "People operations",
    conventions: ["DD-Mon-YYYY dates", "Indian digit grouping in CTC ('19,13,000')", "'NA' for missing ratings"],
  },
  {
    id: "gsheets-campaigns", dataset: "campaigns", domain: "Marketing", system: "google-sheets", systemLabel: "Google Sheets",
    title: "Campaign tracker", location: "Drive › Marketing › Campaign Performance › tab 'Weekly'", format: "CSV (Sheets export)",
    parser: "csv", bundledPath: "data/sources/google-sheets/marketing_campaigns.csv", envVar: "EIOS_CAMPAIGNS_CSV_URL", owner: "Marketing",
    conventions: ["DD/MM/YYYY week-start dates", "Some spend cells with ₹ and commas", "Blank or 'NA' counts"],
  },
  {
    id: "s3-crm", dataset: "opportunities", domain: "Sales", system: "aws-s3", systemLabel: "AWS S3",
    title: "CRM opportunities", location: "s3://kestrel-demo-exports/crm/opportunities/dt=2026-12-03/part-00000.jsonl", format: "JSON Lines",
    parser: "jsonl", bundledPath: "data/sources/aws-s3/crm/opportunities/part-00000.jsonl", envVar: "EIOS_CRM_S3_URL", owner: "CRM (nightly export)",
    conventions: ["camelCase keys", "ISO-8601 UTC timestamps", "null probability / amount on some records"],
  },
  {
    id: "s3-billing", dataset: "subscriptions", domain: "Customer Success", system: "aws-s3", systemLabel: "AWS S3",
    title: "Subscription billing", location: "s3://kestrel-demo-exports/billing/subscriptions.csv", format: "CSV (database export)",
    parser: "csv", bundledPath: "data/sources/aws-s3/billing/subscriptions.csv", envVar: "EIOS_BILLING_S3_URL", owner: "Billing system",
    conventions: ["snake_case columns", "Postgres timestamptz ('2026-01-05 00:00:00+00')", "Lower-case status"],
  },
  {
    id: "azure-erp", dataset: "invoices", domain: "Finance", system: "azure-blob", systemLabel: "Azure Blob Storage",
    title: "ERP invoices", location: "https://kestreldemo.blob.core.windows.net/erp/invoices.json", format: "JSON (OData envelope)",
    parser: "odata-json", bundledPath: "data/sources/azure-blob/erp/invoices.json", envVar: "EIOS_ERP_BLOB_URL", owner: "ERP (nightly export)",
    conventions: ["UPPER_SNAKE keys", "YYYYMMDD date strings", "Customer names in upper case", "Credit notes as negative amounts"],
  },
  {
    id: "azure-servicedesk", dataset: "tickets", domain: "Support", system: "azure-blob", systemLabel: "Azure Blob Storage",
    title: "Service desk tickets", location: "https://kestreldemo.blob.core.windows.net/servicedesk/tickets.json", format: "JSON (OData envelope)",
    parser: "odata-json", bundledPath: "data/sources/azure-blob/servicedesk/tickets.json", envVar: "EIOS_TICKETS_BLOB_URL", owner: "Service desk",
    conventions: ["Assignee as an email address, not a name", "ISO-8601 UTC timestamps", "Y/N flags"],
  },
];

export interface Extract {
  source: SourceDef;
  mode: "bundled" | "live";
  records: RawRecord[];
  bytes: number;
  fetchedAt: string;
  ms: number;
}

async function readBytes(def: SourceDef): Promise<{ buf: Buffer; mode: "bundled" | "live" }> {
  const url = process.env[def.envVar];
  if (url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`${def.title}: live fetch failed with HTTP ${res.status}`);
    return { buf: Buffer.from(await res.arrayBuffer()), mode: "live" };
  }
  // Statically scoped to data/sources so the bundler traces only that folder.
  const rel = def.bundledPath.replace(/^data\/sources\//, "");
  return { buf: fs.readFileSync(path.join(process.cwd(), "data", "sources", rel)), mode: "bundled" };
}

// RFC 4180 CSV: quoted fields, escaped quotes, commas and newlines inside quotes.
export function parseCsv(text: string): RawRecord[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQuotes) {
      if (c === '"') {
        if (t[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  if (!header) return [];
  return body
    .filter((r) => r.some((v) => v.trim() !== ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

function parseXlsx(buf: Buffer, sheet: string, headerFirst: boolean): RawRecord[] {
  const wb = XLSX.read(buf, { type: "buffer", cellDates: true });
  const ws = wb.Sheets[sheet] ?? wb.Sheets[wb.SheetNames[0]];
  if (headerFirst) {
    // blankrows: true keeps spacer rows so the transform can count and drop them.
    return XLSX.utils.sheet_to_json<RawRecord>(ws, { defval: null, raw: true, blankrows: true });
  }
  // Wide finance layouts: hand back the raw grid; the transform finds the header row.
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true, blankrows: false });
  return grid.map((cells, i) => ({ __row: i, cells }));
}

export async function extract(def: SourceDef): Promise<Extract> {
  const t0 = Date.now();
  const { buf, mode } = await readBytes(def);
  let records: RawRecord[];
  switch (def.parser) {
    case "xlsx-table": records = parseXlsx(buf, def.sheet!, true); break;
    case "xlsx-wide": records = parseXlsx(buf, def.sheet!, false); break;
    case "csv": records = parseCsv(buf.toString("utf8")); break;
    case "jsonl": records = buf.toString("utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)); break;
    case "odata-json": {
      const doc = JSON.parse(buf.toString("utf8"));
      records = Array.isArray(doc) ? doc : doc.value;
      break;
    }
  }
  return { source: def, mode, records, bytes: buf.length, fetchedAt: new Date().toISOString(), ms: Date.now() - t0 };
}

export interface Person { name: string; role: string; team: string }
export interface Manifest { as_of: string; company: string; people: Person[]; email_domain: string; counts: Record<string, number> }

export function readManifest(): Manifest {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "sources", "manifest.json"), "utf8"));
}
