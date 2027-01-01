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
      const stored = await w.gw.rows("message_requests",{id:REQUEST});
      assert.deepEqual(stored.map(r=>r.status),[expected]);
      // The first worker publishes after it has answered. This message waits for that turn of its loop.
      if (!after) await first.advance(0);
      // The recipient is told after a look at the blocks, so their notice comes a little later than the sender's.
      for (const until = Date.now() + 5000; audience && notices(w).length < 2 && Date.now() < until;) await new Promise(r=>setTimeout(r,10));
      const told = notices(w), written = () => w.gw.ops.filter(op=>op.write).length, writes = written();
      assert.equal(told.length,audience ? 2 : 0);
      // The app sends a cancel again when its answer was lost, and either worker can get it.
      for (const worker of after ? [other] : [first,other]) {
        const again = await cancel(worker);
        if (expected === "cancelled") assert.deepEqual(again,{status:200,body:{status:"cancelled",requestId:REQUEST}});
        else assert.equal(again.status,400);
        await worker.advance(0);
      }
      assert.deepEqual(await w.gw.rows("message_requests",{id:REQUEST}),stored,"a repeat leaves the row as it is");
      assert.equal(written(),writes,"a repeat does not try to write");
      const events = notices(w);
      assert.deepEqual(events,told,"a repeat tells nobody a second time");
      if (!audience) return;
      assert.deepEqual(events.map(e=>e.to),[[ANA],[BEN]]);
      // The recipient learns the number of a request that their list has, and nothing about the sender.
      for (const event of events) {
        assert.deepEqual(event.payload,{requestId:REQUEST});
        assert.equal(event.threadId,null);
      }
      const [event] = events;
      const ts = new Date().toISOString();
      const frame = {type:event.type, payload:event.payload, ts};
      for (const sent of events) publishToUsersLocal(sent.to, {type:sent.type, payload:sent.payload, ts});
      // A later frame marks the end of the observation without sleeping.
      publishToUsersLocal([ANA,BEN,CLEO], {type:"stream.resumed",ts});
      for (const read of [audience.sender,audience.otherSender,audience.recipient]) assert.deepEqual(await read(),frame);
      for (const read of [audience.sender,audience.otherSender,audience.recipient,audience.unrelated])
        assert.equal((await read()).type,"stream.resumed");
    } finally {
      held.open();
      audience?.close();
      await w.close();
    }
  });
}
