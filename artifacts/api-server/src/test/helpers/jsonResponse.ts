import assert from "node:assert/strict";

/** Narrow untrusted JSON only after checking the shape used by a test. */
export function jsonObject(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), "Expected a JSON object");
  return value as Record<string, unknown>;
}

export function jsonArray(value: unknown): unknown[] {
  assert.ok(Array.isArray(value), "Expected a JSON array");
  return value;
}

export function jsonRows(value: unknown): Record<string, unknown>[] {
  return jsonArray(value).map(jsonObject);
}

export function jsonString(value: unknown): string {
  assert.ok(typeof value === "string", "Expected a JSON string");
  return value;
}

export function jsonNumber(value: unknown): number {
  assert.ok(typeof value === "number", "Expected a JSON number");
  return value;
}
