import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { startRoamDeliveryWorker } from "../services/roam/InboxDelivery.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dispatchRoamOffer,
  type RoamDeliveryProvider,
} from "../services/roam/AssistedDelivery.js";

function store(allowed = true) {
  const steps: { op: string; proof: string | null }[] = [];
  return {
    steps,
    async rpc(_name: string, args: { op: string; proof: string | null }) {
      steps.push({ op: args.op, proof: args.proof });
      const data =
        args.op === "claim"
          ? { token: "fixture-token", recipient: "traveler" }
          : { allowed };
      return { data, error: null };
    },
  };
}

test("reconciles a lost external reply by original token without another effect", async () => {
  const db = store();
  let proof: string | null = null,
    effects = 0;
  const provider: RoamDeliveryProvider = {
    async lookup(token) {
      assert.equal(token, "fixture-token");
      return proof;
    },
    async settle(token, recipient, authorized) {
      assert.equal(token, "fixture-token");
      assert.equal(recipient, "traveler");
      assert.equal(await authorized(), true);
      effects++;
      proof = "provider receipt";
      throw Error("reply lost");
    },
  };
  await assert.rejects(dispatchRoamOffer(db, provider), /reply lost/);
  assert.deepEqual(
    db.steps.map((s) => s.op),
    ["claim", "authorize"],
  );
  assert.equal(await dispatchRoamOffer(db, provider), "accepted");
  assert.deepEqual(db.steps.at(-1), {
    op: "accepted",
    proof: "provider receipt",
  });
  assert.equal(effects, 1);
});

test("records a confirmed suppression when consent is withdrawn", async () => {
  const db = store(false);
  const result = await dispatchRoamOffer(db, {
    lookup: async () => null,
    settle: async (_t, _r, authorized) => {
      assert.equal(await authorized(), false);
      return { state: "suppressed" };
    },
  });
  assert.equal(result, "suppressed");
  assert.deepEqual(
    db.steps.map((s) => s.op),
    ["claim", "authorize", "suppressed"],
  );
});

test("an ambiguous lookup never authorizes another send", async () => {
  for (const lookup of [
    async () => undefined,
    async () => "  ",
    async () => {
      throw Error("timeout");
    },
  ]) {
    const db = store();
    let attempts = 0;
    const provider = {
      lookup,
      settle: async () => {
        attempts++;
        return { state: "suppressed" };
      },
    };
    await assert.rejects(
      dispatchRoamOffer(db, provider as RoamDeliveryProvider),
    );
    assert.equal(attempts, 0);
    assert.deepEqual(
      db.steps.map((s) => s.op),
      ["claim"],
    );
  }
});

test("leaves unknown outcomes and missing receipts available for reconciliation", async () => {
  for (const outcome of [
    null,
    { state: "pending" },
    { state: "accepted", receipt: " " },
    { state: "accepted" },
  ]) {
    const db = store();
    const provider = { lookup: async () => null, settle: async () => outcome };
    await assert.rejects(
      dispatchRoamOffer(db, provider as unknown as RoamDeliveryProvider),
    );
    assert.deepEqual(
      db.steps.map((s) => s.op),
      ["claim"],
    );
  }
});

test(
  "external worker claims only when a provider is bound, then reconciles its original receipt",
  { timeout: 2000 },
  async () => {
    const previous = process.env.ROAM_DELIVERY_CHANNEL;
    const steps: string[] = [];
    let done!: () => void;
    const idle = new Promise<void>((resolve) => {
      done = resolve;
    });
    const client = {
      async rpc(_name: string, args: { op: string; proof: string | null }) {
        const first = steps.length === 0;
        steps.push(args.op);
        if (args.op === "accepted")
          assert.equal(args.proof, "external-fixture-receipt");
        if (!first && args.op === "claim") done();
        return {
          data: first ? { token: "original-token", recipient: "traveler" } : {},
          error: null,
        };
      },
    };
    let stop: (() => void) | undefined;
    try {
      _setTestServiceClient(client as unknown as SupabaseClient);
      process.env.ROAM_DELIVERY_CHANNEL = "external";
      assert.equal(startRoamDeliveryWorker(), undefined);
      assert.equal(steps.length, 0);
      stop = startRoamDeliveryWorker({
        lookup: async (token) => {
          assert.equal(token, "original-token");
          return "external-fixture-receipt";
        },
        settle: async () => {
          throw Error("acknowledged delivery must not be resent");
        },
      });
      await idle;
      assert.deepEqual(steps, ["claim", "accepted", "claim"]);
    } finally {
      stop?.();
      _setTestServiceClient(null);
      if (previous === undefined) delete process.env.ROAM_DELIVERY_CHANNEL;
      else process.env.ROAM_DELIVERY_CHANNEL = previous;
    }
  },
);

test("inbox polling only opts into automatic issuance explicitly and still drains on issuance failure",
  { timeout: 5000 }, async () => {
    const previousChannel = process.env.ROAM_DELIVERY_CHANNEL;
    const previousAuto = process.env.ROAM_AUTO_LAST_CALL;
    try {
      process.env.ROAM_DELIVERY_CHANNEL = "app_inbox";
      for (const enabled of [false, true]) {
        if (enabled) process.env.ROAM_AUTO_LAST_CALL = "true";
        else delete process.env.ROAM_AUTO_LAST_CALL;
        const calls: unknown[] = [];
        let finish!: () => void;
        const claimed = new Promise<void>(resolve => { finish = resolve; });
        const client = {
          async rpc(name: string, args: { op?: string }) {
            if (name === "roam_issue_last_call") {
              calls.push(args);
              return { data: null, error: { message: "Unavailable" } };
            }
            calls.push(args.op);
            finish();
            return { data: { job: null }, error: null };
          },
        };
        _setTestServiceClient(client as unknown as SupabaseClient);
        const stop = startRoamDeliveryWorker();
        try {
          await claimed;
          assert.deepEqual(calls, enabled ? [{ target_outing: null }, "claim_app_inbox"] : ["claim_app_inbox"]);
        } finally { stop?.(); }
      }
    } finally {
      _setTestServiceClient(null);
      if (previousChannel === undefined) delete process.env.ROAM_DELIVERY_CHANNEL;
      else process.env.ROAM_DELIVERY_CHANNEL = previousChannel;
      if (previousAuto === undefined) delete process.env.ROAM_AUTO_LAST_CALL;
      else process.env.ROAM_AUTO_LAST_CALL = previousAuto;
    }
  });
