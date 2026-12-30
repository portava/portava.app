import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export async function exerciseAssistance({
  f,
  call,
  cmd,
  action,
  picker,
  publication,
  sql,
  client,
  dispatch,
  inbox,
  startWorker,
  log,
  notRun,
  ownCalculation,
}) {
  const run = (user, body, code) => call(user, "/roam/assistance", body, code);
  const now = (ms) => new Date(Date.now() + ms).toISOString();
  async function create(capacity, activity) {
    const id = randomUUID();
    await call("host", "/roam/publications", {
      ...publication,
      id,
      capacity,
      activity,
      startsAt: now(-10000),
    });
    await action("host", cmd("start"), 200, id);
    return id;
  }
  async function request(viewer, id, party) {
    const panel = await picker(viewer, { party });
    const card = panel.cards.find((x) => x.id === id);
    assert.ok(card, "named occurrence must be in the explicitly opened panel");
    return action(viewer, cmd("request", { party, card: card.card }), 200, id);
  }
  function approve(viewer, id, receipt) {
    return action(
      "host",
      cmd("approve", {
        requestId: receipt.requestId,
        bookerId: f.users[viewer],
        party: receipt.party,
      }),
      200,
      id,
    );
  }
  const source = await create(3, 0);
  const denied = await request("recover", source, 2);
  const occupied = await request("first", source, 3);
  await approve("first", source, occupied);
  const full = await approve("recover", source, denied);
  assert.equal(full.outcome, "full");
  await action("host", cmd("end"), 200, source);
  const denials = (await run("recover", { action: "denials" })).denials;
  assert.ok(denials.some((x) => x.denial === full.actionKey));
  const target = await create(6, "0"),
    base = { source, denial: full.actionKey, venue: f.place };
  async function grant(lane, outing = target) {
    const id = randomUUID(),
      body = {
        action: "grant",
        id,
        outing,
        checkpoint: 1,
        lane,
        opens: now(-60000),
        closes: now(120000),
        releaseAt: now(240000),
        releaseUntil: now(300000),
        cutoff: now(600000),
        publicClose: now(420000),
        marginUntil: now(360000),
        pendingSeconds: 90,
        delaySeconds: 3,
        entrySeconds: 0,
        offerSeconds: 90,
      };
    await run("recover", body, 404);
    assert.equal((await run("host", body)).grant, id);
    return id;
  }
  const clockRelease = (id) =>
    sql(
      `update roam_assistance_grants set opens=now()-interval '3 minutes',closes=now()-interval '2 minutes',release_at=now()-interval '1 minute' where id='${id}'`,
    );
  const open = (lane) => run("recover", { action: "open", lane, ...base });
  const consent = (lane, enabled) =>
    run("recover", { action: "consent", lane, enabled });
  const early = await grant("early");
  assert.deepEqual((await open("early")).cards, []);
  await consent("early", true);
  assert.deepEqual(
    (
      await run("recover", {
        action: "open",
        lane: "early",
        ...base,
        denial: randomUUID(),
      })
    ).cards,
    [],
  );
  const card = (await open("early")).cards[0];
  assert.equal(card.party, 2);
  await run("prior", { action: "file", token: card.token }, 404);
  const pending = await request("prior", target, 3);
  await run("recover", { action: "file", token: card.token }, 409);
  await action(
    "prior",
    cmd("withdraw", { requestId: pending.requestId }),
    200,
    target,
  );
  const file = { action: "file", token: card.token };
  assert.equal((await run("recover", file)).outcome, "filed");
  assert.equal((await run("recover", file)).outcome, "filed");
  assert.equal((await call("recover", "/roam/outings/" + target)).remaining, 6);
  const release = {
    action: "release",
    outing: target,
    checkpoint: 1,
    grant: early,
    accepted: [card.token],
    reviewed: [card.token],
  };
  await run("host", release, 409);
  clockRelease(early);
  await run("host", { ...release, reviewed: [] }, 409);
  const batch = await run("host", release);
  assert.equal(batch.release[0].outcome, "approved");
  assert.deepEqual(await run("host", release), batch);
  const replayFile = await run("recover", file);
  assert.equal(replayFile.outcome, "filed");
  assert.equal(replayFile.current, "approved");
  assert.equal((await call("recover", "/roam/outings/" + target)).remaining, 4);
  await action(
    "recover",
    cmd("withdraw", { requestId: card.token }),
    200,
    target,
  );
  const earlier = await request("prior", target, 1);
  assert.equal((await approve("prior", target, earlier)).outcome, "approved");
  const last = await grant("last");
  assert.deepEqual((await open("last")).cards, []);
  await consent("last", true);
  const bulletin = (role, terms, status) =>
    call(role, "/roam/venues/" + f.place + "/entry-bulletin", terms, status);
  const terms = {
    action: "publish",
    revision: 1,
    city: "Fixture City",
    minimumSeconds: 1000,
    allRoutes: true,
    bindingEnd: now(3600000),
  };
  await bulletin("manager", terms, 403);
  sql(
    `insert into roam_bulletin_owners values('${f.place}','${f.users.manager}','Fixture City',now()+interval '1 hour')`,
  );
  await bulletin("manager", { ...terms, city: "Other City" }, 403);
  const ack = await bulletin("manager", terms);
  assert.deepEqual(await bulletin("manager", terms), ack);
  await bulletin("manager", { ...terms, minimumSeconds: 0 }, 409);
  assert.deepEqual((await open("last")).cards, []);
  sql(
    `update roam_assistance_grants set cutoff=release_at+interval '360 seconds' where id='${last}'`,
  );
  const bounds = [359, 360, 361];
  const own = f.withoutReference;
  if (own) notRun("arrival cutoff against reachability.can_reach");
  const reference = own ? ownCalculation("arrival", JSON.stringify(bounds)) : spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `import json,sys
from reachability import EntryMinimum,can_reach
city,venue=sys.argv[1:3]
print(json.dumps([can_reach(0,city,venue,EntryMinimum(city,venue,-1,371,v,True),decision_delay=3,priority_end=11,checkin_closes=371,usual_minimum=0) for v in json.loads(sys.argv[3])]))`,
      "Fixture City",
      f.place,
      JSON.stringify(bounds),
    ],
    { cwd: f.reference + "/rigorous_pilot/arrival", encoding: "utf8" },
  );
  assert.equal(reference.status, 0, reference.stderr);
  const actual = bounds.map((v) => {
    sql(`update roam_entry_bulletins set min_seconds=${v}`);
    return (
      sql(
        `select exists(select from roam_assistance_grants gr cross join lateral roam_recovery_candidates('${f.users.recover}','${source}','${full.actionKey}','${f.place}','last',gr.release_at-interval '11 seconds') c where gr.id='${last}' and c.grant_id=gr.id)`,
      ) === "t"
    );
  });
  assert.deepEqual(actual, JSON.parse(reference.stdout));
  assert.deepEqual(actual, [true, false, false]);
  log(
    own
      ? "same arrival inputs against the harness's own calculation of 4236 and PostgreSQL, one second before, at and after the exclusive cutoff"
      : "same arrival inputs against v2 can_reach and PostgreSQL, one second before, at and after the exclusive cutoff",
    { bounds, actual },
  );
  await bulletin("manager", {
    action: "retract",
    city: terms.city,
    revision: 2,
  });
  await bulletin("manager", terms, 409);
  const named = (await open("last")).cards[0];
  assert.equal(named.party, 2);
  assert.equal((await open("last")).cards[0].token, named.token);
  assert.equal(sql("select count(*) from roam_delivery_jobs"), "1");
  await run("recover", { action: "status", token: named.token }, 409);
  assert.equal(await dispatch(client, null), "unconfigured");
  // Every probe rolls back, leaving the real worker, channel and notices alone.
  const decisions = {};
  function probe(label, statement) {
    decisions[label] = sql(`begin; set local role service_role;
      select coalesce((${statement})->>'error','unexpected_success'); rollback;`);
  }
  const fake = randomUUID();
  probe("missingAction", `roam_delivery_step(null,null,'${fake}',null)`);
  probe("missingWorker", "roam_delivery_step('claim_app_inbox',null,null,null)");
  let acceptedReceipt;
  let attempts = 0;
  const provider = {
    lookup: inbox.lookup,
    settle: async (k, u, auth) => {
      assert.equal(u, f.users.recover);
      assert.equal(await auth(), true);
      const claim = sql(`select claim from roam_delivery_jobs where token='${k}'`);
      const step = (op, proof) => `roam_delivery_step('${op}','${k}','${claim}',${proof})`;
      probe("missingInboxAction", `roam_inbox_delivery(null,'${k}','${u}')`);
      probe("noReceipt", step("accepted", `'${fake}'`));
      probe("noDecision", step("suppressed", "null"));
      // Roll back the fixture-only preference change after observing the real
      // provider refuse a fresh effect in the same transaction.
      const suppressed =
        sql(`begin;insert into notification_preferences(user_id,in_app_enabled) values('${u}',false) on conflict(user_id) do update set in_app_enabled=false;
        select roam_inbox_delivery('settle','${k}','${u}')->'receipt';select count(*) from notifications where action_url='/roam/offer/${k}';rollback;`);
      assert.equal(suppressed, "null\n0");
      attempts++;
      const result = await inbox.settle(k, u, auth);
      assert.equal(result.state, "accepted");
      acceptedReceipt = result.receipt;
      probe("changedRecipient", `roam_inbox_delivery('settle','${k}','${f.users.first}')`);
      probe("changedLookup", `roam_inbox_delivery('lookup','${k}','${f.users.first}')`);
      probe("wrongReceipt", step("accepted", `'${fake}'`));
      probe("suppressDelivered", step("suppressed", "null"));
      assert.equal((await inbox.settle(k, u, auth)).receipt, acceptedReceipt);
      throw new Error("fixture response lost");
    },
  };
  await assert.rejects(
    dispatch(client, provider, "app_inbox"),
    /response lost/,
  );
  assert.equal((await call("recover", "/roam/outings/" + target)).remaining, 5);
  assert.equal(
    (await run("recover", { action: "inspect", token: named.token }))
      .checkpoint,
    1,
  );
  assert.equal(
    (await run("recover", { action: "file", token: named.token })).outcome,
    "requested",
  );
  const filing = { action: "status", token: named.token };
  await run("first", filing, 404);
  const filedStatus = await run("recover", filing);
  assert.deepEqual(filedStatus, { token: named.token, party: 2, outcome: "requested", current: "requested" });
  await run("recover", { action: "inspect", token: named.token }, 409);
  const decision = cmd("approve", {
    requestId: named.token,
    bookerId: f.users.recover,
    party: 2,
  });
  await action("host", decision, 409, target);
  clockRelease(last);
  sql(
    `update roam_assisted_offers set filed_at=now()-interval '4 seconds' where token='${named.token}';update roam_final_applications set filed_at=now()-interval '4 seconds' where request_key='${named.token}';update roam_occurrences set meet_until=now()-interval '1 second' where id='${target}'`,
  );
  assert.equal(
    (
      await action(
        "prior",
        cmd("checkin", { requestId: earlier.requestId }),
        200,
        target,
      )
    ).outcome,
    "unavailable",
  );
  assert.equal(
    (await action("host", decision, 200, target)).outcome,
    "approved",
  );
  assert.equal(
    (await action("host", decision, 200, target)).outcome,
    "approved",
  );
  const snapshot = () => sql(`select json_build_array(
    (select count(*) from roam_delivery_jobs),
    (select count(*) from roam_admission_receipts),
    (select file_result from roam_assisted_offers where token='${named.token}'),
    (select count(*) from roam_parties where outing_id='${target}'))`);
  const beforeStatus = snapshot();
  const approved = await run("recover", filing);
  assert.deepEqual(approved, { ...filedStatus, current: "approved" });
  const retry = await run("recover", {action: "file", token: named.token});
  assert.deepEqual(retry, {party: 2, outcome: "requested", current: "approved"});
  assert.equal(snapshot(), beforeStatus);
  assert.equal(
    (
      await action(
        "recover",
        cmd("checkin", { requestId: named.token }),
        200,
        target,
      )
    ).outcome,
    "checked_in",
  );
  const walk = await request("first", target, 1);
  assert.equal(walk.outcome, "pending");
  assert.equal(
    sql(
      `select kind from roam_final_applications where request_key='${walk.requestId}'`,
    ),
    "walkup",
  );
  await action(
    "host",
    cmd("approve", {
      requestId: walk.requestId,
      bookerId: f.users.first,
      party: 1,
    }),
    409,
    target,
  );
  await consent("last", false);
  const checkedIn = await run("recover", filing);
  assert.deepEqual(checkedIn, { ...approved, current: "checked_in" });
  log("Original filing retained and approval reconciled without another request", {
    filed: retry.outcome, current: retry.current, afterCheckIn: checkedIn.current, party: retry.party, unchangedCounts: true,
  });
  sql("update roam_delivery_jobs set lease_until=now()-interval '1 second'");
  assert.equal(await dispatch(client, provider), "idle");
  const savedChannel = process.env.ROAM_DELIVERY_CHANNEL;
  delete process.env.ROAM_DELIVERY_CHANNEL;
  assert.equal(startWorker(), undefined);
  process.env.ROAM_DELIVERY_CHANNEL = "external";
  assert.equal(startWorker(), undefined);
  process.env.ROAM_DELIVERY_CHANNEL = "app_inbox";
  const stopWorker = startWorker();
  try {
    for (
      let i = 0;
      i < 80 && sql("select state from roam_delivery_jobs") !== "accepted";
      i++
    )
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(sql("select state from roam_delivery_jobs"), "accepted");
  } finally {
    stopWorker();
    if (savedChannel === undefined) delete process.env.ROAM_DELIVERY_CHANNEL;
    else process.env.ROAM_DELIVERY_CHANNEL = savedChannel;
  }
  assert.equal(attempts, 1);
  assert.equal(
    sql("select state||'/'||provider_receipt from roam_delivery_jobs"),
    "accepted/" + acceptedReceipt,
  );
  assert.equal(
    sql(
      `select count(*) from notifications where id='${acceptedReceipt}' and user_id='${f.users.recover}' and action_url='/roam/offer/${named.token}'`,
    ),
    "1",
  );
  log(
    "early protected seats and FIFO host release; last-call universal bulletin, separate consent, explicit request, delayed approval and lost provider receipt",
    {
      effects: attempts,
      party: 2,
      channel: "app_inbox",
      supervisedTakeover: true,
      simulatedLostReply: true,
    },
  );
  // A new denial and occurrence leave the successful receipt above untouched.
  await action("host", cmd("end"), 200, target);
  assert.equal((await run("recover", filing)).current, "ended");
  const nextSource = await create(3, "return");
  const again = await request("recover", nextSource, 2);
  const other = await request("first", nextSource, 3);
  assert.equal((await approve("first", nextSource, other)).outcome, "approved");
  const denial = await approve("recover", nextSource, again);
  assert.equal(denial.outcome, "full");
  await action("host", cmd("end"), 200, nextSource);
  const next = await create(6, "return");
  const panel = async (lane) => (await run("recover", {
    action: "open", lane, source: nextSource, denial: denial.actionKey, venue: f.place,
  })).cards;
  const revoke = async (grant) => {
    const result = await run("host", {action: "revoke_grant", outing: next, checkpoint: 1, grant});
    assert.equal(result.outcome, "revoked");
  };
  const stale = async (token) => {
    for (const action of ["inspect", "file"])
      assert.equal((await run("recover", { action, token }, 409)).error, "offer_unavailable");
    assert.equal((await call("recover", "/roam/outings/" + next)).remaining, 6);
  };
  const earlyGrant = await grant("early", next);
  const shown = (await panel("early"))[0];
  assert.equal(shown.outing, next);
  await consent("early", false);
  await stale(shown.token);
  await consent("early", true);
  await stale(shown.token);
  assert.deepEqual(await panel("early"), []);
  await revoke(earlyGrant);
  const renewed = await grant("early", next);
  const fresh = (await panel("early"))[0];
  assert.notEqual(fresh.token, shown.token);
  await stale(shown.token);
  assert.equal((await run("recover", {action: "file", token: fresh.token})).outcome, "filed");
  await revoke(renewed);
  await run("host", {action: "release", outing: next, checkpoint: 1, grant: renewed,
    accepted: [fresh.token], reviewed: [fresh.token]}, 404);
  assert.deepEqual(await panel("last"), []);
  await consent("last", true);
  const finalGrant = await grant("last", next);
  const delayed = (await panel("last"))[0];
  assert.equal(delayed.outing, next);
  // The worker has accepted the job but has not written a notification yet.
  const delayedInbox = {
    lookup: inbox.lookup,
    async settle(token, user, authorized) {
      assert.equal(token, delayed.token);
      assert.equal(await authorized(), true);
      await revoke(finalGrant);
      await grant("last", next);
      assert.equal(await authorized(), false);
      const settled = await inbox.settle(token, user, authorized);
      const claim = sql(`select claim from roam_delivery_jobs where token='${token}'`);
      for (const op of ["accepted", "suppressed"]) {
        probe(op + "WithOtherProof", `roam_delivery_step('${op}','${token}','${claim}','${acceptedReceipt}')`);
      }
      return settled;
    },
  };
  assert.equal(await dispatch(client, delayedInbox, "app_inbox"), "suppressed");
  assert.equal(await dispatch(client, inbox, "app_inbox"), "idle");
  await stale(delayed.token);
  assert.deepEqual(await panel("last"), []);
  assert.equal(sql(`select count(*) from notifications where action_url='/roam/offer/${delayed.token}'`), "0");
  assert.equal(sql(`select count(*) from roam_parties where outing_id='${next}'`), "0");
  assert.equal(await inbox.lookup(named.token), acceptedReceipt);
  log("In-app delivery rejects mismatched recipients, decisions and proofs", decisions);
  assert.deepEqual(decisions, {
    missingAction: "invalid_action", missingWorker: "invalid_action", missingInboxAction: "invalid_action",
    noReceipt: "invalid_resolution", noDecision: "invalid_resolution",
    changedRecipient: "receipt_conflict", changedLookup: "receipt_conflict",
    wrongReceipt: "invalid_resolution", suppressDelivered: "invalid_resolution",
    acceptedWithOtherProof: "invalid_resolution", suppressedWithOtherProof: "invalid_resolution",
  });
  await action("host", cmd("end"), 200, next);
  log("Reopened backup and last-call grants rejected old actions and suppressed the delayed inbox notice",
    { extraNotifications: 0, extraParties: 0, seatsFree: 6, previousReceiptPreserved: true });
}
