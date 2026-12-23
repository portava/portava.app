import { it } from "node:test";
import assert from "node:assert/strict";
import { carriedPayments, UnreadableError } from "../lib/adminOwnCases.js";

const id = "abcdef00-0000-4000-8abc-000000000001";
function history(data: unknown, error: unknown = null) {
  return { from(table: string) {
    assert.equal(table, "rent_buddy_monthly_payouts");
    return { select(fields: string) {
      assert.equal(fields, "id, carried_payment_ids");
      return { eq(key: string, value: string) {
        assert.deepEqual([key, value], ["id", id]);
        return Promise.resolve({ data, error });
      } };
    } };
  } };
}

for (const code of ["42703", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"]) {
  it(`blocks a decision if the payout history read returns ${code}`, async () => {
    await assert.rejects(carriedPayments(history(null, { code }), id), UnreadableError);
  });
}

it("rejects absent, ambiguous or malformed payout history", async () => {
  for (const rows of [[], [{}], [{ carried_payment_ids: [null] }], [{ carried_payment_ids: ["bad"] }],
    [{ carried_payment_ids: [] }, {}]]) {
    await assert.rejects(carriedPayments(history(rows), id), UnreadableError);
  }
});

it("distinguishes an explicitly empty list from a payment list", async () => {
  for (const ids of [[], [id, id.toUpperCase()]]) {
    assert.deepEqual(await carriedPayments(history([{ carried_payment_ids: ids }]), id), ids);
  }
});
