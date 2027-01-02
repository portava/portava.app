import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  IDS_PER_READ, PARTS_AT_ONCE, byOrder, countByIds, idParts, leaveOutBoth,
  readByIds, readByPairs, readFirstByIds,
} from "../lib/idParts.js";
import { readRecentMessages, readRosterPaged } from "../services/telegraph/inboxReads.js";

const ids = Array.from({ length: 1103 }, (_, i) => String(i).padStart(36, "0"));
test("large accounts keep every identifier once and stay within the encoded URL budget", () => {
  const values = [...ids, "場所".repeat(20), ...ids];
  const parts = idParts(values);
  assert.deepEqual(parts.flat(), [...new Set(values)]);
  assert.ok(parts.every(p => p.length <= IDS_PER_READ && p.reduce((n, id) => n + encodeURIComponent(id).length + 3, 0) <= 39 * IDS_PER_READ));
});

test("a failed part never yields partial results or starts the next batch", async () => {
  let reads = 0;
  const result = await readByIds(ids, async part => {
    reads++;
    return part.includes(ids[175]!) ? { error: new Error("offline") } : { data: part };
  });
  assert.equal(result.data, null);
  assert.match(result.error.message, /offline/);
  assert.equal(reads, PARTS_AT_ONCE);
  assert.deepEqual(await readByIds([], async () => assert.fail("empty read")), { data: [], error: null });
});

test("pairs and exclusions share the same address budget", async () => {
  const left = ids.slice(0, 218), right = ids.slice(218, 438);
  const rows = await readByPairs<number>(left, right, async (a, b) => {
    assert.ok(a.length + b.length <= IDS_PER_READ);
    return { data: [a.length * b.length] };
  });
  assert.equal(rows.data!.reduce((n, count) => n + count, 0), left.length * right.length);
  const [first, second] = leaveOutBoth(new Set(left), new Set(right));
  for (const [expected, part] of [[left, first], [right, second]] as const) {
    assert.deepEqual([...part.first!.slice(1, -1).split(","), ...part.rest], expected);
  }
});

test("global pagination merges sorted parts before applying an offset", async () => {
  const order = [{ column: "id", ascending: false }];
  const result = await readFirstByIds(ids, part => {
    const sorted = part.map(id => ({ id })).sort(byOrder(order));
    return { order: () => ({ limit: (n: number) => Promise.resolve({ data: sorted.slice(0, n) }) }) };
  }, { order, from: 148, limit: 7 });
  assert.deepEqual(result.data?.map(row => row.id), [...ids].reverse().slice(148, 155));
});

test("microseconds and nulls preserve the database sort order", () => {
  const values = [null, "2026-01-01T00:00:00.100021Z", "2026-01-01T01:00:00.100029+01:00"];
  const sorted = values.map(at => ({ at })).sort(byOrder([{ column: "at", ascending: false, nullsFirst: false }]));
  assert.deepEqual(sorted.map(x => x.at), [values[2], values[1], null]);
});

test("a missing count cannot masquerade as zero", async () => {
  assert.equal((await countByIds(ids, async part => ({ count: part.length }))).count, ids.length);
  assert.equal((await countByIds(ids, async part => ({ count: part.includes(ids[0]!) ? null : part.length }))).count, null);
});

test("1,103 threads load all members and unread summaries without fetching message bodies", async () => {
  const client = { from(table: string) {
    let part: string[] = [];
    const query = {
      select(columns: string) {
        assert.equal(columns, table === "messages" ? "thread_id, sender_id, created_at" : "user_id, thread_id");
        return query;
      },
      in(column: string, input: string[]) {
        assert.equal(column, "thread_id");
        assert.ok(input.length <= IDS_PER_READ);
        part = input;
        return query;
      },
      is: () => query, order: () => query,
      limit: () => ({ data: part.map(thread_id => ({ thread_id })) }),
      range: () => ({ data: part.map(thread_id => ({ thread_id })) }),
    };
    return query;
  } };
  const messages = await readRecentMessages(client, ids, "thread_id, sender_id, created_at");
  const members = await readRosterPaged(client, ids);
  assert.ok(messages.ok && members.ok);
  assert.deepEqual(messages.value.rows.map(m => m.thread_id), ids);
  assert.deepEqual(members.value.map(m => m.thread_id), ids);
  assert.equal(messages.value.truncated, false);
});
