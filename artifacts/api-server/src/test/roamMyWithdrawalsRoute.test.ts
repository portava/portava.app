import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { migrationContracts } from "../lib/capability/v2MigrationContracts.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient, getServiceClient } from "../lib/supabase.js";
import roamOutingsRouter from "../routes/roamOutings.js";

const VIEWER = "b1000000-0000-4000-a000-000000000001";
const OTHER = "b1000000-0000-4000-a000-000000000002";
const TOKEN = "roam-withdrawals-token";
const ITEM = {
  kind: "consent",
  id: "c1000000-0000-4000-a000-000000000001",
  outing: "d1000000-0000-4000-a000-000000000001",
  checkpoint: 3,
  startsAt: "2040-01-01T10:00:00+00:00",
};

let reply: { data: unknown; error: unknown };
let first: { data: unknown; error: unknown }[]; // answered before `reply`, in this order
let enabled: boolean;
let calls: { name: string; args: unknown }[];

function client() {
  return {
    auth: {
      getUser: async (token: string) => token === TOKEN
        ? { data: { user: { id: VIEWER } }, error: null }
        : { data: { user: null }, error: { message: "unauthorized" } },
    },
    from(table: string) {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        maybeSingle: async () => ({ data: table === "feature_flags" ? { enabled } : null, error: null }),
      };
      return builder;
    },
    async rpc(name: string, args: unknown) {
      calls.push({ name, args });
      return first.shift() ?? reply;
    },
  };
}

let server: ReturnType<typeof createServer>;
let base: string;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", roamOutingsRouter);
  server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
after(() => {
  _clearTestClient();
  _setTestServiceClient(null);
  if (server?.listening) server.close();
});
beforeEach(() => {
  reply = { data: { items: [ITEM] }, error: null };
  first = [];
  enabled = true;
  calls = [];
  _setTestClient(client(), true);
});
const read = (query = "", headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}` }) =>
  fetch(`${base}/roam/my-withdrawals${query}`, { headers });

describe("GET /roam/my-withdrawals", () => {
  it("returns the signed-in person's own list and ignores a requested actor", async () => {
    const response = await read(`?actor=${OTHER}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { items: [ITEM] });
    assert.deepEqual(calls, [{ name: "roam_my_withdrawals", args: { actor: VIEWER } }]);
  });

  it("returns an empty list as a success", async () => {
    reply = { data: { items: [] }, error: null };
    const response = await read();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { items: [] });
  });

  it("reads nothing without a session", async () => {
    assert.equal((await read("", {})).status, 401);
    assert.deepEqual(calls, []);
  });

  it("answers 404 without reading while Shared Moments is off", async () => {
    enabled = false;
    const response = await read();
    assert.equal(response.status, 404);
    assert.equal((await response.json() as { error: string }).error, "feature_disabled");
    assert.deepEqual(calls, []);
  });

  it("reports a failed read instead of an empty list", async () => {
    reply = { data: null, error: { message: "function public.roam_my_withdrawals does not exist" } };
    const response = await read();
    assert.equal(response.status, 500);
    const body = await response.text();
    assert.equal(JSON.parse(body).error, "db_error");
    assert.ok(!body.includes("roam_my_withdrawals"));
  });

  // The server's own service client with its migration check. The network is synthetic: nothing is dialled.
  for (const [mode, status] of [["not installed", 500], ["another version", 500], ["unreadable", 500], ["installed", 200]] as const) {
    it(`refuses instead of answering an empty list unless 4391 is verified: ${mode}`, async () => {
      const sent: string[] = [];
      const network: typeof fetch = async (input) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input));
        if (pathname === "/auth/v1/user") return Response.json({ id: VIEWER });
        if (pathname.endsWith("/schema_migration_ledger")) {
          if (mode === "unreadable") return Response.json({ message: "Synthetic failure" }, { status: 500 });
          return Response.json(migrationContracts.flatMap(([filename, checksum]) =>
            !filename.startsWith("4391_") || mode === "installed" ? [{ filename, checksum }]
              : mode === "not installed" ? [] : [{ filename, checksum: "0".repeat(64) }]));
        }
        if (pathname.endsWith("/feature_flags")) return Response.json([{ enabled: true }]);
        if (pathname.includes("/rpc/")) {
          sent.push(pathname);
          return Response.json({ items: [ITEM] });
        }
        return Response.json([]);
      };
      _setTestServiceClient(null); // build a new client on this network, not the one from the case before
      const service = getServiceClient(network);
      assert.ok(service, "the test command sets a synthetic target");
      _setTestClient(service, true);
      const response = await read();
      const body = await response.json() as { error?: string; items?: unknown };
      assert.equal(response.status, status);
      assert.equal(body.error, status === 200 ? undefined : "db_error");
      assert.deepEqual(body.items, status === 200 ? [ITEM] : undefined);
      assert.deepEqual(sent, status === 200 ? ["/rest/v1/rpc/roam_my_withdrawals"] : []);
    });
  }
});

