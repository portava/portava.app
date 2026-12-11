import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
export async function exerciseExtensions({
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
}) {
  const model = f.reference + "/history/city_model.json";
  const digest =
    "94d1f7174eff7108e843f2c4c05a434f878c1dbdefa62450e676acdca62a53d5";
  const args = [
    "scripts/prepare-roam-city-model.py",
    model,
    "--checksum",
    digest,
    "--city",
    city,
    "--start",
    "2020-01-01T00:00:00Z",
    "--end",
    "2100-01-01T00:00:00Z",
    "--tick-seconds",
    "60",
  ];
  const valid = spawnSync("python3", args, { encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  sql(valid.stdout);
  const bad = args.slice();
  bad[3] = "0".repeat(64);
  assert.notEqual(spawnSync("python3", bad).status, 0);
  const mute = () =>
    sql(
      `insert into user_mutes(muter_id,muted_id) values ('${f.users.b}','${f.users.host}')`,
    );
  const unmute = () =>
    sql(
      `delete from user_mutes where muter_id='${f.users.b}' and muted_id='${f.users.host}'`,
    );
  mute();
  assert.deepEqual((await picker("b")).cards, []);
  unmute();
  assert.equal((await picker("a")).cards[0].id, live);
  const duplicate = randomUUID();
  await call("host", "/roam/publications", { ...publication, id: duplicate });
  await action("host", cmd("start"), 200, duplicate);
  sql(
    `update roam_occurrences set creation_terms=creation_terms||'{"allowAvailabilitySort":true}' where id='${live}'`,
  );
  const ids = [live, duplicate].sort(),
    cards = (await picker("prior")).cards;
  assert.deepEqual(
    cards.map((c) => c.id),
    ids,
  );
  const pend = await action(
    "prior",
    cmd("request", { card: cards[0].card, party: 2 }),
    200,
    ids[0],
  );
  sql("delete from roam_first_displays");
  assert.deepEqual(
    (await picker("b", { preferAvailable: true })).cards.map((c) => c.id),
    ids,
  );
  sql(
    `update roam_occurrences set creation_terms=creation_terms||'{"allowAvailabilitySort":true}' where id='${duplicate}'`,
  );
  assert.deepEqual(
    (await picker("b", { preferAvailable: true })).cards.map((c) => c.id),
    ids.slice().reverse(),
  );
  await action(
    "prior",
    cmd("withdraw", { requestId: pend.requestId }),
    200,
    ids[0],
  );
  await action("host", cmd("end"), 200, duplicate);
  const python = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `import json,city_model as c
m=json.load(open("history/city_model.json"));x=(.3,.4,.5,.6,1,1,0,0,.8,.6,.2,.25,1,0,0,.5,.5,.5,.5,.5,.5,.5,.5,0)
print(json.dumps([c._design(x,'completion'),c._design(x,'yes_given_response'),c.components(x,m)['estimated_useful']]))`,
    ],
    { cwd: f.reference, encoding: "utf8" },
  );
  assert.equal(python.status, 0, python.stderr);
  const [cx, yx, expected] = JSON.parse(python.stdout);
  const head = (name, x) =>
    `roam_city_head(payload::jsonb->'heads'->'${name}',array[${x.join(",")}]::float8[])`;
  assert.ok(
    Math.abs(
      Number(
        sql(
          `select ${head("completion", cx)}*${head("yes_given_response", yx)} from roam_city_models`,
        ),
      ) - expected,
    ) < 1e-12,
  );
  const cohort = [live];
  for (let i = 1; i <= 2; i++) {
    const root = randomUUID(),
      outing = randomUUID();
    sql(
      `insert into posts(id,author_id,canonical_place_id) values('${root}','${f.users.host}','${f.place}')`,
    );
    await call("host", "/roam/publications", {
      ...publication,
      postId: root,
      id: outing,
    });
    await action("host", cmd("start"), 200, outing);
    cohort.push(outing);
  }
  // Suppress the earlier ended fixture from the published catalog for this independent sample.
  sql(
    `update roam_occurrences set published=false where id='${duplicate}';delete from roam_first_displays`,
  );
  for (const [i, id] of cohort.entries()) {
    const q = [0.1, 0.55, 0.97][i],
      m = [0.2, 0.66, 0.91][i];
    sql(`insert into roam_public_signals select '${f.users.recover}',p.id,p.updated_at,now(),now()+interval '1 hour',${q},${m},.7,.6
    from roam_occurrences o join posts p on p.id=o.source_post where o.id='${id}'`);
  }
  const selected = (await picker("recover")).cards.map((c) => c.id);
  const snapshot = sql(`select jsonb_agg(to_jsonb(s) order by id) from (
    select o.id,o.venue, jsonb_build_array(semantic,moment,evidence,alignment) scores,extract(epoch from starts_at) start,
      extract(epoch from ends_at) "end",extract(epoch from meet_until) meet,extract(epoch from decision_until) decision,
      extract(epoch from (select max(at_time) from roam_first_displays)) now from roam_occurrences o join roam_public_signals sig on sig.post_id=o.source_post and sig.viewer='${f.users.recover}'
      where o.id=any(array[${cohort.map((id) => "'" + id + "'").join(",")}]::uuid[])) s`);
  const replay = spawnSync(
    "python3",
    [
      "-B",
      new URL("./replay_city_panel.py", import.meta.url).pathname,
      f.reference,
    ],
    { input: snapshot, encoding: "utf8" },
  );
  assert.equal(replay.status, 0, replay.stderr);
  const compared = JSON.parse(replay.stdout);
  assert.deepEqual(selected, compared.selected);
  log(
    "three real app snapshots ranked at the recorded display instant against v2 combined",
    { facts: JSON.parse(snapshot), ...compared },
  );
  for (const id of cohort.slice(1)) await action("host", cmd("end"), 200, id);
  sql("delete from roam_city_models");
  mute();
  assert.deepEqual((await picker("b")).cards, []);
  unmute();
  const media = randomUUID(),
    mediaPost = randomUUID(),
    intent = randomUUID(),
    recap = "/roam/outings/" + live + "/recap";
  sql(`insert into posts(id,author_id,canonical_place_id) values('${mediaPost}','${f.users.host}','${f.place}');
  insert into post_media(id,user_id,post_id,media_type,mime_type,processing_status,moderation_status) values('${media}','${f.users.host}','${mediaPost}','image','image/png','ready','approved')`);
  assert.deepEqual(
    (
      await call("host", "/roam/publication-sources?post=" + mediaPost)
    ).sources[0].assets.map((a) => a.id),
    [media],
  );
  assert.deepEqual(
    (await call("a", "/roam/publication-sources?post=" + mediaPost)).sources,
    [],
  );
  await call("a", recap, { asset: media, intent }, 403);
  const attached = await call("host", recap, { asset: media, intent });
  assert.equal(
    (await call("host", recap, { asset: media, intent })).id,
    attached.id,
  );
  await call("host", recap, { asset: media, intent, audience: "public" }, 409);
  assert.equal((await call("host", recap)).items.length, 1);
  assert.equal((await call("a", recap)).items.length, 0);
  const order = (await src("services/roam/LiveForYou.ts")).orderLiveForYou;
  const candidates = [{ id: post }, { id: mediaPost }];
  sql(
    `insert into roam_signal_publishers values ('fixture city','${f.users.manager}',now()+interval '1 hour')`,
  );
  for (const [i, c] of candidates.entries()) {
    const input = {
      viewer: f.users.a,
      sourceRevision: sql(
        `select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from posts where id='${c.id}'`,
      ),
      startsAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    const route = "/roam/posts/" + c.id + "/signals",
      scores = {
        interest: i,
        value: i,
        affinity: i,
        destination: i,
        freshness: i,
        hide: 0,
      },
      terms = { kind: "feed", outing: null, ...input, scores };
    await call("a", route, terms, 403);
    await call(
      "manager",
      route,
      { ...terms, sourceRevision: input.startsAt },
      409,
    );
    assert.equal((await call("manager", route, terms)).accepted, true);
    assert.equal((await call("manager", route, terms)).accepted, true);
    await call(
      "manager",
      route,
      { ...terms, scores: { ...scores, hide: 1 } },
      409,
    );
    await call("manager", route, {
      ...input,
      kind: "city",
      scores: { semantic: i, moment: i, evidence: i, alignment: null },
    });
  }
  assert.deepEqual(
    (await order(client, f.users.a, candidates, Date.now())).map((c) => c.id),
    [mediaPost, post],
  );
  assert.deepEqual(
    await order(client, f.users.b, candidates, Date.now()),
    candidates,
  );
  const watchSession = randomUUID(),
    watch = { action: "choose", session: watchSession, city };
  await call("a", "/roam/watch-planning", watch, 409);
  sql(
    "update feature_flags set enabled=true where flag in ('roam_watch_planning_enabled','roam_v2_for_you_enabled','roam_watch_exploration_enabled')",
  );
  const choice = await call("a", "/roam/watch-planning", watch);
  assert.equal(choice.selection.city, city.toLowerCase());
  assert.deepEqual(await call("a", "/roam/watch-planning", watch), choice);
  await call(
    "a",
    "/roam/watch-planning",
    { ...watch, city: "Unreviewed" },
    409,
  );
  // Interest-only and affinity-heavy cards reverse order under the two reference weight sets.
  // Put the projected winner last in the incoming slate to distinguish model ranking from fallback.
  const focused = candidates.slice().reverse();
  const observedAt = new Date().toISOString();
  for (const [i, c] of candidates.entries()) {
    const scores = {
      interest: i === 0 ? 0.6 : 0,
      affinity: i === 0 ? 0 : 1,
      value: 0,
      destination: 0,
      freshness: 0,
      hide: 0,
    };
    const sourceRevision = sql(
      `select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from posts where id='${c.id}'`,
    );
    await call("manager", "/roam/posts/" + c.id + "/signals", {
      kind: "feed",
      viewer: f.users.a,
      outing: null,
      scopeCity: city,
      scores,
      newContributor: i === 0,
      explorePriority: i,
      sourceRevision,
      startsAt: observedAt,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
  }
  assert.deepEqual(
    await order(client, f.users.a, focused, Date.now(), watchSession, city),
    candidates,
  );
  assert.deepEqual(
    await order(client, f.users.a, focused, Date.now(), randomUUID(), city),
    focused,
  );
  await call("a", "/roam/watch-planning", { ...watch, action: "clear" });
  assert.deepEqual(
    await order(client, f.users.a, focused, Date.now(), watchSession, city),
    focused,
  );
  await call("a", "/roam/watch-planning", watch, 409);
  const expirySession = randomUUID();
  await call("a", "/roam/watch-planning", { ...watch, session: expirySession });
  sql(
    `update roam_watch_selections set expires_at=now() where session_key='${expirySession}'`,
  );
  assert.deepEqual(
    await order(client, f.users.a, focused, Date.now(), expirySession, city),
    focused,
  );
  sql("update roam_feed_facts set scope_city=null");
  const publicLink = await call("host", recap, {
    asset: media,
    intent: randomUUID(),
    audience: "public",
  });
  assert.equal((await call("b", recap)).items[0].id, publicLink.id);
  const source = () =>
    sql(
      `select sig.post_id from roam_occurrences o cross join lateral roam_city_source(o,'${f.users.a}',now()) sig where o.id='${live}'`,
    );
  assert.equal(source(), post);
  sql(
    `update roam_public_signals set valid_until=now() where viewer='${f.users.a}' and post_id='${post}'`,
  );
  assert.equal(source(), mediaPost);
  sql(
    `update roam_feed_facts set outing='${live}' where viewer='${f.users.a}'`,
  );
  assert.equal(
    (await order(client, f.users.a, candidates, Date.now())).length,
    1,
  );
  assert.deepEqual(
    await order(client, f.users.a, candidates.slice().reverse(), Date.now()),
    [candidates[0]],
  );
  sql(`update posts set visibility='private' where id='${mediaPost}'`);
  assert.equal((await call("host", recap)).items.length, 0);
  assert.equal(source(), "");
  assert.deepEqual(
    await order(client, f.users.a, candidates, Date.now()),
    candidates,
  );
  const empty = cmd("request", { party: 2 }),
    resolve = "/roam/outings/" + live + "/receipts/" + empty.key + "/resolve";
  assert.equal(
    (await call("b", resolve, {})).receipt.outcome,
    "closed_without_effect",
  );
  await action("b", empty, 409, live);
  log(
    "restart fence, fitted city heads versus v2, whole-slate opt-in, current feed evidence, owned source selection and recap withdrawal",
    { digest, expected },
  );
}
