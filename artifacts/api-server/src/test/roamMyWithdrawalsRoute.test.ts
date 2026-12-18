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
      return reply;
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
after(() => {
  _clearTestClient();
  _setTestServiceClient(null);
  server.close();
});
beforeEach(() => {
  reply = { data: { items: [ITEM] }, error: null };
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