describe("a withdrawal that PostgreSQL ended because of a deadlock", () => {
  const KEY = "e1000000-0000-4000-a000-000000000001";
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const own = (action: string) => () => post(`/roam/outings/${ITEM.outing}/actions`, { action, key: KEY, checkpoint: 1, requestId: ITEM.id });
  const link = (action: string) => () => post(`/roam/trip-links/${ITEM.id}`, action === "consent" ? { action, checkpoint: 1 } : { action });
  const deadlock = { data: null, error: { code: "40P01", message: "deadlock detected" } };
  const withdrawals = [["the booker's withdrawal", own("withdraw")], ["a guest's withdrawal of approval", link("revoke")]] as const;

  for (const [what, send] of withdrawals) {
    it(`${what} is asked for once more, with the same key`, async () => {
      first = [deadlock];
      reply = { data: { outcome: "withdrawn" }, error: null };
      const response = await send();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { outcome: "withdrawn" });
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1], calls[0]);
      if (calls[0]!.name === "roam_admission_command") assert.equal((calls[0]!.args as { p_key: string }).p_key, KEY);
    });

    it(`${what} is not asked for a third time`, async () => {
      reply = deadlock;
      assert.equal((await send()).status, 500);
      assert.equal(calls.length, 2);
    });

    // A lost connection or a timeout says nothing about what was stored.
    for (const code of ["57014", "08006", "", undefined]) it(`${what} is not repeated after another failure: ${code ?? "no code"}`, async () => {
      first = [{ data: null, error: { code, message: "failed" } }];
      assert.equal((await send()).status, 500);
      assert.equal(calls.length, 1);
    });
  }

  for (const [what, send] of [["a check-in", own("checkin")], ["an approval", link("consent")], ["a submission", link("submit")]] as const) it(`${what} is not repeated`, async () => {
    first = [deadlock];
    assert.equal((await send()).status, 500);
    assert.equal(calls.length, 1);
  });
});

// D13-3. The link is only being read by somebody else: 4343 answers party_review_required without storing anything.
describe("an action that meets a trip link in use for a moment", () => {
  const KEY = "e1000000-0000-4000-a000-000000000002";
  const act = (body: object) => fetch(`${base}/roam/outings/${ITEM.outing}/actions`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ key: KEY, checkpoint: 1, ...body }),
  });
  const review = { data: { error: "party_review_required" }, error: null };
  const approve = { action: "approve", bookerId: OTHER, requestId: ITEM.id, party: 2 };
  const checkin = { action: "checkin", requestId: ITEM.id };

  for (const [what, body] of [["an approval", approve], ["a check-in", checkin]] as const) {
    it(`${what} is asked for once more, with the same key, and the second answer is reported`, async () => {
      first = [review];
      reply = { data: { outcome: "done" }, error: null };
      const response = await act(body);
      assert.deepEqual([response.status, await response.json()], [200, { outcome: "done" }]);
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1], calls[0]);
      assert.equal((calls[0]!.args as { p_key: string }).p_key, KEY);
    });

    it(`${what} that really needs a new review is refused after the second answer`, async () => {
      reply = review;
      const response = await act(body);
      assert.deepEqual([response.status, await response.json()], [409, { error: "party_review_required" }]);
      assert.equal(calls.length, 2);
    });
  }

  it("any other answer, and any other action, is sent once", async () => {
    reply = { data: { error: "full" }, error: null };
    assert.equal((await act(approve)).status, 409);
    assert.equal(calls.length, 1);
    calls = [];
    reply = review;
    assert.equal((await act({ action: "withdraw", requestId: ITEM.id })).status, 409);
    assert.equal(calls.length, 1);
  });
});

