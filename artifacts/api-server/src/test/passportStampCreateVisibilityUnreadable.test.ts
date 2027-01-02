/**
 * createStamp writes a stamp's visibility from the owner's default-stamp-visibility
 * preference. supabase-js RESOLVES on a database error, so an unreadable
 * preference row arrives as `{ data: null, error }`, the same `data` a user who
 * never chose one produces. createStamp read that as "public" and wrote the stamp
 * visible to everyone. An unreadable preference now writes the stamp private; a
 * genuinely absent row keeps the documented public default.
 *
 * Every degraded case is paired with a healthy control on the same fake, so the
 * fixture is provably able to produce the public write.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStamp } from "../services/passport/PassportStampService.js";

type Prefs = "error" | "throw" | "absent" | { default_stamp_visibility: string };

function makeDb(prefs: Prefs) {
  const inserted: any[] = [];
  const from = (table: string) => {
    let op = "select";
    const chain: any = new Proxy({}, {
      get: (_t, key) => {
        if (key === "then") {
          return (resolve: any) => {
            if (table === "passport_visibility_preferences") {
              if (prefs === "throw") throw new Error("preferences read threw (planted)");
              if (prefs === "error") return resolve({ data: null, error: { message: "preferences unreadable (planted)", code: "XX000" } });
              return resolve({ data: prefs === "absent" ? null : prefs, error: null });
            }
            if (table === "passport_stamps" && op === "insert") return resolve({ data: { id: "stamp-1" }, error: null });
            return resolve({ data: null, error: null });
          };
        }
        if (key === "insert") return (row: any) => { op = "insert"; if (table === "passport_stamps") inserted.push(row); return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  return { db: { from } as any, inserted };
}

const input = { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", stampType: "city", country: "Vietnam", city: "Da Nang" } as any;

async function visibilityWritten(prefs: Prefs) {
  const { db, inserted } = makeDb(prefs);
  const result = await createStamp(db, input);
  assert.equal(result?.isNew, true, "the stamp must still be created");
  assert.equal(inserted.length, 1);
  return inserted[0].visibility;
}

test("a healthy absent preference keeps the documented public default (control)", async () => {
  assert.equal(await visibilityWritten("absent"), "public");
});

test("a healthy stored preference is honoured (control)", async () => {
  assert.equal(await visibilityWritten({ default_stamp_visibility: "friends_only" }), "friends_only");
  assert.equal(await visibilityWritten({ default_stamp_visibility: "private" }), "private");
});

test("an unreadable preference writes the stamp private, not public", async () => {
  assert.equal(await visibilityWritten("error"), "private");
});

test("a preference read that throws writes the stamp private, not public", async () => {
  assert.equal(await visibilityWritten("throw"), "private");
});
