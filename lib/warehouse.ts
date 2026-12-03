// The single platform: every source lands in one in-memory SQLite database.
//
// SQLite via sql.js (WebAssembly) rather than a hosted warehouse: it runs
// inside the serverless function with no server, no licence and no key, and
// it is real SQL - which is what the English-to-SQL assistant targets.
//
// Built once per server instance and cached; POST /api/sync rebuilds it.

import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { SOURCES, extract, readManifest, type Person, type SourceDef } from "./sources";
import { transform, type Quality, type Row } from "./transform";

export interface SourceStatus {
  id: string;
  domain: string;
  dataset: string;
  system: SourceDef["system"];
  systemLabel: string;
  title: string;
  location: string;
  format: string;
  owner: string;
  conventions: string[];
  mode: "bundled" | "live";
  envVar: string;
  bytes: number;
  ms: number;
  fetchedAt: string;
  quality: Quality;
  error?: string;
}

export interface ColumnInfo { name: string; type: "TEXT" | "REAL" | "INTEGER" }
export interface TableInfo { name: string; rows: number; columns: ColumnInfo[]; source: string }

export interface Warehouse {
  db: Database;
  asOf: string;
  company: string;
  people: Person[];
  sources: SourceStatus[];
  tables: TableInfo[];
  builtAt: string;
  buildMs: number;
}

export interface QueryResult {
  columns: string[];
  rows: (string | number | null)[][];
}

let sqlPromise: Promise<SqlJsStatic> | null = null;
function sql(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    const wasmPath = path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm");
    const wasmBinary = fs.readFileSync(wasmPath);
    sqlPromise = initSqlJs({ wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) as ArrayBuffer });
  }
  return sqlPromise;
}

function inferType(rows: Row[], col: string): ColumnInfo["type"] {
  let sawNumber = false;
  let allInt = true;
  for (const r of rows) {
    const v = r[col];
    if (v === null || v === undefined) continue;
    if (typeof v !== "number") return "TEXT";
    sawNumber = true;
    if (!Number.isInteger(v)) allInt = false;
  }
  if (!sawNumber) return "TEXT";
  return allInt && /(^is_|_count$|quantity|impressions|clicks|leads|sqls|rating|csat|sla_breached|mins$|days)/.test(col) ? "INTEGER" : "REAL";
}

function loadTable(db: Database, name: string, rows: Row[], source: string): TableInfo {
  const colNames = rows.length ? Object.keys(rows[0]) : [];
  const columns: ColumnInfo[] = colNames.map((c) => ({ name: c, type: inferType(rows, c) }));
  db.run(`DROP TABLE IF EXISTS ${name}`);
  db.run(`CREATE TABLE ${name} (${columns.map((c) => `"${c.name}" ${c.type}`).join(", ")})`);
  const stmt = db.prepare(`INSERT INTO ${name} VALUES (${columns.map(() => "?").join(", ")})`);
  db.run("BEGIN");
  for (const r of rows) stmt.run(colNames.map((c) => (r[c] === undefined ? null : r[c])));
  db.run("COMMIT");
  stmt.free();
  for (const c of ["event_date", "customer", "fy"]) {
    if (colNames.includes(c)) db.run(`CREATE INDEX IF NOT EXISTS idx_${name}_${c} ON ${name}("${c}")`);
  }
  return { name, rows: rows.length, columns, source };
}

async function build(): Promise<Warehouse> {
  const t0 = Date.now();
  const SQL = await sql();
  const db = new SQL.Database();
  const manifest = readManifest();
  const statuses: SourceStatus[] = [];
  const tables: TableInfo[] = [];

  // Extract all sources concurrently, as a real sync would.
  const extracts = await Promise.allSettled(SOURCES.map((s) => extract(s)));
  extracts.forEach((res, i) => {
    const def = SOURCES[i];
    const base = {
      id: def.id, domain: def.domain, dataset: def.dataset, system: def.system, systemLabel: def.systemLabel, title: def.title,
      location: def.location, format: def.format, owner: def.owner, conventions: def.conventions, envVar: def.envVar,
    };
    if (res.status === "rejected") {
      statuses.push({ ...base, mode: process.env[def.envVar] ? "live" : "bundled", bytes: 0, ms: 0, fetchedAt: new Date().toISOString(),
        quality: { rowsRead: 0, rowsLoaded: 0, blankRowsDropped: 0, moneyTextParsed: 0, nullTokens: 0, datesFromText: 0, namesMatched: 0, unpivotedCells: 0, unknownNames: [] },
        error: String(res.reason?.message ?? res.reason) });
      return;
    }
    const t = transform(res.value, manifest.people, manifest.email_domain, manifest.as_of);
    tables.push(loadTable(db, t.table, t.rows, def.id));
    statuses.push({ ...base, mode: res.value.mode, bytes: res.value.bytes, ms: res.value.ms, fetchedAt: res.value.fetchedAt, quality: t.quality });
  });

  // Conformed dimension: customers seen in any system, so cross-domain joins
  // (orders <-> invoices <-> tickets <-> subscriptions) work on one spelling.
  db.run(`CREATE TABLE customers AS
    SELECT customer, MAX(segment) AS segment, MAX(region) AS region, MAX(city) AS city, MIN(order_date) AS first_order_date
    FROM (
      SELECT customer, segment, region, city, order_date FROM sales WHERE order_status NOT IN ('Cancelled')
      UNION ALL SELECT account, segment, region, NULL, NULL FROM opportunities
      UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM subscriptions
      UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM invoices
      UNION ALL SELECT customer, NULL, NULL, NULL, NULL FROM tickets
    ) GROUP BY customer`);
  const custCols = runQuery(db, "PRAGMA table_info(customers)").rows.map((r) => ({ name: String(r[1]), type: "TEXT" as const }));
  tables.push({ name: "customers", rows: Number(runQuery(db, "SELECT COUNT(*) FROM customers").rows[0][0]), columns: custCols, source: "derived" });

  db.run("PRAGMA query_only = 1"); // nothing after the load may write

  const order = ["sales", "opportunities", "subscriptions", "invoices", "opex", "employees", "campaigns", "tickets", "customers"];
  tables.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

  return { db, asOf: manifest.as_of, company: manifest.company, people: manifest.people, sources: statuses, tables, builtAt: new Date().toISOString(), buildMs: Date.now() - t0 };
}

const g = globalThis as unknown as { __eiosWarehouse?: Promise<Warehouse> };

export function getWarehouse(): Promise<Warehouse> {
  if (!g.__eiosWarehouse) {
    g.__eiosWarehouse = build().catch((e) => { g.__eiosWarehouse = undefined; throw e; });
  }
  return g.__eiosWarehouse;
}

export async function rebuildWarehouse(): Promise<Warehouse> {
  const old = g.__eiosWarehouse;
  g.__eiosWarehouse = build();
  const w = await g.__eiosWarehouse;
  old?.then((o) => o.db.close()).catch(() => {});
  return w;
}

export function runQuery(db: Database, query: string, params: (string | number | null)[] = []): QueryResult {
  const stmt = db.prepare(query);
  try {
    stmt.bind(params);
    const columns = stmt.getColumnNames();
    const rows: QueryResult["rows"] = [];
    while (stmt.step()) rows.push(stmt.get() as QueryResult["rows"][number]);
    return { columns, rows };
  } finally {
    stmt.free();
  }
}

export function scalar(db: Database, query: string, params: (string | number | null)[] = []): number | null {
  const r = runQuery(db, query, params);
  const v = r.rows[0]?.[0];
  return typeof v === "number" ? v : v == null ? null : Number(v);
}