// 4434. Adding or removing a co-host ends unsent reviews of the outing and does not wait for one that is being read.
describe("a host change that meets a review somebody is reading", () => {
  const KEY = "e1000000-0000-4000-a000-000000000003";
  const post = (path: string, body: object) => fetch(`${base}/roam/outings/${ITEM.outing}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ checkpoint: 1, ...body }),
  });
  const read = { data: null, error: { code: "55P03", message: 'could not obtain lock on row in relation "roam_trip_links"' } };
  const changes = [
    ["taking a co-host off", () => post("/actions", { action: "revoke_cohost", cohostId: OTHER, key: KEY })],
    ["accepting an invitation", () => post("/host-invites", { action: "accept", id: ITEM.id })],
  ] as const;

  for (const [what, send] of changes) {
    it(`${what} is asked for again, with the same key, until the reader is gone`, async () => {
      first = [read, read, read];
      reply = { data: { outcome: "done" }, error: null };
      const response = await send();
      assert.deepEqual([response.status, await response.json()], [200, { outcome: "done" }]);
      assert.equal(calls.length, 4);
      for (const call of calls) assert.deepEqual(call, calls[0]);
    });

    it(`${what} answers that the outing is busy when the reader stays, and stops asking`, async () => {
      reply = read;
      const response = await send();
      assert.deepEqual([response.status, await response.json()], [409, { error: "outing_busy" }], "nothing was stored, so the result is known");
      assert.equal(calls.length, 4);
    });

    for (const code of ["57014", "08006", "40P01", undefined]) it(`${what} is not repeated after another failure: ${code ?? "no code"}`, async () => {
      reply = { data: null, error: { code, message: "failed" } };
      assert.equal((await send()).status, 500);
      assert.equal(calls.length, 1);
    });
  }

  it("no other action is asked for again", async () => {
    reply = read;
    assert.equal((await post("/actions", { action: "pause", key: KEY })).status, 500);
    assert.equal((await post("/host-invites", { action: "close", id: ITEM.id })).status, 500);
    assert.equal(calls.length, 2);
  });
});

// After a host move another review of the same booker can already hold the new meeting. PostgreSQL then refuses the
// older one's place and rolls the approval back, so the answer is known.
describe("an approval whose place another review already has", () => {
  const send = (action: string) => fetch(`${base}/roam/trip-links/${ITEM.id}`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(action === "consent" ? { action, checkpoint: 2 } : { action }),
  });
  const duplicate = (index: string) => ({ data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${index}"` } });

  it("is refused with a review to look at again, not a server error, and is sent once", async () => {
    reply = duplicate("roam_current_trip_review");
    const response = await send("consent");
    assert.deepEqual([response.status, await response.json()], [409, { error: "review_selection_again" }]);
    assert.equal(calls.length, 1);
  });

  it("hides no other failure", async () => {
    reply = duplicate("another_index");
    assert.equal((await send("consent")).status, 500);
    reply = { data: null, error: { code: "57014", message: "canceling statement: roam_current_trip_review" } };
    assert.equal((await send("consent")).status, 500);
    reply = duplicate("roam_current_trip_review");
    assert.equal((await send("submit")).status, 500);
  });
});

describe("a coordinator change and the calls that meet it", () => {
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const deadlock = { data: null, error: { code: "40P01", message: "deadlock detected" } };
  const handover = () => post(`/trips/roam/${ITEM.id}/dispatch`, { checkpoint: 1, scope: "a".repeat(64) });
  const CYCLE = "f1000000-0000-4000-a000-000000000001";

  it("a handover that PostgreSQL ended is asked for once more, and the second answer is reported", async () => {
    first = [deadlock];
    reply = { data: { error: "party_review_required" }, error: null };
    const response = await handover();
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "party_review_required" });
    assert.deepEqual(calls.map((c) => c.name), ["roam_core_enqueue", "roam_core_enqueue"]);
    assert.deepEqual(calls[1], calls[0]);
  });

  it("a handover is not asked for a third time, nor repeated after another failure", async () => {
    reply = deadlock;
    assert.equal((await handover()).status, 500);
    assert.equal(calls.length, 2);
    calls = [];
    reply = { data: null, error: { code: "57014", message: "failed" } };
    assert.equal((await handover()).status, 500);
    assert.equal(calls.length, 1);
  });

  it("an approval carries the cycle the member was shown, and works without one", async () => {
    reply = { data: { error: "coordinator_changed" }, error: null };
    const response = await post(`/roam/trip-links/${ITEM.id}`, { action: "consent", checkpoint: 1, cycle: CYCLE });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "coordinator_changed" });
    reply = { data: { myConsent: true }, error: null };
    assert.equal((await post(`/roam/trip-links/${ITEM.id}`, { action: "consent", checkpoint: 1 })).status, 200);
    assert.deepEqual(calls.map((c) => (c.args as { terms: unknown }).terms), [{ checkpoint: 1, cycle: CYCLE }, { checkpoint: 1 }]);
    calls = [];
    assert.equal((await post(`/roam/trip-links/${ITEM.id}`, { action: "consent", checkpoint: 1, cycle: "earlier" })).status, 400);
    assert.deepEqual(calls, []);
  });
});
