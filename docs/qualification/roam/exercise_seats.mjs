import { exerciseReplacements } from "./exercise_replacements.mjs";
import { exerciseExtensions } from "./exercise_extensions.mjs";
import { exerciseAssistance } from "./exercise_assistance.mjs";
import { comesOffBefore } from "./written_order.mjs";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";

const f = JSON.parse(process.env.ROAM_FIXTURE);
assert.match(process.env.PGDATABASE, /^roam_seats_[0-9a-f]{12}$/);
assert.equal(new URL(f.origin).hostname, "127.0.0.1");
const require = createRequire(path.join(process.cwd(), "package.json"));
const src = (p) => import(pathToFileURL(path.resolve("src", p)).href);
const client = require("@supabase/supabase-js").createClient(
  f.origin,
  f.service,
  {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, opts) =>
        fetch(String(input).replace("/rest/v1/", "/"), opts),
    },
  },
);
// Only identity verification is synthetic. The production account check, feature
// flags, RPC client, database permissions and capacity transactions run unchanged.
client.auth.getUser = async (tok) => {
  const role = Object.keys(f.tokens).find((k) => f.tokens[k] === tok);
  return {
    data: {
      user: role
        ? { id: f.users[role], app_metadata: {}, user_metadata: {} }
        : null,
    },
    error: null,
  };
};
(await src("lib/http.ts"))._setTestClient(client, true);
(await src("lib/supabase.ts"))._setTestServiceClient(client);
const express = require("express");
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.log = { warn(detail, msg) { if (process.env.ROAM_ROLLOUT === "1") console.warn(msg, detail?.err?.message ?? ""); }, error() {}, info() {}, debug() {} };
  next();
});
app.use("/api", (await src("routes/roamOutings.ts")).default);
app.use("/api", (await src("routes/wall.ts")).default);
app.use("/api", (await src("routes/mediaWorld.ts")).default);
app.use("/api", (await src("routes/mediaFeed.ts")).default);
const server = app.listen(0, "127.0.0.1");
// psql runs synchronously in this process. A series of files can take longer than
// the default idle limit, and the next call would then reuse a closing socket.
server.keepAliveTimeout = 0;
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/api";
async function call(role, url, body, status = 200) {
  const res = await fetch(base + url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + (f.tokens[role] || "invalid"),
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  return data;
}
const path1 = "/shared-moments/" + f.moment + "/outings";
const id = randomUUID();
const ahead = (ms) => new Date(Date.now() + ms).toISOString();
const terms = {
  allowLate: true,
  waitlistEnabled: true,
  id,
  capacity: 3,
  holdSeconds: 6,
  reconfirmSeconds: 10,
  meeting: "Museum entrance",
  startsAt: ahead(3600000),
  endsAt: ahead(7200000),
  requestUntil: ahead(4000000),
  decisionUntil: ahead(5000000),
  meetUntil: ahead(6000000),
  cohosts: [f.users.cohost],
};
const action = (role, cmd, code, outing = id) =>
  call(role, "/roam/outings/" + outing + "/actions", cmd, code);
const cmd = (action, more = {}) => ({
  action,
  checkpoint: 1,
  key: randomUUID(),
  ...more,
});
const view = async (role, outing = id) =>
  (await call(role, path1)).outings.find((o) => o.id === outing);
// A move raises it, and from 4434 on so does every change of co-hosts.
const currentCheckpoint = async (outing) =>
  (await call("host", "/roam/outings/" + outing)).checkpoint;
const log = (scenario, data) =>
  console.log(JSON.stringify({ scenario, ...data }));
// Only with verify_seats.py --without-reference: names a comparison that is left out, and runs the harness's own calculation.
const notRun = (comparison) =>
  console.log(JSON.stringify({ notRun: comparison, why: "needs the reserved reference" }));
const ownCalculation = (what, argument, input) =>
  spawnSync("python3", ["-B", f.withoutReference.script, what, argument], { input, encoding: "utf8" });
function sql(s) {
  const r = spawnSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", "-c", s], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
async function exerciseSeats() {
  await call("bad", path1, null, 401);
  await call("outsider", path1, null, 404);
  await call("a", path1, terms, 403);
  assert.deepEqual(
    await call("host", path1, terms),
    await call("host", path1, terms),
  );
  await call("host", path1, { ...terms, capacity: 5 }, 409);
  assert.equal((await view("a")).remaining, 3);
  assert.deepEqual(
    (await view("a")).approvers.map((p) => p.id),
    [f.users.host, f.users.cohost],
  );
  assert.equal((await call("a", path1)).eligibleCohosts.length, 0);
  assert.ok(
    (await call("host", path1)).eligibleCohosts.some(
      (p) => p.id === f.users.cohost,
    ),
  );
  const first = cmd("request", { party: 2 }),
    second = cmd("request", { party: 2 });
  const a = await action("a", first),
    b = await action("b", second);
  assert.equal(a.outcome, "pending");
  assert.equal(b.outcome, "pending");
  assert.deepEqual(await action("a", first), a);
  const review = (role, key) =>
    cmd("approve", { bookerId: f.users[role], requestId: key, party: 2 });
  const approveA = review("a", first.key),
    approveB = review("b", second.key);
  await action("manager", approveA, 403);
  await action("a", { ...approveA, actor: f.users.host }, 400);
  await action("outsider", approveA, 404);
  assert.equal((await view("a")).queue, null);
  assert.equal((await view("host")).queue.length, 2);
  assert.equal((await view("host")).remaining, 3);
  log("read, two pending parties and a wrong host allocate zero seats", {
    free: 3,
  });
  const barrier = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const ready = once(barrier.stdout, "data");
  barrier.stdin.write(
    `begin; select id from roam_occurrences where id='${id}' for update;\n`,
  );
  await ready;
  const approvals = Promise.all([
    action("host", approveA),
    action("cohost", approveB),
  ]);
  let blockedSessions = 0;
  try {
    const limit = Date.now() + 10000;
    do {
      blockedSessions = Number(
        sql(
          "select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and backend_type='client backend'",
        ),
      );
      if (blockedSessions >= 2) break;
      await new Promise((done) => setTimeout(done, 30));
    } while (Date.now() < limit);
  } finally {
    const released = once(barrier, "exit");
    barrier.stdin.end("commit;\n");
    await released;
  }
  const outcomes = await approvals;
  assert.ok(
    blockedSessions >= 2,
    "both approvals must be waiting in separate database sessions",
  );
  log("database contention witnessed before release", {
    blockedApprovalSessions: blockedSessions,
  });
  assert.deepEqual(outcomes.map((x) => x.outcome).sort(), ["approved", "full"]);
  const i = outcomes.findIndex((x) => x.outcome === "approved"),
    winner = ["a", "b"][i],
    loser = ["b", "a"][i];
  const approver = ["host", "cohost"][i],
    approved = [approveA, approveB][i];
  const winningKey = [first, second][i].key;
  assert.equal((await view(winner)).mine.party, 2);
  assert.equal((await view(winner)).remaining, 1);
  assert.deepEqual(await action(approver, approved), outcomes[i]);
  await action(approver, { ...approved, party: 1 }, 409);
  log("competing host and cohost approvals; lost-response replay", {
    outcomes,
    remaining: 1,
  });
  const receiptPath = "/roam/outings/" + id + "/receipts/" + approved.key;
  assert.deepEqual((await call(approver, receiptPath)).receipt, outcomes[i]);
  assert.equal((await call(winner, receiptPath)).receipt, null);
  assert.equal(
    (await call(winner, "/roam/outings/" + id)).mine.state,
    "approved",
  );
  await call("outsider", "/roam/outings/" + id, null, 404);
  const withdraw = cmd("withdraw", { requestId: winningKey });
  assert.equal((await action(winner, withdraw)).outcome, "withdrawn");
  assert.deepEqual(await action(approver, approved), outcomes[i]);
  assert.equal((await view(winner)).mine.state, "withdrawn");
  assert.equal((await view(winner)).remaining, 3);

  assert.deepEqual((await call(approver, receiptPath)).receipt, outcomes[i]);
  assert.equal(
    (await call(winner, "/roam/outings/" + id)).mine.state,
    "withdrawn",
  );
  log("effect-free native reconciliation after withdrawal", {
    historical: "approved",
    current: "withdrawn",
  });
  const again = cmd("request", { party: 2 });
  await action(winner, again);
  assert.equal(
    (await action(approver, { ...approved, key: randomUUID() })).outcome,
    "request_changed",
  );
  const resize = cmd("resize", {
    party: 3,
    expectedParty: 2,
    requestId: again.key,
  });
  assert.equal((await action(winner, resize)).outcome, "pending");
  assert.equal(
    (await action(winner, { ...resize, key: randomUUID() })).outcome,
    "party_mismatch",
  );
  assert.equal(
    (await action(approver, review(winner, again.key))).outcome,
    "party_mismatch",
  );
  const changed = { ...review(winner, again.key), party: 3 };
  assert.equal((await action(approver, changed)).outcome, "approved");
  assert.equal((await view(winner)).remaining, 0);
  log("withdrawal, superseded request and reviewed party size", {
    currentParty: 3,
    remaining: 0,
  });

  const other = randomUUID(),
    otherTerms = { ...terms, id: other, capacity: 1, cohosts: [] };
  await call("manager", path1, otherTerms);
  const single = cmd("request", { party: 1 });
  await action(winner, single, 200, other);
  const singleApproval = cmd("approve", {
    requestId: single.key,
    bookerId: f.users[winner],
    party: 1,
  });
  await action("host", singleApproval, 403, other);
  assert.equal(
    (await action("manager", singleApproval, 200, other)).outcome,
    "approved",
  );
  assert.equal((await view(winner, other)).mine.party, 1);
  assert.equal((await view(winner)).mine.party, 3);
  log("two stops, distinct parties and distinct real hosts", {
    parties: [3, 1],
  });

  // Use a distinct occurrence for the waitlist. A held party occupies all
  // places exactly once when the guest accepts the host's time-limited offer.
  const standby = randomUUID();
  await call("host", path1, { ...terms, id: standby, capacity: 2 });
  const a1 = cmd("request", { party: 2 });
  await action("a", a1, 200, standby);
  const aReview = review("a", a1.key);
  await action("host", aReview, 200, standby);
  const b1 = cmd("waitlist", { party: 2 });
  assert.equal((await action("b", b1, 200, standby)).outcome, "waitlisted");
  const offer = cmd("offer", {
    bookerId: f.users.b,
    requestId: b1.key,
    party: 2,
  });
  assert.equal((await action("cohost", offer, 200, standby)).outcome, "full");
  await action("a", cmd("withdraw", { requestId: a1.key }), 200, standby);
  const liveOffer = { ...offer, key: randomUUID() };
  assert.equal(
    (await action("cohost", liveOffer, 200, standby)).outcome,
    "held",
  );
  assert.equal((await view("b", standby)).remaining, 0);
  const take = cmd("take_offer", { requestId: b1.key, party: 2 });
  const pair = await Promise.all([
    action("b", take, 200, standby),
    action("b", take, 200, standby),
  ]);
  assert.deepEqual(pair[0], pair[1]);
  assert.equal(pair[0].outcome, "approved");
  assert.equal((await view("b", standby)).remaining, 0);
  await action(
    "host",
    cmd("revoke_cohost", { cohostId: f.users.cohost }),
    200,
    standby,
  );
  await action("cohost", liveOffer, 403, standby);
  await call(
    "cohost",
    "/roam/outings/" + standby + "/receipts/" + liveOffer.key,
    null,
    403,
  );
  assert.equal((await view("cohost", standby)).queue, null);
  assert.equal((await view("cohost", standby)).myRole, "guest");
  assert.equal((await view("cohost", id)).myRole, "cohost");
  log(
    "waitlist, single offer under concurrent acceptance, and outing-scoped host revocation",
    { remaining: 0 },
  );

  // From 4434 on an admitted party keeps its places and confirms the changed hosts. Before it there is nothing to confirm.
  const withoutCohost = await currentCheckpoint(standby);
  if (withoutCohost > 1) {
    assert.equal((await view("b", standby)).mine.state, "reconfirm");
    assert.equal((await view("b", standby)).remaining, 0);
    const confirmed = cmd("accept_move", {
      requestId: b1.key,
      checkpoint: withoutCohost,
    });
    assert.equal(
      (await action("b", confirmed, 200, standby)).outcome,
      "approved",
    );
  }
  const shortHold = cmd("move", {
    meeting: "New meeting",
    meetUntil: ahead(6000000),
    checkpoint: withoutCohost,
  });
  assert.equal(
    (await action("host", shortHold, 200, standby)).outcome,
    "moved",
  );
  const checkpoint = await currentCheckpoint(standby);
  assert.equal(checkpoint, withoutCohost + 1);
  // Advance only the disposable fixture's stored deadline; the owner still reads real database time.
  sql(
    `update roam_parties set deadline=clock_timestamp() where outing_id='${standby}' and booker_id='${f.users.b}'`,
  );
  const late = cmd("accept_move", { requestId: b1.key, checkpoint });
  assert.equal(
    (await action("b", late, 200, standby)).outcome,
    "no_active_change",
  );
  assert.equal((await view("b", standby)).remaining, 2);
  assert.equal((await view("b", standby)).mine.state, "expired");
  const afterExpiry = cmd("request", { party: 2, checkpoint });
  await action("a", afterExpiry, 200, standby);
  await action(
    "host",
    { ...review("a", afterExpiry.key), checkpoint },
    200,
    standby,
  );
  assert.equal((await view("a", standby)).remaining, 0);
  assert.equal(
    (await action("host", cmd("end", { checkpoint }), 200, standby)).outcome,
    "ended",
  );
  assert.equal(
    sql(`select roam_seats_used('${standby}',clock_timestamp())`),
    "0",
  );
  log(
    "expired reconfirmation releases the whole party and ending closes its replacement",
    {},
  );

  // Replay the actual server decision time and submitted input through the native
  // owner's ordinary occurrence implementation. Keep the corresponding app result.
  const tid = randomUUID();
  const tterms = {
    ...terms,
    id: tid,
    capacity: 3,
    startsAt: ahead(-3600000),
    allowLate: false,
  };
  await call("host", path1, tterms);
  const trace = { terms: tterms, host: f.users.host, steps: [] };
  async function traceStep(role, c) {
    const receipt = await action(role, c, 200, tid);
    const detail = await call(role, "/roam/outings/" + tid);
    const recordedAt = sql(
      `select recorded_at from roam_admission_receipts where outing_id='${tid}' and actor_id='${f.users[role]}' and action_key='${c.key}'`,
    );
    trace.steps.push({
      actor: f.users[role],
      command: c,
      recordedAt,
      app: {
        outcome: receipt.outcome,
        remaining: detail.remaining,
        checkpoint: detail.checkpoint,
      },
    });
  }
  const trA = cmd("request", { party: 2 }),
    trB = cmd("request", { party: 2 });
  await traceStep("a", trA);
  await traceStep("b", trB);
  await traceStep("host", review("a", trA.key));
  await traceStep("cohost", review("b", trB.key));
  await traceStep(
    "b",
    cmd("resize", { requestId: trB.key, party: 3, expectedParty: 2 }),
  );
  await traceStep("a", cmd("withdraw", { requestId: trA.key }));
  await traceStep(
    "b",
    cmd("resize", { requestId: trB.key, party: 3, expectedParty: 2 }),
  );
  await traceStep("host", cmd("pause"));
  await traceStep("host", { ...review("b", trB.key), party: 3 });
  await traceStep("host", cmd("open"));
  await traceStep("cohost", { ...review("b", trB.key), party: 3 });
  await traceStep("host", cmd("disable_waitlist"));
  await traceStep("a", cmd("request", { party: 2 }));
  await traceStep("a", cmd("waitlist", { party: 2 }));
  await traceStep("cohost", cmd("enable_waitlist"));
  await traceStep("a", cmd("request", { party: 2 }));
  const waiting = cmd("waitlist", { party: 2 });
  await traceStep("a", waiting);
  await traceStep("b", cmd("withdraw", { requestId: trB.key }));
  await traceStep(
    "host",
    cmd("offer", { party: 2, bookerId: f.users.a, requestId: waiting.key }),
  );
  await traceStep("a", cmd("take_offer", { party: 2, requestId: waiting.key }));
  await traceStep(
    "host",
    cmd("move", { meeting: "Museum side entrance", meetUntil: ahead(5900000) }),
  );
  await traceStep(
    "a",
    cmd("accept_move", { requestId: waiting.key, checkpoint: 2 }),
  );
  const preStart = cmd("checkin", { requestId: waiting.key, checkpoint: 2 });
  await traceStep("a", preStart);
  await traceStep("host", cmd("start", { checkpoint: 2 }));
  await traceStep("b", cmd("request", { party: 1, checkpoint: 2 }));
  await traceStep(
    "a",
    cmd("checkin", { requestId: waiting.key, checkpoint: 2 }),
  );
  await traceStep(
    "host",
    cmd("move", {
      checkpoint: 2,
      meeting: "Checked-in stop",
      meetUntil: ahead(5800000),
    }),
  );
  assert.equal((await view("a", tid)).mine.state, "checked_in");
  assert.equal((await view("a", tid)).remaining, 1);
  await traceStep("host", cmd("end", { checkpoint: 3 }));
  writeFileSync(process.env.ROAM_TRACE, JSON.stringify(trace, null, 2));
  const move = cmd("move", {
    meeting: "West entrance",
    meetUntil: ahead(6000000),
  });
  assert.equal((await action("host", move)).outcome, "moved");
  const notices=async role=>(await call(role,"/roam/activity")).items.filter(item=>item.object===id);
  const liveNotices=await notices(winner);
  assert.ok(liveNotices.some(n=>n.topic==="meeting_point" && n.revision===2));
  assert.equal(liveNotices.filter(n=>n.topic==="join_decision").length,1);
  assert.ok(!(await notices("outsider")).length);
  assert.equal((await view(winner)).mine.state, "reconfirm");
  assert.equal((await view(winner)).remaining, 0);
  assert.equal(
    (await action(loser, cmd("request", { party: 2 }))).outcome,
    "refresh_checkpoint",
  );
  assert.equal(
    (
      await action(
        winner,
        cmd("accept_move", { requestId: again.key, checkpoint: 2 }),
      )
    ).outcome,
    "approved",
  );
  assert.equal(
    (
      await action(
        winner,
        cmd("withdraw", { requestId: again.key, checkpoint: 2 }),
      )
    ).outcome,
    "withdrawn",
  );
  assert.deepEqual(await notices(winner),[]);
  log('Activity rechecked current party and meeting revision after withdrawal',{prior:liveNotices.length,after:0});
  const current = await view(loser);
  assert.equal(
    (
      await action(
        loser,
        cmd("accept_move", {
          requestId: current.mine.requestId,
          checkpoint: 2,
        }),
      )
    ).outcome,
    "pending",
  );
  const hostReview = cmd("approve", {
    bookerId: f.users[loser],
    requestId: current.mine.requestId,
    party: 2,
    checkpoint: 2,
  });
  await action("host", cmd("pause", { checkpoint: 2 }));
  assert.equal((await action("host", hostReview)).outcome, "approval_closed");
  await action("host", cmd("open", { checkpoint: 2 }));
  log("changed checkpoint, protected seats and paused approval", {
    remaining: (await view(loser)).remaining,
  });

  sql(
    `insert into blocks(blocker_id,blocked_id) values ('${f.users.host}','${f.users[loser]}')`,
  );
  await action("host", hostReview, 404);
  await action(loser, [second, first][i], 404);
  sql(
    `delete from blocks where blocker_id='${f.users.host}' and blocked_id='${f.users[loser]}'`,
  );
  sql(
    `update shared_moment_memberships set status='removed' where moment_id='${f.moment}' and user_id='${f.users.cohost}'`,
  );
  await action("cohost", approveB, 404);
  log(
    "current block and revoked cohost membership enforced before receipt replay",
    {},
  );

  const post = randomUUID(),
    live = randomUUID(),
    city = "Fixture City";
  sql(
    `update places set city='Fixture City' where id='${f.place}';insert into posts(id,author_id,canonical_place_id) values ('${post}','${f.users.host}','${f.place}')`,
  );
  const publication = {
    ...terms,
    id: live,
    publicMedia: true,
    startsAt: ahead(-10000),
    postId: post,
    placeId: f.place,
    activity: "walk",
    zone: "UTC",
    cohosts: [],
  };
  await call("outsider", "/roam/publications", publication, 404);
  assert.equal(
    (await call("host", "/roam/publications", publication)).outcome,
    "published",
  );
  const picker = (role, overrides = {}) =>
    call(role, "/roam/live-plans", {
      opened: true,
      city,
      party: 2,
      ...overrides,
    });
  assert.deepEqual((await picker("a")).cards, []);
  assert.equal(
    (await action("host", cmd("start"), 200, live)).outcome,
    "started",
  );
  assert.deepEqual((await picker("a", { placeId: randomUUID() })).cards, []);
  await exerciseExtensions({
    base,
    sql,
    f,
    call,
    picker,
    publication,
    live,
    city,
    post,
    cmd,
    action,
    src,
    client,
    log,
    notRun,
    ownCalculation,
  });
  // The co-host that came and went there may have raised it.
  const liveCheckpoint = await currentCheckpoint(live);
  const earlierCard = (await picker("b")).cards.find(card => card.id === live);
  assert.ok(earlierCard);
  const delayed = cmd("request", { card: earlierCard.card, party: 2, checkpoint: liveCheckpoint });
  sql(`insert into blocks(blocker_id,blocked_id) values ('${f.users.host}','${f.users.b}')`);
  try {
    await action("b", delayed, 404, live);
    assert.deepEqual((await picker("b")).cards, []);
    await call("b", "/roam/outings/" + live, null, 404);
    assert.equal(sql(`select count(*) from roam_admission_receipts where action_key='${delayed.key}'`), "0");
  } finally {
    sql(`delete from blocks where blocker_id='${f.users.host}' and blocked_id='${f.users.b}'`);
  }
  const reopened = (await picker("b")).cards.find(card => card.id === live);
  assert.ok(reopened);
  assert.equal(reopened.remaining, 3);
  log("Blocked Live Plan refused an issued card and hid the outing until access returned",
    { newReceipts: 0, availableSeats: reopened.remaining });
  const picked = (await picker("a")).cards;
  assert.equal(picked.length, 1);
  assert.equal(picked[0].remaining, 3);
  const apply = cmd("request", { card: picked[0].card, party: 2, checkpoint: liveCheckpoint });
  await action("b", apply, 409, live);
  await action("a", { ...apply, party: 1 }, 409, live);
  const received = await action("a", apply, 200, live);
  assert.equal(received.outcome, "pending");
  assert.deepEqual(await action("a", apply, 200, live), received);
  assert.equal(
    (await call("a", "/roam/my-live-plans")).outings[0].mine.requestId,
    received.requestId,
  );
  assert.equal(
    (
      await action(
        "host",
        cmd("approve", {
          requestId: received.requestId,
          bookerId: f.users.a,
          party: 2,
          checkpoint: liveCheckpoint,
        }),
        200,
        live,
      )
    ).outcome,
    "approved",
  );
  assert.equal((await call("a", "/roam/outings/" + live)).remaining, 1);
  assert.equal(
    (await action("host", cmd("unpublish", { checkpoint: liveCheckpoint }), 200, live)).outcome,
    "active_parties",
  );
  const orphan = randomUUID();
  await call("host", "/roam/publications", { ...publication, id: orphan });
  assert.equal(
    (await action("host", cmd("unpublish"), 200, orphan)).outcome,
    "unpublished",
  );
  await call("a", "/roam/outings/" + orphan, null, 404);
  const trip = randomUUID(),
    stop = randomUUID(),
    link = randomUUID(),
    future = randomUUID();
  await call("host", "/roam/publications", {
    ...publication,
    id: future,
    startsAt: ahead(600000),
  });
  sql(`insert into trips(id,owner_id,title,destination_city) values ('${trip}','${f.users.booker}','Fixture','Fixture City');
   insert into trip_members(trip_id,user_id,status) values ('${trip}','${f.users.attendee}','accepted');
   insert into trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at) values ('${stop}','${trip}','${f.users.booker}','Shared stop','${f.place}',now(),now()+interval '4 hours')`);
  const linkPath = "/roam/trip-links/" + link,
    linkAct = (role, action, status) =>
      call(
        role,
        linkPath,
        action === "consent" ? { action, checkpoint: 1 } : { action },
        status,
      );
  log("bound Trips fixture", {
    stopFields: sql(
      `select version,privacy_scope,plan_scope,visibility,location_is_private,place_id,starts_at,ends_at from trip_plan_items where id='${stop}'`,
    ),
    owner: sql(`select owner_id from trips where id='${trip}'`),
    source: sql(
      `select public.roam_can_view(o,'${f.users.booker}'),public.roam_can_view(o,'${f.users.attendee}'),starts_at,ends_at from roam_occurrences o where o.id='${future}'`,
    ),
  });
  const proposal = {
    action: "propose",
    stop,
    version: 0,
    outing: future,
    checkpoint: 1,
    people: [f.users.booker, f.users.attendee],
  };
  await call("booker", linkPath, proposal, 404); // existing stop initially has a private location
  sql(
    `update trip_plan_items set location_is_private=false where id='${stop}'`,
  );
  assert.equal((await call("booker", linkPath, proposal)).consentCount, 0);
  await linkAct("outsider", "read", 404);
  await linkAct("booker", "submit", 409);
  await linkAct("booker", "consent");
  await linkAct("attendee", "consent");
  await linkAct("attendee", "submit", 403);
  const coordinate = (role, body, status) =>
    call(role, "/roam/coordination/" + link, body, status);
  await coordinate("booker", { action: "proposal" }, 403);
  sql(
    `insert into roam_trip_coordinators values ('${trip}','${f.users.manager}',now()+interval '1 hour')`,
  );
  // From 4434 on a shortened permission ends every member's approval. Then the first handover is refused, and they
  // approve again. A renewed one ends nothing.
  const permissionEnds = sql("select to_regprocedure('public.roam_end_removed_permission()') is not null") === "t";
  const shortenPermission = async (left) => {
    const shorter = sql(`select expires_at>clock_timestamp()+interval '${left}' from roam_trip_coordinators where trip='${trip}'`) === "t";
    sql(`update roam_trip_coordinators set expires_at=clock_timestamp()+interval '${left}' where trip='${trip}'`);
    if (!permissionEnds || !shorter) return;
    const { scope } = await coordinate("booker", { action: "proposal" });
    assert.equal((await coordinate("booker", { action: "delegate", checkpoint: 1, scope }, 409)).error, "party_review_required");
    await linkAct("booker", "consent");
    await linkAct("attendee", "consent");
  };
  // Wait inside the real owner, after the grant was read. For execute, block
  // the inner admission on a traveler's calendar lock, beyond the operation lock.
  const originalExpiry = sql(`select expires_at from roam_trip_coordinators where trip='${trip}'`);
  for (const phase of ["execute", "reserve"]) {
    const key = randomUUID();
    const lockKey = phase === "reserve"
      ? `hashtextextended('${f.users.manager}${key}',4063)`
      : `hashtextextended('${f.users.attendee}',4059)`;
    const blocker = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const locked = once(blocker.stdout, "data"), done = once(blocker, "exit");
    blocker.stdin.write(`begin; select pg_backend_pid(),pg_advisory_xact_lock(${lockKey});\n`);
    try {
      const pid = Number((await locked)[0].toString().split("|")[0]);
      assert.ok(Number.isInteger(pid) && pid > 0);
      await shortenPermission("3 seconds");
      const proposal = await coordinate("booker", { action: "proposal" });
      const { review } = await coordinate("booker", { action: "delegate", checkpoint: 1, scope: proposal.scope });
      const terms = { operation: key, review };
      if (phase === "execute") {
        assert.equal((await coordinate("manager", { action: "reserve", ...terms })).state, "reserved");
      }
      const pending = coordinate("manager", { action: phase, ...terms }, 403).catch(err => err);
      const deadline = Date.now() + 4000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        waiting = sql(`select exists(select from pg_stat_activity a, roam_trip_coordinators c
          where a.datname=current_database() and ${pid}=any(pg_blocking_pids(a.pid))
          and c.trip='${trip}' and clock_timestamp()<c.expires_at)`) === "t";
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.ok(waiting, "The tested worker must be blocked before grant expiry");
      blocker.stdin.end(`select pg_sleep(greatest(0,extract(epoch from expires_at-clock_timestamp()))+0.05)
        from roam_trip_coordinators where trip='${trip}'; commit;\n`);
      assert.equal((await done)[0], 0);
      const reply = await pending;
      const receipts = Number(sql(`select count(*) from roam_admission_receipts where outing_id='${future}' and action_key='${link}'`));
      const native = sql(`select state from roam_coord_operations where operation='${key}'`);
      log("Coordinator grant expired while waiting for a lock", {phase, receipts, native: native || "absent"});
      if (reply instanceof Error) throw reply;
      assert.equal(reply.error, "forbidden");
      assert.equal(receipts, 0);
      assert.equal(native, phase === "execute" ? "reserved" : "");
      assert.equal(sql(`select count(*) from roam_parties where outing_id='${future}' and request_id='${link}'`), "0");
      await coordinate("booker", { action: "undelegate" });
    } finally {
      if (!blocker.stdin.writableEnded) blocker.stdin.end("rollback;\n");
      await done;
    }
  }
  sql(`update roam_trip_coordinators set expires_at='${originalExpiry}' where trip='${trip}'`);
  let grantScope = await coordinate("booker", { action: "proposal" });
  const renew = async () => {
    const previous = grantScope.scope;
    await coordinate("booker", {action:"delegate",checkpoint:1,scope:previous},409);
    await call("booker","/trips/roam/"+link+"/dispatch",{checkpoint:1,scope:previous},409);
    grantScope = await coordinate("booker", {action:"proposal"});
    assert.notEqual(grantScope.scope,previous);
    assert.equal(grantScope.principal,f.users.manager);
  };
  // Even the first dispatch may still be in transit when the booker withdraws.
  await coordinate("booker",{action:"undelegate"});
  await renew();
  assert.equal(grantScope.principal, f.users.manager);
  await coordinate(
    "booker",
    { action: "delegate", checkpoint: 1, scope: "0".repeat(64) },
    409,
  );
  await coordinate("booker", {
    action: "delegate",
    checkpoint: 1,
    scope: grantScope.scope,
  });
  const { review: reviewDigest } = await coordinate("manager", {
    action: "review",
  });
  const canceled = { operation: randomUUID(), review: reviewDigest };
  await coordinate("outsider", { action: "reserve", ...canceled }, 403);
  await coordinate("manager", { action: "reserve", ...canceled });
  await coordinate("booker", { action: "undelegate" });
  await renew();
  await coordinate("booker", {
    action: "delegate",
    checkpoint: 1,
    scope: grantScope.scope,
  });
  await coordinate("manager", { action: "execute", ...canceled }, 409);
  const owner = (
    await src("services/roam/TripsCoordination.ts")
  ).roamTripsOwner(base, async () => f.tokens.manager);
  const enqueue = () =>
    call("booker", "/trips/roam/" + link + "/dispatch", {
      checkpoint: 1,
      scope: grantScope.scope,
    });
  for (const reserveFirst of [false, true]) {
    const abandoned = await enqueue();
    const terms = {operation:abandoned.operation, review:(await owner.review(link)).review};
    const lease = randomUUID();
    const claimed = JSON.parse(sql(`select roam_core_claim('${f.users.manager}','${lease}')`));
    assert.equal(claimed.operation, terms.operation);
    if (reserveFirst) assert.equal((await owner.command(link,"reserve",terms)).state,"reserved");
    assert.equal(sql(`select roam_core_finish_outcome('${terms.operation}','${lease}','needs_review',null)`),
      reserveFirst ? "fenced" : "needs_review");
    assert.equal((await owner.command(link,"reserve",terms)).state,"fenced");
    await coordinate("manager",{action:"execute",...terms},409);
    assert.equal((await owner.command(link,"fence",terms)).state,"fenced");
    assert.equal(sql(`select count(*) from roam_admission_receipts where outing_id='${future}' and action_key='${link}'`),"0");
    await coordinate("booker",{action:"undelegate"});
    await renew();
    await coordinate("booker",{action:"delegate",checkpoint:1,scope:grantScope.scope});
  }
  log("Late grants and duplicate cancellation after Core closure issue zero admission receipts", {cases:2});
  const receive = child=>Promise.race([
    once(child,"message").then(([message])=>message),
    once(child,"exit").then(()=>{throw Error("Worker exited before reporting its outcome");}),
  ]);
  // No successor takes over. The same worker resumes after the attendee
  // has already reapproved. It must not infer a new dispatch from that.
  for (const action of ["reserve", "execute"]) {
    const attempt = await enqueue();
    const suspended = startCoordinator("pause_before_" + action);
    const stopped = once(suspended,"exit");
    try {
      assert.equal((await receive(suspended)).ready,true);
      await linkAct("attendee","revoke");
      const withdrawn = await coordinate("booker",{action:"proposal"});
      await linkAct("attendee","revoke");
      await linkAct("attendee","consent");
      assert.equal((await coordinate("booker",{action:"proposal"})).scope,withdrawn.scope);
      const resumed = receive(suspended);
      suspended.send({continue:true});
      const outcome = action === "reserve" ? "needs_review" : "fenced";
      assert.equal((await resumed).state,outcome);
      assert.equal((await stopped)[0],0);
      assert.equal(sql(`select state from roam_core_jobs where operation='${attempt.operation}'`),outcome);
      assert.equal(sql(`select state from roam_coord_operations where operation='${attempt.operation}'`),"fenced");
      assert.equal(sql(`select count(*) from roam_admission_receipts where action_key='${link}'`),"0");
      assert.equal(sql(`select count(*) from roam_parties where request_id='${link}'`),"0");
      await renew();
      log("Consent restored before the original worker resumed", {action,outcome,receipts:0});
    } finally {
      if (suspended.exitCode === null && !suspended.signalCode) suspended.kill();
      await stopped;
    }
  }
  // A late process may still have a live connection when its lease is reassigned.
  // Restore consent only after the successor has closed the original operation.
  for (const action of ["reserve", "execute"]) {
    const attempt = await enqueue();
    const suspended = startCoordinator("pause_before_" + action);
    const stopped = once(suspended, "exit");
    try {
      assert.equal((await receive(suspended)).ready, true);
      const job = `from roam_core_jobs where operation='${attempt.operation}'`;
      const native = `from roam_coord_operations where operation='${attempt.operation}'`;
      const priorLease = sql("select lease " + job);
      assert.equal(sql("select state " + native), action === "reserve" ? "" : "reserved");
      assert.equal((await receive(startCoordinator("recover"))).state, "idle");
      await linkAct("attendee", "revoke");
      sql(`update roam_core_jobs set due=clock_timestamp() where operation='${attempt.operation}'`);
      const recovery = await receive(startCoordinator("recover"));
      assert.notEqual(recovery.pid, suspended.pid);
      const outcome = action === "reserve" ? "needs_review" : "fenced";
      assert.equal(recovery.state, outcome);
      assert.equal(sql("select state " + native), "fenced");
      await linkAct("attendee", "consent");
      const resumed = receive(suspended);
      suspended.send({ continue:true });
      assert.equal((await resumed).stale, true);
      assert.equal((await stopped)[0], 0);
      assert.equal(sql(`select roam_core_finish('${attempt.operation}','${priorLease}','fenced',null)`), "f");
      assert.equal(sql("select state " + job), outcome);
      assert.equal(sql("select state " + native), "fenced");
      assert.equal(sql(`select count(*) from roam_admission_receipts where outing_id='${future}' and action_key='${link}'`), "0");
      assert.equal(sql(`select count(*) from roam_parties where outing_id='${future}' and request_id='${link}'`), "0");
      assert.equal((await receive(startCoordinator("recover"))).state, "idle");
      log("Expired worker resumed after consent returned", {action, outcome, native:"fenced", receipts:0});
    } finally {
      if (suspended.exitCode === null && !suspended.signalCode) suspended.kill();
      await stopped;
    }
    await coordinate("booker", { action: "undelegate" });
    await renew();
  }
  const queued = await enqueue();
  assert.deepEqual(await enqueue(), queued);
  const revoked = {
    operation: queued.operation,
    review: (await owner.review(link)).review,
  };
  assert.notEqual(revoked.review, reviewDigest);
  assert.equal((await owner.command(link,"reserve",revoked)).state,"reserved");
  await linkAct("attendee","revoke");
  await coordinate("manager",{action:"execute",...revoked},403);
  await linkAct("attendee","consent");
  await renew();
  const renewed = await enqueue();
  assert.notEqual(renewed.operation,queued.operation);
  let op = { operation:renewed.operation,review:(await owner.review(link)).review };
  await coordinate("manager",{action:"execute",...revoked},409);
  assert.equal((await receive(startCoordinator("recover"))).state,"fenced");
  const fenced = { operation: randomUUID(), review: op.review };
  assert.equal((await owner.command(link, "fence", fenced)).state, "fenced");
  assert.equal((await owner.command(link, "reserve", fenced)).state, "fenced");
  await coordinate("manager", { action: "execute", ...fenced }, 409);
  assert.equal((await owner.command(link, "reserve", op)).state, "reserved");
  assert.equal((await owner.command(link, "reconcile", op)).active, false);
  function startCoordinator(mode) {
    return spawn(
      process.execPath,
      [
        "--import",
        "tsx/esm",
        new URL("./coordinator_process.mjs", import.meta.url).pathname,
        mode,
      ],
      {
        env: { ...process.env, ROAM_TEST_BASE: base },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      },
    );
  }
  const sharedFlag="update feature_flags set enabled=";
  const migrate = file => spawnSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", "-f", file],
    { encoding: "utf8" });
  const setOwner = enabled => sql(sharedFlag+enabled+" where flag='shared_moments_enabled'");
  const install = file => {
    const result=migrate(file);
    assert.equal(result.status,0,result.stderr);
  };
  const expiryInstalled = () => sql("select to_regprocedure('public.roam_end_unsubmitted(uuid,text)') is not null")==="t";
  const withPendingReservation = async expiryInstalled => {
    // Roll the owner flag back while the first worker holds a native reservation.
    // A second process takes the expired lease while rollout is still paused.
    const paused = startCoordinator("pause_before_execute");
    const pausedAt = await receive(paused);
    assert.equal(pausedAt.ready,true);
    // A live worker cannot be sent back to the original deadline behavior.
    // Inspect metadata and job state around a real down/up migration on this clone.
    const down = "../../db/rollback/2026-12-15-4323-roam-coordinator-expiry-rollback.sql";
    const up = "src/migrations/4323_roam_coordinator_expiry.sql";
    const pendingState = () => sql(`select jsonb_build_array(to_jsonb(j),to_jsonb(n),to_jsonb(l),
      p.oid,p.proowner,p.proacl,p.prosecdef,p.proconfig)
      from roam_core_jobs j join roam_coord_operations n using (principal,operation,link,review)
      join roam_trip_links l on l.id=j.link
      join pg_proc p on p.oid='roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure
      where j.operation='${op.operation}' and j.state='queued' and n.state='reserved'`);
    const original = pendingState();
    assert.ok(original);
    const withdrawalDown = "../../db/rollback/2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql";
    // 4391 patches owners that 4363 and earlier restore. Take it off first and put it back last.
    const holdDown = "../../db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql";
    const holdUp = "src/migrations/4391_roam_withdrawal_hold.sql";
    const holdInstalled = sql("select to_regprocedure('public.roam_my_withdrawals(uuid)') is not null")==="t";
    const integrated=sql("select to_regclass('public.trail_mixed_recoveries') is not null")==="t";
    const retirementDown = "../../db/rollback/2026-12-17-4369-trail-retired-replacement-rollback.sql";
    const retirementUp = "src/migrations/4369_trail_retired_replacement.sql";
    const retirementInstalled = sql("select to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)') is not null")==="t";
    const refuse = (file,reason) => {
      const rejected=migrate(file);
      assert.notEqual(rejected.status,0,file);
      assert.match(rejected.stderr,reason);
      assert.equal(pendingState(),original);
    };
    const ownerOn=/Pause the Roam owner before rollback/;
    // With every later file gone, each script still refuses while the owner is on.
    const undo = file => {
      setOwner(true);
      refuse(file,ownerOn);
      setOwner(false);
      install(file);
      assert.equal(pendingState(),original);
    };
    // 4434 has to go before 4391, and it does not go while a worker holds a request that was not sent. Then nothing below
    // it goes either, and the second worker takes the lease over on the schema as it is.
    const expiryDown = "../../db/rollback/2026-12-27-4434-roam-unsent-expiry-rollback.sql";
    if (expiryInstalled) {
      refuse(expiryDown,ownerOn);
      refuse(holdDown,/Roll back 4434 before 4391/);
    }
    // The check of the order comes before the check of the pause.
    refuse(withdrawalDown,expiryInstalled ? /Roll back 4434 before 4363/ : holdInstalled ? /Roll back 4391 before 4363/ : retirementInstalled ? /Roll back 4369 before 4363/ : ownerOn);
    refuse(down,ownerOn);
    try {
      if (expiryInstalled) {
        setOwner(false);
        refuse(expiryDown,/A worker still holds an unsent request/);
        refuse(holdDown,/Roll back 4434 before 4391/);
      } else {
        if (holdInstalled) undo(holdDown);
        if (retirementInstalled) {
          setOwner(false);
          refuse(withdrawalDown,/Roll back 4369 before 4363/);
          install(retirementDown);
          assert.equal(pendingState(),original);
        }
        undo(withdrawalDown);
        undo("../../db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql");
        if (integrated) undo("../../db/rollback/2026-12-16-4334-trail-dispatch-owner-rollback.sql");
        undo("../../db/rollback/2026-12-16-4330-roam-trip-replacement-consent-rollback.sql");
        undo(down);
      }
      const waiting=receive(paused);
      paused.send({continue:true});
      assert.equal((await waiting).state,"waiting");
      sql(`update roam_core_jobs set due=now() where operation='${op.operation}'`);
      const second=await receive(startCoordinator("recover"));
      assert.notEqual(second.pid,pausedAt.pid);
      assert.equal(second.state,"waiting");
      assert.equal(sql(`select state from roam_core_jobs where operation='${op.operation}'`),"queued");
      assert.equal(sql(`select state from roam_coord_operations where operation='${op.operation}'`),"reserved");
      assert.equal(sql(`select count(*) from roam_admission_receipts where outing_id='${future}' and action_key='${link}'`),"0");
      const reclaimed = pendingState();
      assert.ok(reclaimed);
      assert.notEqual(JSON.parse(reclaimed)[0].lease, JSON.parse(original)[0].lease);
      if (!expiryInstalled) {
        install(up);
        install("src/migrations/4330_roam_trip_replacement_consent.sql");
        if (integrated) install("src/migrations/4334_trail_dispatch_owner.sql");
        install("src/migrations/4343_roam_trip_access.sql");
        install("src/migrations/4363_roam_dispatch_withdrawal.sql");
        if (retirementInstalled) install(retirementUp);
        if (holdInstalled) install(holdUp);
        assert.equal(pendingState(), reclaimed);
      }
      log(expiryInstalled ? "Two workers kept the pending reservation while Roam was paused, and no rollback went past it"
        : "Two workers preserved the pending reservation during flag and schema rollback", {
        workers:2, newReceipts:0, refusedWhileEnabled:true, migration:expiryInstalled ? 4434 : 4323, ownershipAndGrantsPreserved:true,
      });
    } finally {
      setOwner(true);
    }
  };
  await withPendingReservation(expiryInstalled());
  if (expiryInstalled()) {
    // The way to 4323 with 4434 on it: the files that the page names before 4391 come off first. 4434 closes the pending
    // reservation when it goes, so the booker hands over again and that one is taken through 4323 and back.
    const state = () => sql(`select j.state||' '||n.state||' '||coalesce(j.lease::text,'free')||' '||(select count(*) from roam_admission_receipts where action_key='${link}')
      from roam_core_jobs j join roam_coord_operations n using (principal,operation) where j.operation='${op.operation}'`);
    const waited = () => sql(`update roam_core_jobs set due=now() where operation='${op.operation}'`); // the 30 seconds of the last lease
    const handOverAgain = async () => {
      const closed = op.operation;
      await coordinate("booker",{action:"undelegate"});
      await renew();
      const { operation } = await enqueue();
      assert.notEqual(operation,closed);
      op = { operation, review:(await owner.review(link)).review };
      assert.equal((await owner.command(link,"reserve",op)).state,"reserved");
    };
    const later = comesOffBefore("4391",sql);
    setOwner(false);
    try {
      waited();
      for (const { down } of later) install(down);
      assert.equal(expiryInstalled(),false);
      assert.equal(state(),"needs_review fenced free 0");
    } finally {
      setOwner(true);
    }
    await handOverAgain();
    await withPendingReservation(false);
    setOwner(false);
    try {
      waited();
      for (const { up } of [...later].reverse()) install(up);
      assert.equal(expiryInstalled(),true);
      assert.equal(state(),"needs_review fenced free 0");
    } finally {
      setOwner(true);
    }
    await handOverAgain();
    log("4434 and the files on it came off in the written order, a pending reservation went through 4323 and back, and they returned",
      { files:later.map(file=>file.n), handedOverAgain:2, newReceipts:0 });
  }
  sql(`update roam_core_jobs set due=now() where operation='${op.operation}'`);
  const firstProcess = startCoordinator("interrupt");
  const [firstReply] = await Promise.race([
    once(firstProcess, "message"),
    once(firstProcess, "exit").then(() => {
      throw Error("coordinator exited before commit");
    }),
  ]);
  const stopped = once(firstProcess, "exit");
  firstProcess.kill("SIGKILL");
  await stopped;
  assert.equal(
    sql(`select state from roam_core_jobs where operation='${op.operation}'`),
    "queued",
  );
  // Check alternative recovery decisions against this actual committed receipt.
  // Each check rolls back, leaving the interrupted operation for the fresh worker.
  const probe = (changes, result, proof, lease = "lease") => sql(`begin;
    ${changes};
    select coalesce(roam_core_finish_outcome(operation,${lease},'${result}',${proof}),'refused')
    from roam_core_jobs where operation='${op.operation}'; rollback;`);
  const native = `(select receipt from roam_coord_operations where operation='${op.operation}')`;
  assert.equal(probe("select null", "submitted", "null"), "refused");
  assert.equal(probe("select null", "submitted", native+` || '{"unrelated":true}'::jsonb`), "refused");
  assert.equal(probe("select null", "submitted", native, "gen_random_uuid()"), "refused");
  assert.equal(probe("select null", "fenced", "null"), "refused");
  assert.equal(probe(`update roam_coord_operations set review='different' where operation='${op.operation}'`, "submitted", native), "refused");
  assert.equal(probe(`delete from roam_coord_operations where operation='${op.operation}'`, "needs_review", "null"), "needs_review");
  assert.equal(probe("select null", "needs_review", "null"), "submitted");
  assert.equal(probe(`update roam_coord_operations set state='fenced',receipt=null where operation='${op.operation}'`, "needs_review", "null"), "fenced");
  // A coordinator projection can agree with its own reply yet be missing
  // the actual request, or contain another operation's receipt.
  const changedProof = [
    `update roam_coord_operations set receipt=receipt || jsonb_build_object('actionKey',gen_random_uuid()) where operation='${op.operation}'`,
    `update roam_trip_links set receipt=null where id='${link}'`,
    `delete from roam_admission_receipts where action_key='${link}' and actor_id='${f.users.booker}'`,
    `update roam_admission_receipts set command=command||'{"party":99}' where action_key='${link}'`,
    `update roam_admission_receipts set outcome=outcome||'{"checkpoint":99}' where action_key='${link}'`,
  ];
  for (const change of changedProof) {
    assert.equal(probe(change,"submitted",native),"refused",change);
    assert.equal(probe(change,"needs_review","null"),"refused",change);
  }
  log("Core refused missing, altered, stale and unrelated proofs and recovered the native outcome after loss of authority", {checks:8+2*changedProof.length});
  sql(`update roam_core_jobs set due=now() where operation='${op.operation}'`);
  // Simulate loss of the coordinator grant after the native commit. The new
  // process has no permission to send another command, even a read. Core can
  // close this job only from the original stored receipt.
  sql(`update roam_trip_coordinators set expires_at=clock_timestamp() where trip='${trip}'`);
  await coordinate("manager", { action: "reconcile", ...op }, 403);
  const secondProcess = startCoordinator("recover"),
    restartExit = once(secondProcess, "exit");
  const [recovered] = await Promise.race([
    once(secondProcess, "message"),
    restartExit.then(() => {
      throw Error("coordinator exited without reconciliation");
    }),
  ]);
  await restartExit;
  assert.equal(recovered.state, "submitted");
  assert.notEqual(firstReply.pid, recovered.pid);
  assert.equal(sql(`select j.receipt=n.receipt and j.receipt->>'actionKey'='${firstReply.committed}'
    from roam_core_jobs j join roam_coord_operations n using(principal,operation,link,review)
    where j.operation='${op.operation}' and j.state='submitted' and n.state='submitted'`), "t");
  assert.equal((await receive(startCoordinator("recover"))).state, "idle");
  sql(`update roam_trip_coordinators set expires_at='${originalExpiry}' where trip='${trip}'`);
  const linked = await owner.command(link, "reconcile", op);
  assert.equal(firstReply.committed, linked.receipt.actionKey);
  assert.equal(
    sql(
      `select count(*) from roam_admission_receipts where outing_id='${future}' and action_key='${link}'`,
    ),
    "1",
  );
  log(
    "coordinator killed after native commit; restarted process reconciled one request",
    {
      recoveryWithoutGrant: true,
      oldPid: firstReply.pid,
      newPid: recovered.pid,
      operation: op.operation,
      receipt: firstReply.committed,
    },
  );
  assert.equal(
    (await owner.command(link, "execute", op)).receipt.actionKey,
    linked.receipt.actionKey,
  );
  assert.equal(linked.currentState, "pending");
  assert.deepEqual((await linkAct("booker", "submit")).receipt, linked.receipt);
  const approval = cmd("approve", {
    requestId: link,
    bookerId: f.users.booker,
    party: 2,
  });
  await linkAct("attendee", "revoke");
  await action("host", approval, 409, future);
  await linkAct("attendee", "consent");
  assert.equal(
    (await action("host", approval, 200, future)).outcome,
    "approved",
  );
  assert.equal((await linkAct("attendee", "read")).wholePartyApproved, true);
  assert.equal((await owner.command(link, "reconcile", op)).active, true);
  const attendeeCard = (await picker("attendee", { party: 1 })).cards.find(
    (c) => c.id === live,
  );
  assert.ok(attendeeCard);
  await action(
    "attendee",
    cmd("request", { party: 1, card: attendeeCard.card, checkpoint: liveCheckpoint }),
    409,
    live,
  );
  const moved = await action(
    "host",
    cmd("move", { meeting: "Revised stop", meetUntil: ahead(4000000) }),
    200,
    future,
  );
  assert.equal(moved.checkpoint, 2);
  const revisedParty = await linkAct("booker", "read");
  assert.equal(revisedParty.currentState, "reconfirm");
  assert.equal(
    Date.parse(revisedParty.memberDeadline),
    Number(
      sql(
        `select floor(extract(epoch from deadline)*1000) from roam_parties where request_id='${link}'`,
      ),
    ),
  );

  assert.equal((await owner.command(link, "reconcile", op)).active, false);
  assert.equal((await linkAct("booker", "read")).wholePartyApproved, false);
  await call("attendee", linkPath, { action: "consent", checkpoint: 1 }, 409);
  await call("attendee", linkPath, { action: "consent", checkpoint: 2 });
  const acceptMove = cmd("accept_move", { requestId: link, checkpoint: 2 });
  await action("booker", acceptMove, 409, future);
  await call("booker", linkPath, { action: "consent", checkpoint: 2 });
  await action("booker", acceptMove, 200, future);
  assert.equal((await linkAct("attendee", "read")).wholePartyApproved, true);
  sql(
    `update trip_plan_items set starts_at=now()-interval '10 minutes' where id='${stop}';update roam_occurrences set starts_at=now()-interval '1 minute' where id='${future}'`,
  );
  await action("host", cmd("start", { checkpoint: 2 }), 200, future);
  assert.equal(
    (
      await action(
        "booker",
        cmd("checkin", { requestId: link, checkpoint: 2 }),
        200,
        future,
      )
    ).outcome,
    "checked_in",
  );
  await action(
    "host",
    cmd("move", {
      checkpoint: 2,
      meeting: "After check-in",
      meetUntil: ahead(3900000),
    }),
    200,
    future,
  );
  assert.deepEqual(
    (
      await call("attendee", "/roam/outings/" + future + "/group-media", {
        action: "uploads",
      })
    ).items,
    [],
  );
  const arrived = await linkAct("attendee", "read");
  assert.equal(arrived.memberDeadline, null);
  assert.deepEqual(
    [
      arrived.currentState,
      arrived.memberCheckpoint,
      arrived.checkpoint,
      arrived.wholePartyApproved,
    ],
    ["checked_in", 2, 3, true],
  );
  const reconciledArrival = await owner.command(link, "reconcile", op);
  assert.equal(reconciledArrival.active, true);
  assert.equal(
    (await call("attendee", "/compass/roam-outings")).outings[0]
      .acceptedCheckpoint,
    2,
  );
  assert.deepEqual(
    (await call("outsider", "/compass/roam-outings")).outings,
    [],
  );
  const previousExpiry = sql(
    `select expires_at from roam_trip_coordinators where trip='${trip}'`,
  );
  sql(
    `update roam_trip_coordinators set expires_at=expires_at+interval '1 minute' where trip='${trip}'`,
  );
  assert.equal((await owner.command(link, "reconcile", op)).active, false);
  sql(
    `update roam_trip_coordinators set expires_at='${previousExpiry}' where trip='${trip}'`,
  );
  await action(
    "booker",
    cmd("withdraw", { requestId: link, checkpoint: 3 }),
    200,
    future,
  );
  assert.deepEqual(
    (await call("attendee", "/compass/roam-outings")).outings,
    [],
  );
  assert.equal((await owner.command(link, "reconcile", op)).active, false);
  await call(
    "attendee",
    "/roam/outings/" + future + "/group-media",
    { action: "list" },
    404,
  );
  log(
    "post-check-in move and withdrawal propagated to Trips, Core and private Compass",
    { accepted: 2, current: 3 },
  );
  const finish = cmd("end", { checkpoint: 3 });
  const ended = await action("host", finish, 200, future);
  assert.equal(ended.outcome, "ended");
  assert.deepEqual(await action("host", finish, 200, future), ended);
  assert.equal((await owner.command(link, "reconcile", op)).active, false);
  assert.equal(sql(`select count(*) from roam_admission_receipts
    where outing_id='${future}' and action_key='${link}'`), "1");
  log("Trips outing closed at its current checkpoint with a single original request and replayable end receipt",
    { outing: future, link, checkpoint: ended.checkpoint, endReceipt: ended.actionKey });

  sql(`update trip_plan_items set version=version+1 where id='${stop}'`);
  await linkAct("booker", "read", 404);
  sql(
    `delete from trip_plan_items where id='${stop}';insert into trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at) values('${stop}','${trip}','${f.users.booker}','Replacement stop','${f.place}',now()-interval '15 minutes',now()+interval '4 hours')`,
  );
  await linkAct("booker", "read", 404);
  await assert.rejects(owner.command(link, "execute", op));
  assert.deepEqual(
    (await call("attendee", "/compass/roam-outings")).outings,
    [],
  );
  assert.equal(
    sql(
      `select original_stop from roam_retired_trip_stops where link='${link}'`,
    ),
    stop,
  );
  assert.equal(
    sql(
      `select receipt->>'actionKey' from roam_core_jobs where operation='${op.operation}'`,
    ),
    firstReply.committed,
  );
  log(
    "replacement with the same stop UUID requires a fresh review and preserves the original receipt",
    { link, stop },
  );
  log(
    "existing dated Trips stop, two independent consents, revoked consent blocks host approval, one receipt and revision refusal",
    { link, party: 2 },
  );
  await exerciseReplacements({
    f, sql, call, action, cmd, publication, owner, client, log,
    runRoamCoordinator: (await src("server/trips/roamCoordinator.ts")).runRoamCoordinator,
  });
  // Isolate the city picker from preceding synthetic outings.
  assert.equal(
    (await action("host", cmd("end", { checkpoint: liveCheckpoint }), 200, live)).outcome,
    "ended",
  );
  assert.ok(
    (await call("b", "/roam/posts/" + post + "/recaps")).outings.some(
      (o) => o.id === live,
    ),
  );
  await exerciseAssistance({
    f,
    call,
    cmd,
    action,
    picker,
    publication,
    sql,
    client,
    startWorker: (await src("services/roam/InboxDelivery.ts"))
      .startRoamDeliveryWorker,
    inbox: (await src("services/roam/InboxDelivery.ts")).inboxDelivery(client),
    dispatch: (await src("services/roam/AssistedDelivery.ts"))
      .dispatchRoamOffer,
    log,
    notRun,
    ownCalculation,
  });
  sql(`update posts set sharing_disabled=true where id='${post}'`);
  assert.deepEqual(
    (await call("b", "/roam/posts/" + post + "/recaps")).outings,
    [],
  );
  await action("a", apply, 404, live);
  assert.deepEqual((await picker("b", { party: 1 })).cards, []);
  log(
    "public publication, explicit scoped panel, forwarded/mismatched refusal, idempotent request, approval and revocation",
    { live, party: 2 },
  );
  sql(`delete from posts where id='${post}'`);
  await call("attendee", "/roam/outings/" + future, null, 404);
  assert.deepEqual((await picker("b", { party: 1 })).cards, []);
  assert.equal(
    sql(
      `select count(*) from roam_admission_receipts where outing_id='${live}' and action_key='${apply.key}'`,
    ),
    "1",
  );
  // Hold the real occurrence lock and move the cutoff into the near future.
  // Server time sampled before this wait would incorrectly allocate on release.
  const lock = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  lock.stdin.write(
    `begin; update roam_occurrences set decision_until=clock_timestamp()+interval '2 seconds',request_until=clock_timestamp() where id='${id}';\n\\echo locked\n`,
  );
  await once(lock.stdout, "data");
  const pending = action("host", { ...hostReview, key: randomUUID() });
  const finished = once(lock, "exit");
  lock.stdin.end("select pg_sleep(2.2); commit;\n");
  assert.equal((await pending).outcome, "approval_closed");
  await finished;
  assert.equal((await view(loser)).remaining, 3);
  log("approval blocked on row lock through exclusive cutoff", {
    remaining: 3,
  });
  console.log(
    "PASS mounted local admission API, durable receipts and PostgreSQL allocation",
  );
}

try {
  if (process.argv.includes("--replacements-only")) {
    const postId = randomUUID();
    sql(`update places set city='Fixture City' where id='${f.place}';
         insert into posts(id,author_id,canonical_place_id) values ('${postId}','${f.users.host}','${f.place}')`);
    await exerciseReplacements({
      f, sql, call, action, cmd, client, log,
      publication: { ...terms, postId, publicMedia:true, placeId:f.place, activity:"walk", zone:"UTC", cohosts:[] },
      owner: (await src("services/roam/TripsCoordination.ts")).roamTripsOwner(base, async () => f.tokens.manager),
      runRoamCoordinator: (await src("server/trips/roamCoordinator.ts")).runRoamCoordinator,
    });
  } else if (process.env.ROAM_ROLLOUT === "1") {
    const { rehearseRollout } = await import("./rehearse_rollout.mjs");
    await rehearseRollout({ f, call, sql, src, client, base });
  } else {
    await exerciseSeats();
  }
} finally {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
