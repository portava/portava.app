import assert from "node:assert/strict";

/** Narrow untrusted JSON only after checking the shape used by a test. */
export function jsonObject(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), "Expected a JSON object");
  return value as Record<string, unknown>;
}
