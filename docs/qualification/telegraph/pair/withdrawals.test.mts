/**
 * Run with replay.py --withdrawals-only. Real API child processes share the
 * pair fixture's PostgreSQL tables. The broadcast journal stands in for the
 * hosted channel. Feed its actual audience and event to the receiving API.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { once } from "node:events";
import { makeWorld, gate, ANA, BEN, CLEO, REQUEST, type World, type Api }
  from "../../../../artifacts/api-server/src/test/helpers/acceptRecoveryWorld.ts";
import { publishToUsersLocal } from "../../../../artifacts/api-server/src/lib/telegraphEvents.ts";
import { _setTestServiceClient } from "../../../../artifacts/api-server/src/lib/supabase.ts";
import stream from "../../../../artifacts/api-server/src/routes/telegraphStream.ts";

if (!process.env.LAB_PG) throw new Error("Use the disposable PostgreSQL runner");
const requireApi = createRequire(new URL("../../../../artifacts/api-server/package.json", import.meta.url));
const cancel = (a: Api) => a.call(ANA, "POST", `/message-requests/${REQUEST}/cancel`);
const notices = (w: World) => w.journal().filter(e => e.kind === "event" && e.type === "request.cancelled");
async function status(a: Api, pending: boolean) {
  const r = await a.call(ANA, "GET", `/users/${BEN}/outgoing-request`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {pending, requestId: pending ? REQUEST : null});
}

async function streams(w: World) {
  const app = requireApi("express")();
  const db = requireApi("@supabase/supabase-js").createClient(w.gw.url, "api-3", {
    auth: {autoRefreshToken:false, persistSession:false},
  });
  _setTestServiceClient(db);
  app.use("/api", stream);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const controller = new AbortController();
  const close = () => {
    controller.abort();
    server.closeAllConnections();
    server.close();
    _setTestServiceClient(null);
  };
  async function connect(who: string) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/telegraph/stream`, {
      headers: {authorization: `Bearer token-${who}`},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    assert.equal(response.status, 200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    async function next() {
      while (!pending.includes("\n\n")) {
        const item = await reader.read();
        assert.ok(!item.done);
        pending += item.value;
      }
      const end = pending.indexOf("\n\n");
      const data = pending.slice(0,end).split("\n").find(line=>line.startsWith("data: "));
      pending = pending.slice(end+2);
      assert.ok(data);
      return JSON.parse(data.slice(6));
    }
    assert.equal((await next()).userId, who);
    assert.equal((await next()).type, "stream.resumed");
    return next;
  }
  try {
    const [sender, otherSender, recipient, unrelated] = await Promise.all([ANA,ANA,BEN,CLEO].map(connect));
    return { sender, otherSender, recipient, unrelated, close };
  } catch (error) {
    close();
    throw error;
  }
}

for (const scenario of ["commit", "death-after-write", "accept-wins", "decline-wins"] as const) {
  it(`sender withdrawal on two API workers: ${scenario}`, {timeout:30000}, async () => {
    const w = await makeWorld();
    const held = gate();
    let audience: Awaited<ReturnType<typeof streams>> | undefined;
    try {
      const first = await w.api();
      const other = await w.api();
      if (scenario === "commit") audience = await streams(w);
      await status(other,true);
      const after = scenario === "death-after-write";
      w.gw[after ? "after" : "before"] = async op => {
        if (op.worker === first.name && op.label === "request:cancelled") await held.arrive();
      };
      const pending = cancel(first);
      await Promise.race([held.reached, pending.then(r=>assert.fail(`did not reach the write, HTTP ${r.status}`))]);
      assert.equal(notices(w).length,0);
      await status(other,!after);
      if (after) await first.kill();
      if (scenario === "accept-wins") assert.equal((await other.accept(BEN,REQUEST)).status,200);
      if (scenario === "decline-wins")
        assert.equal((await other.call(BEN,"POST",`/message-requests/${REQUEST}/decline`)).status,200);
      held.open();
      const reply = await pending;
      if (after) assert.ok(reply.lost);
      else assert.equal(reply.status,scenario === "commit" ? 200 : 400);
      await status(other,false);
      const expected = scenario === "accept-wins" ? "accepted" : scenario === "decline-wins" ? "declined" : "cancelled";
      const committed = await w.gw.rows("message_requests",{id:REQUEST});
      assert.equal(committed.length,1);
      assert.equal(committed[0]?.status, expected);
      // A lost response can be retried on the surviving worker. Only a
      // matching cancellation can replay successfully (see telegraphDecisions).
      const published = notices(w).length;
      const replay = await cancel(other);
      if (expected === "cancelled") {
        assert.equal(replay.status,200);
        assert.deepEqual(replay.body,{status:"cancelled",requestId:REQUEST});
      } else {
        assert.equal(replay.status,400);
      }
      assert.deepEqual(await w.gw.rows("message_requests",{id:REQUEST}), committed);
      assert.equal(notices(w).length,published);
      if (!audience) {
        assert.deepEqual(notices(w),[]);
        return;
      }
      const events = notices(w);
      assert.equal(events.length,1);
      const [event] = events;
      assert.deepEqual(event.to,[ANA]);
      assert.deepEqual(event.payload,{requestId:REQUEST});
      assert.equal(event.threadId,null);
      const ts = new Date().toISOString();
      const frame = {type:event.type, payload:event.payload, ts};
      publishToUsersLocal(event.to, frame);
      // A later frame marks the end of the observation without sleeping.
      publishToUsersLocal([BEN,CLEO], {type:"stream.resumed",ts});
      for (const read of [audience.sender,audience.otherSender]) assert.deepEqual(await read(),frame);
      for (const read of [audience.recipient,audience.unrelated]) assert.equal((await read()).type,"stream.resumed");
    } finally {
      held.open();
      audience?.close();
      await w.close();
    }
  });
}
