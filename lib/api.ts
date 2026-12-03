// Small helpers shared by the route handlers.
import { NextResponse } from "next/server";

export function json(data: unknown, init: ResponseInit = {}) {
  return NextResponse.json(data, { ...init, headers: { "Cache-Control": "no-store", ...(init.headers ?? {}) } });
}

export function fail(message: string, status = 400) {
  return json({ error: message }, { status });
}

/** Wraps a handler so an exception becomes a JSON error, never a stack trace. */
export function safe<T extends unknown[]>(fn: (...args: T) => Promise<Response>) {
  return async (...args: T): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      console.error(e);
      return fail(e instanceof Error ? e.message : "Unexpected error", 500);
    }
  };
}
