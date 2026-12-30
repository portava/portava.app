import { exerciseDiscovery } from "./exercise_discovery.mjs";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
export async function exerciseExtensions({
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
}) {
  // From 4434 on every change of co-hosts raises it, so it is read again after one.
  const currentCheckpoint = async (outing) =>
    (await call("host", "/roam/outings/" + outing)).checkpoint;
  const checkpoint = await currentCheckpoint(live);
  const invites = "/roam/outings/" + live + "/host-invites",
    inviteId = randomUUID(),
    handle = sql(`select handle from profiles where id='${f.users.recover}'`);
  const invite = { action: "invite", id: inviteId, checkpoint, handle };
  await call("a", invites, invite, 403);
  assert.equal((await call("host", invites, invite)).state, "pending");
  assert.ok(
    (await call("recover", "/roam/host-invites")).invites.some(
      (r) => r.id === inviteId,
    ),
  );
  await call("a", invites, { action: "accept", id: inviteId, checkpoint }, 404);
  assert.equal(
    (
      await call("recover", invites, {
        action: "accept",
        id: inviteId,
        checkpoint,
      })
    ).state,
    "accepted",
  );
  assert.ok(
    (await call("recover", "/roam/my-live-plans")).outings.some(
      (r) => r.id === live && r.myRole === "cohost",
    ),
  );
  const venues = (
    await call("recover", "/roam/venues?q=Fi&city=fixture%20city")
  ).places;
  assert.ok(venues.some((v) => v.id === f.place));
  const group = "/roam/outings/" + live + "/group-media",
    asset = randomUUID(),
    path = f.users.host + "/1245234567890.jpg";
  sql(`insert into storage.buckets(id,name,public) values('post-media','post-media',false) on conflict(id) do update set public=false;
    insert into media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,width,height,moderation_status,processing_status)
    values('${asset}','${f.users.host}','${f.users.host}','post-media','${path}','image','image/jpeg',64,64,'approved','ready')`);
  const attach = { action: "attach", intent: randomUUID(), path };
  assert.ok(
    (await call("host", group, { action: "uploads" })).items.some(
      (r) => r.path === path,
    ),
  );
  const saved = await call("host", group, attach);
  assert.equal(saved.outcome, "attached");
  assert.equal((await call("host", group, attach)).id, saved.id);
  assert.deepEqual(
    (await call("recover", group, { action: "list" })).items.map((r) => r.id),
    [saved.id],
  );
  const albumNotices = async () =>
    (await call("recover", "/roam/activity")).items.filter(
      (n) => n.object === live && n.topic === "album",
    );
  assert.equal((await albumNotices()).length, 1);
  // Only the storage byte transport is synthetic. Both reads run through the real group ACL.
  let withholdAtStorage = false;
  const blob = Buffer.from("fixture-photo"),
    fileServer = createServer((req, res) => {
      if (withholdAtStorage) sql(`update media_assets set moderation_status='flagged' where id='${asset}'`);
      res.setHeader("Content-Length", blob.length);
      res.end(blob);
    });
  fileServer.listen(0, "127.0.0.1");
  await once(fileServer, "listening");
  const priorStore = Object.getOwnPropertyDescriptor(client, "storage");
  let signs = 0;
  Object.defineProperty(client, "storage", {
    configurable: true,
    value: {
      from(bucket) {
        assert.equal(bucket, "post-media");
        return {
          async createSignedUrl(key) {
            assert.equal(key, path);
            signs++;
            return {
              data: {
                signedUrl:
                  "http://127.0.0.1:" + fileServer.address().port + "/fixture",
              },
              error: null,
            };
          },
        };
      },
    },
  });
  try {
    const bytes = await fetch(base + group + "/" + saved.id, {
      headers: { Authorization: "Bearer " + f.tokens.recover },
    });
    assert.equal(bytes.status, 200);
    assert.match(bytes.headers.get("cache-control"), /no-store/);
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), blob);
    await call("outsider", group + "/" + saved.id, null, 404);
    assert.equal(signs, 1);
    withholdAtStorage = true;
    const refused = await fetch(base + group + "/" + saved.id, {
      headers: { Authorization: "Bearer " + f.tokens.recover, Range: "bytes=0-3" },
    });
    assert.equal(refused.status, 404);
    assert.equal(refused.headers.get("content-range"), null);
    assert.ok(!(await refused.text()).includes("fixture-photo"));
    assert.equal(signs, 2);
    withholdAtStorage = false;
    sql(`update media_assets set moderation_status='approved' where id='${asset}'`);
    log("private group file withheld when moderated during storage read", { status: refused.status });
  } finally {
    if (priorStore) Object.defineProperty(client, "storage", priorStore);
    else delete client.storage;
    await new Promise((resolve) => fileServer.close(resolve));
  }

  const revoked = await action(
    "host",
    cmd("revoke_cohost", {
      cohostId: f.users.recover,
      checkpoint: await currentCheckpoint(live),
    }),
    200,
    live,
  );
  assert.equal(revoked.outcome, "cohost_removed");
  assert.deepEqual(await albumNotices(), []);
  await call("recover", group, { action: "list" }, 404);
  await call("recover", group + "/" + saved.id, null, 404);
  // The same acceptance once more, as it was sent: it does not bring the co-host back.
  await call(
    "recover",
    invites,
    { action: "accept", id: inviteId, checkpoint },
    409,
  );
  sql(
    `update media_assets set moderation_status='flagged' where id='${asset}'`,
  );
  assert.deepEqual((await call("host", group, { action: "list" })).items, []);
  log(
    "public cohost consent, revocation, venue lookup and private group asset moderation",
    { outing: live },
  );
  const own = f.withoutReference;
  if (own) notRun("the reference's city model with its pinned checksum (history/city_model.json)");
  const model = own ? own.model : f.reference + "/history/city_model.json";
  const digest = own
    ? own.digest
    : "94d1f7174eff7108e843f2c4c05a434f878c1dbdefa62450e676acdca62a53d5";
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
    cmd("request", {
      card: cards[0].card,
      party: 2,
      checkpoint: await currentCheckpoint(ids[0]),
    }),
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
  if (own) notRun("city heads against city_model.components");
  const python = own ? ownCalculation("heads", model) : spawnSync(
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
  // Without the reference the scores follow the IDs, so that the model's order is never the order of the IDs, the fallback.
  const scored = own ? cohort.slice().sort().reverse() : cohort;
  for (const [i, id] of scored.entries()) {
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
  if (own) notRun("city panel order against candidate.rank (replay_city_panel.py)");
  const replay = own ? ownCalculation("panel", model, snapshot) : spawnSync(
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
    own
      ? "three real app snapshots ranked at the recorded display instant against the harness's own calculation of 4238, with a made-up model"
      : "three real app snapshots ranked at the recorded display instant against v2 combined",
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
    if (i === 0) {
      for (const expiring of ["fact", "grant"]) {
        const lock = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
          stdio: ["pipe", "pipe", "inherit"],
        });
        const acquired = once(lock.stdout, "data"),
          finished = once(lock, "exit");
        lock.stdin.write(
          `begin; select pg_advisory_xact_lock(hashtextextended('${input.viewer}${c.id}false',4065));\n\\echo locked\n`,
        );
        await acquired;
        try {
          const cutoff = Date.now() + 2000,
            expires = new Date(cutoff).toISOString();
          if (expiring === "grant")
            sql(
              `update roam_signal_publishers set expires_at='${expires}' where principal='${f.users.manager}' and city='fixture city'`,
            );
          const pending = call(
            "manager",
            route,
            expiring === "fact" ? { ...terms, expiresAt: expires } : terms,
            expiring === "fact" ? 409 : 403,
          );
          const waiting = () =>
            sql(
              "select count(*) from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and not granted",
            );
          while (waiting() === "0" && Date.now() < cutoff)
            await new Promise((r) => setTimeout(r, 20));
          assert.ok(
            Date.now() < cutoff && waiting() !== "0",
            "publication must be waiting before expiry",
          );
          lock.stdin.end("select pg_sleep(2.1); commit;\n");
          await pending;
          assert.equal(
            sql(
              `select count(*) from roam_feed_facts where viewer='${input.viewer}' and post_id='${c.id}'`,
            ),
            "0",
          );
          log("Publisher blocked before exclusive cutoff", {
            expired: expiring,
            accepted: false,
            written: 0,
          });
        } finally {
          if (!lock.stdin.writableEnded) lock.stdin.end("rollback;\n");
          await finished;
          if (expiring === "grant")
            sql(
              `update roam_signal_publishers set expires_at=now()+interval '1 hour' where principal='${f.users.manager}' and city='fixture city'`,
            );
        }
      }
    }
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
  // Run the shipping Watch handler with real posts, revocation between pages and a newly eligible upload.
  const movieIds = [randomUUID(), randomUUID(), randomUUID()];
  sql(
    `insert into feature_flags(flag,enabled) values('MEDIA_FOR_YOU_ENABLED',true) on conflict(flag) do update set enabled=true;`,
  );
  const video = (id, role) =>
    sql(
      `insert into posts(id,author_id,has_video,canonical_place_id) values('${id}','${f.users[role]}',true,'${f.place}');insert into post_media(post_id,user_id,media_type,mime_type,processing_status,moderation_status) values('${id}','${f.users[role]}','video','video/mp4','ready','approved');update posts set has_video=true where id='${id}'`,
    );
  movieIds.forEach((id, i) => video(id, ["host", "manager", "cohost"][i]));
  const watchRoute =
    "/media/feed?mode=fullscreen&feedType=for_you&limit=1&sessionId=" +
    watchSession;
  const firstPage = await call("a", watchRoute);
  assert.equal(firstPage.items.length, 1, JSON.stringify(firstPage));
  assert.match(firstPage.nextCursor, /^rw1\./);
  const secondRead = watchRoute + "&cursor=" + firstPage.nextCursor;
  sql(
    "insert into feature_flags(flag,enabled) values('MEDIA_VIEW_MODE_GRID_ENABLED',true) on conflict(flag) do update set enabled=true",
  );
  const gridRoute =
    "/media/feed?mode=grid&filter=videos&limit=1&sessionId=" + watchSession;
  await call("a", gridRoute + "&cursor=" + firstPage.nextCursor, null, 400);
  const gridPage = await call("a", gridRoute);
  assert.match(gridPage.nextCursor, /^rw1\./);
  await call(
    "a",
    gridRoute.replace("filter=videos", "filter=photos") +
      "&cursor=" +
      gridPage.nextCursor,
    null,
    400,
  );
  const gridNext = await call(
    "a",
    gridRoute + "&cursor=" + gridPage.nextCursor,
  );
  assert.notEqual(gridNext.items[0].id, gridPage.items[0].id);
  await call("b", secondRead, null, 400);
  const lateMovie = randomUUID();
  video(lateMovie, "host");
  const otherMovies = movieIds.filter((id) => id !== firstPage.items[0].id);
  sql(`update posts set visibility='private' where id='${otherMovies[0]}'`);
  const secondPage = await call("a", secondRead);
  assert.deepEqual(
    secondPage.items.map((x) => x.id),
    [otherMovies[1]],
  );
  const wrapper = randomUUID(),
    reference = randomUUID();
  sql(
    `insert into posts(id,author_id) values('${wrapper}','${f.users.host}');insert into post_destination_references(id,owner_id,post_id,profile_post_id,operation_id,intent_hash) values('${wrapper}','${f.users.host}','${otherMovies[1]}','${wrapper}','${reference}','fixture');update posts set post_reference_id=id where id='${wrapper}'`,
  );
  const parentIds = () =>
    JSON.parse(
      sql(
        `select roam_media_parents('${f.users.a}',ARRAY['${wrapper}']::uuid[],NULL,NULL)`,
      ),
    );
  sql(
    `insert into post_media(post_id,user_id,media_type,mime_type,processing_status,moderation_status) values('${wrapper}','${f.users.host}','video','video/mp4','ready','approved');update posts set has_video=true where id='${wrapper}'`,
  );
  const openWrapper = () => call("a", "/media/" + wrapper);
  assert.deepEqual(parentIds(), [wrapper]);
  await openWrapper();
  sql(`update posts set visibility='private' where id='${otherMovies[1]}'`);
  assert.deepEqual(parentIds(), []);
  await call("a", "/media/" + wrapper, null, 404);
  log("mounted Watch feed reauthorized frozen IDs and withheld hidden parent", {
    first: firstPage.items[0].id,
    second: secondPage.items[0].id,
  });
  const watchTrip = randomUUID(),
    tripSession = randomUUID();
  sql(
    `insert into trips(id,owner_id,title,destination_city) values('${watchTrip}','${f.users.a}','Fixture watch trip','${city}')`,
  );
  assert.ok(
    (await call("a", "/roam/watch-trips")).trips.some(
      (t) => t.id === watchTrip,
    ),
  );
  await call(
    "b",
    "/roam/watch-planning",
    { ...watch, session: tripSession, trip: watchTrip },
    404,
  );
  assert.equal(
    (
      await call("a", "/roam/watch-planning", {
        ...watch,
        session: tripSession,
        trip: watchTrip,
      })
    ).selection.trip,
    watchTrip,
  );
  await call(
    "a",
    "/roam/watch-planning",
    { ...watch, session: tripSession },
    409,
  );
  const { watchSlate, pageFromSlate } = await src("services/roam/WatchPage.ts");
  const scope = {
    surface: "watch",
    session: tripSession,
    city,
    trip: watchTrip,
    selection: 1,
  };
  const watchSnapshot = await watchSlate(client, f.users.a, scope, null, [
    post,
    mediaPost,
    live,
  ]);
  const page1 = pageFromSlate(
    watchSnapshot.slate,
    0,
    [{ id: post }, { id: mediaPost }, { id: live }],
    1,
  );
  assert.equal(page1.page[0].id, post);
  for (const rejected of [
    await watchSlate(client, f.users.b, scope, page1.nextCursor, null),
    await watchSlate(
      client,
      f.users.a,
      { ...scope, city: "elsewhere" },
      page1.nextCursor,
      null,
    ),
    await watchSlate(
      client,
      f.users.a,
      scope,
      page1.nextCursor.replace(".1.", ".2."),
      null,
    ),
  ])
    assert.equal(rejected, null);
  const next = await watchSlate(
    client,
    f.users.a,
    scope,
    page1.nextCursor,
    null,
  );
  assert.deepEqual(
    pageFromSlate(
      next.slate,
      next.offset,
      [{ id: live }, { id: post }, { id: randomUUID() }],
      2,
    ),
    { page: [{ id: live }], nextCursor: null },
  );
  log(
    "Watch signed cursor, frozen ordering, current eligibility and trip choice",
    { ids: watchSnapshot.slate.ids },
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
  const queryKey = "which gate";
  const rev = (table, id) =>
    sql(
      `select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from ${table} where id='${id}'`,
    );
  const second = randomUUID();
  sql(
    `insert into post_media(id,user_id,post_id,media_type,mime_type,processing_status,moderation_status) values('${second}','${f.users.host}','${mediaPost}','image','image/png','ready','approved')`,
  );
  const first = {
    asset: media,
    assetRevision: rev("post_media", media),
    sourceRevision: rev("posts", mediaPost),
    post: mediaPost,
    semantic: 0.9,
    moment: 0.1,
    evidence: 0.85,
    reliability: null,
    confirmedPlace: f.place,
    superseded: false,
    fact: { key: "gate@event", value: "north" },
    review: null,
  };
  const proof = {
    asset: media,
    assetRevision: first.assetRevision,
    queryKey,
    source: "reviewed_chapter",
    start: 2,
    end: 8,
    alignment: 0.85,
    reliability: 0.9,
  };
  const other = {
    ...first,
    asset: second,
    assetRevision: rev("post_media", second),
    fact: { key: "gate@event", value: "south" },
  };
  const api = "/roam/media-search",
    read = () => call("a", api + "?city=fixture%20city&query=which%20gate");
  const evidence = {
    viewer: f.users.a,
    city,
    query: queryKey,
    startsAt: new Date(Date.now() - 5000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    contract: {
      exactPlace: f.place,
      currentFacet: true,
      needsDirect: true,
      factKey: "gate@event",
    },
    cards: [{ ...first, review: proof }],
  };
  await call("host", api + "/evidence", evidence, 403);
  await call("manager", api + "/evidence", evidence);
  // Hold the actual evidence row so a newer proposal crosses its expiry before persisting.
  const evidenceLock = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lockedEvidence = once(evidenceLock.stdout, "data"),
    unlockEvidence = once(evidenceLock, "exit");
  evidenceLock.stdin.write(
    `begin; select 1 from roam_media_search_slates where viewer='${evidence.viewer}' and query_key='which gate' for update;\n\\echo locked\n`,
  );
  await lockedEvidence;
  try {
    const cutoff = Date.now() + 1700;
    const late = call(
      "manager",
      api + "/evidence",
      {
        ...evidence,
        startsAt: new Date().toISOString(),
        expiresAt: new Date(cutoff).toISOString(),
      },
      409,
    );
    const waiting = () =>
      sql(
        "select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0",
      );
    while (waiting() === "0" && Date.now() < cutoff)
      await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      Date.now() < cutoff && waiting() !== "0",
      "evidence writer must wait before expiry",
    );
    evidenceLock.stdin.end("select pg_sleep(1.8); commit;\n");
    await late;
    assert.equal(
      sql(
        `select terms->>'startsAt' from roam_media_search_slates where viewer='${evidence.viewer}' and query_key='which gate'`,
      ),
      evidence.startsAt,
    );
    log("Reviewed search evidence expired behind writer lock", {
      accepted: false,
      originalPreserved: true,
    });
  } finally {
    if (!evidenceLock.stdin.writableEnded)
      evidenceLock.stdin.end("rollback;\n");
    await unlockEvidence;
  }
  const samples = [];
  const record = async () => {
    const result = await read();
    samples.push({ input: structuredClone(evidence), result });
    return result;
  };
  assert.deepEqual(
    (await record()).direct.map((x) => x.asset),
    [media],
  );
  assert.deepEqual(
    (await call("host", api + "?city=fixture%20city&query=which%20gate"))
      .direct,
    [],
  );
  evidence.startsAt = new Date(Date.now() - 4000).toISOString();
  evidence.cards.push(other);
  await call("manager", api + "/evidence", evidence);
  assert.deepEqual((await record()).direct, []);
  assert.equal((await read()).related.length, 2);
  evidence.startsAt = new Date(Date.now() - 3000).toISOString();
  evidence.cards = [{ ...first, review: { ...proof, asset: second } }];
  await call("manager", api + "/evidence", evidence);
  assert.deepEqual((await record()).direct, []);
  const variants = [
    { ...first, review: { ...proof, queryKey: "other" } },
    { ...first, confirmedPlace: null, review: proof },
    { ...first, confirmedPlace: randomUUID(), review: proof },
    { ...first, superseded: true, review: proof },
    { ...first, fact: { key: "other", value: "north" }, review: proof },
    { ...first, review: { ...proof, end: proof.start } },
    {
      ...first,
      review: { ...proof, assetRevision: "2000-01-01T00:00:00.000Z" },
    },
  ];
  for (const [i, card] of variants.entries()) {
    evidence.cards = [card];
    evidence.startsAt = new Date(Date.now() - 2000 + i * 30).toISOString();
    await call("manager", api + "/evidence", evidence);
    assert.deepEqual((await record()).direct, []);
  }
  if (own) notRun("media search scores and lanes against ranking.search_result (compare_media_search.py)");
  const native = own ? ownCalculation("media", "-", JSON.stringify(samples)) : spawnSync(
    "python3",
    [
      fileURLToPath(new URL("./compare_media_search.py", import.meta.url)),
      f.reference,
    ],
    { input: JSON.stringify(samples), encoding: "utf8" },
  );
  assert.equal(native.status, 0, native.stderr);
  writeFileSync(
    join(dirname(process.env.ROAM_TRACE), "media-search-comparison.json"),
    JSON.stringify(samples, null, 2),
  );
  log(native.stdout.trim(), { slates: samples.length });
  log(
    "Direct and Related media search: reviewed chapter, conflicting weak source and mismatched asset",
    { matched: media },
  );
  sql(`update posts set visibility='private' where id='${mediaPost}'`);
  assert.equal((await call("host", recap)).items.length, 0);
  assert.deepEqual(await read(), { direct: [], related: [] });
  assert.equal(source(), "");
  assert.deepEqual(
    await order(client, f.users.a, candidates, Date.now()),
    candidates,
  );
  await exerciseDiscovery({ sql, f, call, log, src, client });
  const empty = cmd("request", {
      party: 2,
      checkpoint: await currentCheckpoint(live),
    }),
    resolve = "/roam/outings/" + live + "/receipts/" + empty.key + "/resolve";
  assert.equal(
    (await call("b", resolve, {})).receipt.outcome,
    "closed_without_effect",
  );
  await action("b", empty, 409, live);
  log(
    own
      ? "restart fence, made-up city heads versus the harness's own calculation of 4238, whole-slate opt-in, current feed evidence, owned source selection and recap withdrawal"
      : "restart fence, fitted city heads versus v2, whole-slate opt-in, current feed evidence, owned source selection and recap withdrawal",
    { digest, expected },
  );
}
