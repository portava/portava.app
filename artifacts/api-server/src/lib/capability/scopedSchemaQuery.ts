import { logger } from "../logger.js";

import { scopedSchemaObjects, type ScopedSchema as Scope } from "./scopedSchemaObjects.js";

type Issue = { code?: string; message: string; unavailableSchema?: Scope };
const lastReport = new Map<Scope, number>();
const missingCodes = new Set(["PGRST202", "42883", "PGRST204", "42703", "PGRST205", "42P01"]);

/** Preserve a refusal even when a driver returns both data and an error. A
 * missing rollout object gets a distinct diagnostic. Never log query arguments,
 * driver messages (which can contain user input), or returned rows. */
export async function scopedSchemaQuery<T = unknown>(
  scope: Scope, query: () => PromiseLike<{ data?: T | null; error?: unknown }>,
): Promise<{ data: T | null; error: Issue | null }> {
  let failure: unknown;
  try {
    const result = await query();
    if (result && result.error == null) return { data: result.data ?? null, error: null };
    failure = result?.error;
  } catch (error) {
    failure = error;
  }
  const raw = failure as { code?: string; message?: string } | null;
  const code = typeof raw?.code === "string" ? raw.code : undefined;
  const message = typeof raw?.message === "string" ? raw.message : "Database query unavailable";
  const names = scopedSchemaObjects[scope];
  const unavailable = code && missingCodes.has(code) && names.some(key => {
    const name = key.split(".").at(-1)!.replace(/\(\)$/, "");
    return new RegExp("\\b" + name + "\\b", "i").test(message);
  });
  if (unavailable && Date.now() - (lastReport.get(scope) ?? 0) >= 60_000) {
    lastReport.set(scope, Date.now());
    logger.warn({ scope, code }, "Database schema unavailable for the requested operation");
  }
  return { data: null, error: unavailable ? { code, message, unavailableSchema: scope } : { code, message } };
}
