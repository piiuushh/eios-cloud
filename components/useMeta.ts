"use client";

import { useEffect, useState } from "react";
import type { Kind } from "@/lib/format";

export interface MetricInfo {
  key: string; label: string; domain: string; dataset: string; kind: "flow" | "balance" | "snapshot";
  expr: string; format: "money" | "int" | "pct" | "num" | "days" | "hours"; better: "up" | "down"; description: string;
}
export interface SourceInfo {
  id: string; domain: string; dataset: string; system: "excel" | "google-sheets" | "aws-s3" | "azure-blob"; systemLabel: string;
  title: string; location: string; format: string; owner: string; conventions: string[]; mode: "bundled" | "live"; envVar: string;
  bytes: number; ms: number; fetchedAt: string; error?: string;
  quality: { rowsRead: number; rowsLoaded: number; blankRowsDropped: number; moneyTextParsed: number; nullTokens: number; datesFromText: number; namesMatched: number; unpivotedCells: number; unknownNames: string[] };
}
export interface Meta {
  asOf: string; company: string; fyLabel: string; builtAt: string; buildMs: number;
  sources: SourceInfo[];
  tables: { name: string; rows: number; columns: { name: string; type: string }[]; source: string }[];
  domains: string[];
  metrics: MetricInfo[];
  dimensions: Record<string, { column: string; label: string }[]>;
  views: { key: string; label: string; domain: string; kind: "list" | "breakdown"; dataset: string; note?: string }[];
  suggestions: string[];
}

export interface Result {
  columns: string[];
  rows: (string | number | null)[][];
  kinds: Kind[];
  chart?: { type: "bar" | "line" | "none"; x?: string; y?: string[] };
}

let cache: Promise<Meta> | null = null;
export function loadMeta(force = false): Promise<Meta> {
  if (!cache || force) cache = fetch("/api/meta").then((r) => r.json());
  return cache;
}

export function useMeta(): Meta | null {
  const [m, setM] = useState<Meta | null>(null);
  useEffect(() => {
    let live = true;
    loadMeta().then((x) => live && setM(x)).catch(() => {});
    return () => { live = false; };
  }, []);
  return m;
}

export function metricKind(m: MetricInfo | undefined): Kind {
  if (!m) return "num";
  return m.format === "days" || m.format === "hours" ? "num" : m.format;
}
