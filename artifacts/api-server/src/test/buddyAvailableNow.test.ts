/**
 * "Available now" with a time is over when the time is over (lib/buddyAvailableNow.ts). Nobody turns the stored switch back
 * at that moment, so whoever reads it has to read its time as well. The routes run against a database in
 * db/buddyBookingDecisions.db.test.ts; here is the rule itself, and that no reader goes round it.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { isAvailableNow, whereAvailableNow } from "../lib/buddyAvailableNow.js";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");

// This callback receives a command, never a stored profile. Match just this
// single write (including the expiry), leaving every row read in the file visible.
const activationWrite = 'const write = (more: { available_now?: true }) => serviceClient.from("rent_buddy_profiles").update(more.available_now ? { ...patch, available_now: true, available_now_until: null } : patch)';
const withoutActivationWrite = (text: string) => text.replace(activationWrite, "");

describe("available now", () => {
  it("distinguishes an activation write from a read or a write missing its expiry", () => {
    const read = "row.available_now ? show() : hide()";
    assert.equal(withoutActivationWrite(activationWrite + read), read);
    const partial = activationWrite.replace(", available_now_until: null", "");
    assert.equal(withoutActivationWrite(partial), partial);
  });

  it("holds until its time, and without a time until it is switched off", () => {
    const at = (available_now: unknown, available_now_until?: unknown) => isAvailableNow({ available_now, available_now_until }, NOW);
    assert.deepEqual([at(true), at(true, null), at(true, "2026-06-01T12:00:00.001Z"), at(true, "2026-06-01T14:30:00+02:00")], [true, true, true, true]);
    assert.deepEqual([at(true, "2026-06-01T12:00:00.000Z"), at(true, "2026-06-01T13:59:00+02:00"), at(false), at(false, "2026-06-02T00:00:00Z"), at(null), at(true, "soon")], [false, false, false, false, false, false]);
    assert.deepEqual([isAvailableNow(null), isAvailableNow(undefined)], [false, false]);
  });

  it("asks the database for the same", () => {
    const asked: unknown[] = [], q = { eq: (...a: unknown[]) => { asked.push(a); return q; }, or: (a: string) => { asked.push(a); return q; } };
    assert.equal(whereAvailableNow(q, NOW), q);
    assert.deepEqual(asked, [["available_now", true], "available_now_until.is.null,available_now_until.gt.2026-06-01T12:00:00.000Z"]);
  });

  it("is read with its time everywhere", () => {
    const src = new URL("..", import.meta.url).pathname, found: string[] = [];
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (["test", "__tests__", "scripts", "migrations"].includes(e.name) ? [] : files(join(dir, e.name))) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []);
    for (const file of files(src)) {
      const name = relative(src, file);
      if (name === "lib/buddyAvailableNow.ts" || name === "lib/database.types.ts") continue;
      const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      // A row's switch read by itself, or a query for the switch alone. The Wall asks for both columns and then for the rule.
      const reads = name === "routes/rentABuddy.ts" ? withoutActivationWrite(text) : text;
      for (const [hit] of reads.matchAll(/(?:\.eq\("available_now", true\)|\.available_now\b(?! !== true\) continue| = )).*/g)) {
        if (name === "services/wall/WallCandidateLoaders.ts" && hit.startsWith(".eq(") && text.includes("isAvailableNow(row,")) continue;
        found.push(`${name}: ${hit.slice(0, 90)}`);
      }
      // A list of columns that leaves the time out.
      for (const [list] of text.matchAll(/"[^"\n]*, available_now\b(?!_)[^"\n]*"(?:\s*\+\s*"[^"\n]*")*/g)) if (!list.includes("available_now_until")) found.push(`${name}: ${list.slice(0, 90)}`);
    }
    assert.deepEqual(found, []);
  });
});
