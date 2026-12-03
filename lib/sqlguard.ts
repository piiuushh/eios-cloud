// Read-only guard for SQL that did not come from our own code (the Ollama
// engine, or a user editing a generated query).
//
// Defence in depth: this check, plus PRAGMA query_only on the connection, plus
// the database being an in-memory copy rebuilt from source files. Any one of
// the three is enough to stop a write; all three together mean a bad query
// can at worst be slow, and the row cap bounds that too.

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|load_extension)\b/i;

export const MAX_ROWS = 500;

export function stripSql(sql: string): string {
  let s = sql.trim();
  // Models often wrap SQL in markdown fences or add a trailing explanation.
  const fence = s.match(/```(?:sql|sqlite)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  s = s.replace(/^sql\s*:\s*/i, "").trim();
  // Keep only the first statement.
  const semi = indexOfTopLevelSemicolon(s);
  if (semi >= 0) s = s.slice(0, semi).trim();
  return s;
}

function indexOfTopLevelSemicolon(s: string): number {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') q = c;
    else if (c === ";") return i;
  }
  return -1;
}

function withoutStringsAndComments(s: string): string {
  return s
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

export function validateReadOnly(sql: string): { ok: true; sql: string } | { ok: false; error: string } {
  const s = stripSql(sql);
  if (!s) return { ok: false, error: "Empty query." };
  if (s.length > 5000) return { ok: false, error: "Query too long." };
  const bare = withoutStringsAndComments(s);
  if (!/^\s*(select|with)\b/i.test(bare)) return { ok: false, error: "Only SELECT queries are allowed." };
  if (bare.includes(";")) return { ok: false, error: "Only one statement is allowed." };
  const bad = bare.match(FORBIDDEN);
  if (bad) return { ok: false, error: `'${bad[1].toUpperCase()}' is not allowed - the warehouse is read-only.` };
  return { ok: true, sql: s };
}

/** Wrap so no query can return more than MAX_ROWS to the browser. */
export function capped(sql: string): string {
  return `SELECT * FROM (${sql}) LIMIT ${MAX_ROWS}`;
}
