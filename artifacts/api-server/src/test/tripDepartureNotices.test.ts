import { it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deliverDeparture, departurePass, sameMembership } from "../server/trips/departureNotices.js";

const target = { trip: "trip", person: "person", membership: "2026-11-12T09:01:00.000123+00:00" };
const job = { ...target, lease: "first" };
function fixture(...claims: unknown[]) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const client = { async rpc(name: string, params: Record<string, unknown>) {
    calls.push([name, params]);
    return { data: name === "claim_trip_departure_notice" ? claims.shift() ?? {} : true, error: null };
  } } as unknown as SupabaseClient;
  return { calls, client };
}

it("matches the same instant across offsets without confusing different memberships in a millisecond", () => {
  assert.ok(sameMembership(target.membership, "2026-11-12T10:01:00.000123+01:00"));
  assert.ok(!sameMembership(target.membership, "2026-11-12T09:01:00.000124Z"));
  assert.ok(!sameMembership("bad", "bad"));
});

it("claims exactly the departing seat and acknowledges only its lease", async () => {
  const { client, calls } = fixture(job);
  await deliverDeparture(client, async (...args) => {
    assert.deepEqual(args, [client, target.trip, target.person, target.membership]);
    return null;
  }, target);
  const args = { p_trip: target.trip, p_person: target.person, p_membership: target.membership };
  assert.deepEqual(calls, [["claim_trip_departure_notice", args], ["finish_trip_departure_notice", { ...args, p_lease: "first" }]]);
});

it("does not deliver malformed, superseded or discarded work", async () => {
  const { client, calls } = fixture({ ...job, person: "someone else" }, { ...job, lease: null }, { discarded: true }, {});
  const send = async () => assert.fail("unexpected send");
  await assert.rejects(deliverDeparture(client, send, target), /Mismatched/);
  await assert.rejects(deliverDeparture(client, send), /Mismatched/);
  assert.equal(await deliverDeparture(client, send), true);
  assert.equal(await deliverDeparture(client, send), false);
  assert.equal(calls.length, 4);
});

it("leaves uncertain writes for a replacement worker and finishes with the new lease", async () => {
  const { client, calls } = fixture(job, { ...job, lease: "next" });
  const errors: unknown[] = [];
  await departurePass(() => client, async () => "unavailable", e => errors.push(e))();
  assert.equal(errors[0], "unavailable");
  assert.equal(calls.length, 1);
  await departurePass(() => client, async () => null, e => errors.push(e))();
  assert.equal(errors.length, 1);
  assert.equal(calls[2]?.[1].p_lease, "next");
  assert.equal(calls.length, 4);
});

it("does not overlap polls or take more than sixteen jobs", async () => {
  const { client, calls } = fixture(...Array.from({ length: 20 }, () => ({ discarded: true })));
  const pass = departurePass(() => client, async () => assert.fail(), () => assert.fail());
  await Promise.all([pass(), pass()]);
  assert.equal(calls.length, 16);
});

it("keeps work pending on claim failure and rejects an expired acknowledgement", async () => {
  const client = { async rpc() { return { data: null, error: new Error("offline") }; } } as unknown as SupabaseClient;
  await assert.rejects(deliverDeparture(client, async () => assert.fail()), /offline/);
  const old = { async rpc(name: string) {
    return { data: name === "claim_trip_departure_notice" ? job : false, error: null };
  } } as unknown as SupabaseClient;
  await assert.rejects(deliverDeparture(old, async () => null), /lease changed/);
});

it("does not finish an interrupted write and lets another process acknowledge a confirmed duplicate", async () => {
  const { client, calls } = fixture(job, { ...job, lease: "replacement" });
  const stored = new Set<string>();
  let pushes = 0;
  const store = async (_sc: SupabaseClient, trip: string, person: string, membership: string) => {
    const key = [trip, person, membership].join("/");
    if (stored.has(key)) return null;
    stored.add(key);
    pushes++;
    throw new Error("crashed before acknowledgement");
  };
  await assert.rejects(deliverDeparture(client, store), /crashed/);
  await deliverDeparture(client, store);
  assert.equal(pushes, 1);
  assert.equal(calls[2]?.[1].p_lease, "replacement");
});
