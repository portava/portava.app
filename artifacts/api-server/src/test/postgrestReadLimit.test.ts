import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createReadLimit } from "../lib/postgrestReadLimit.js";

const base = "https://project.example.test";
const path = base + "/rest/v1/profiles";

test("separate service clients share six read slots without mixing callers", async () => {
  const wrap = createReadLimit();
  const started: string[] = [];
  let active = 0, peak = 0;
  const send: typeof fetch = async (_url, init) => {
    peak = Math.max(peak, ++active);
    const id = new Headers(init?.headers).get("x-test-viewer")!;
    started.push(id);
    await setImmediate();
    active--;
    return new Response(id);
  };
  const clients = [wrap(base, send), wrap(base, send)];
  const ids = Array.from({ length: 80 }, (_, i) => String(i));
  const replies = await Promise.all(ids.map(async (id, i) => {
    const response = await clients[i % 2]!(new URL(path), { headers: { "x-test-viewer": id } });
    return response.text();
  }));
  assert.equal(peak, 6);
  assert.deepEqual(started, ids);
  assert.deepEqual(replies, ids);
});

test("an aborted waiting HEAD is removed, failed reads release their slot, requests are not replayed", async () => {
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  let calls = 0;
  const send = createReadLimit(1)(base, async () => {
    if (++calls === 1) { await hold; throw Error("offline"); }
    return new Response();
  });
  const first = assert.rejects(send(path), /offline/);
  const ac = new AbortController();
  const waiting = assert.rejects(send(new Request(path, { method: "HEAD", signal: ac.signal })), /aborted/i);
  const last = send(path);
  ac.abort();
  await waiting;
  assert.equal(calls, 1);
  release();
  await first;
  await last;
  assert.equal(calls, 2);
});

test("overload stays bounded and does not delay auth, storage, other hosts or mutations", async () => {
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  const send = createReadLimit(1, 1, 40)(base, async (url, init) => {
    if (url === path && !init?.method) await hold;
    return new Response();
  });
  const first = send(path);
  const expired = assert.rejects(send(path), /queue_timeout/);
  await assert.rejects(send(path), /queue_full/);
  await send(base + "/auth/v1/user");
  await send(base + "/storage/v1/object");
  await send("https://other.example.test/rest/v1/profiles");
  for (const method of ["POST", "PATCH", "DELETE"]) await send(path, { method });
  await expired;
  release();
  await first;
  await send(path);
});
