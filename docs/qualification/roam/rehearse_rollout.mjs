import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function rehearseRollout({ f, call, sql, src, client, base }) {
  const out = dirname(process.env.ROAM_TRACE);
  const cache = await src("lib/hotPathCache.ts");
  cache._markHotPathCacheableForTest(client);
  const roles = ["a", "b", "first", "recover"];
  const routes = {
    activity: "/roam/activity?limit=25",
    home: "/wall?mode=following&limit=25",
    rankedHome: "/wall?mode=for_you&limit=25",
    rankedWatch:
      "/media/feed?mode=fullscreen&feedType=for_you&limit=25&sessionId=" +
      randomUUID(),
    search: "/media/search?city=Rehearsal&q=rehearsal&limit=25",
    grid:
      "/media/feed?mode=grid&filter=following&limit=25&sessionId=" +
      randomUUID(),
    watch:
      "/media/feed?mode=fullscreen&feedType=following&limit=25&sessionId=" +
      randomUUID(),
    gems: "/media/gems-feed?areaMode=this_city&city=Rehearsal&limit=25",
  };
  const read = async (role, route) => {
    const payload = await call(role, route);
    return {
      items: payload.items ?? payload.media,
      nextCursor: payload.nextCursor,
    };
  };
  const results = {
    catalogPosts: 4000,
    notices: 16000,
    travelers: 4,
    requests: [],
    snapshots: [],
    rollback: {},
    resume: {},
  };
  const persist = () =>
    writeFileSync(join(out, "rollout.json"), JSON.stringify(results, null, 2));
  function flags(enabled) {
    sql(
      "update feature_flags set enabled=" +
        enabled +
        " where flag in ('roam_activity_enabled','roam_v2_for_you_enabled')",
    );
  }
  async function timed(role, route, surface, phase) {
    const start = performance.now();
    const data = await read(role, route);
    results.requests.push({
      role,
      surface,
      phase,
      ms: Math.round(performance.now() - start),
      items: data.items.length,
    });
    assert.equal(data.items.length, 25);
    return data;
  }
  const id = (row) => row.id ?? row.canonicalObjectId;
  flags(true);
  // Retain the database's actual plans, including the SQL nested in the owner functions.
  for (const [name, query] of Object.entries({
    activity:
      "select count(*) from roam_activity_rows('" +
      f.users.a +
      "',null,30,null)",
    home:
      "select jsonb_array_length(roam_home_ids('" +
      f.users.a +
      "',null,null,30,false,false))",
  })) {
    const plan = spawnSync("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1"], {
      input: `load 'auto_explain'; set auto_explain.log_min_duration='15ms';set auto_explain.log_analyze=on;set auto_explain.log_buffers=on;set auto_explain.log_timing=off;set auto_explain.log_nested_statements=on;set auto_explain.log_level=notice;explain(analyze,buffers,timing off) ${query};`,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    writeFileSync(join(out, name + "-plan.log"), plan.stderr + plan.stdout);
    assert.equal(plan.status, 0, plan.stderr.slice(-1000));
  }
  const oldSlate = JSON.parse(
    sql(
      "select json_build_object('id',id,'key',signing_key) from roam_watch_slates where id='40740000-0000-4000-8000-000000000001'",
    ),
  );
  const { signPage } = await src("services/roam/WatchPage.ts");
  const migrated = await read(
    "a",
    routes.home + "&cursor=" + signPage(oldSlate, 25),
  );
  assert.equal(migrated.items.length, 25);
  assert.equal(
    id(migrated.items[0]),
    sql("select md5('rollout-post-26')::uuid"),
  );
  results.preMigrationSessionResumed = true;
  const sessions = {},
    withdrawn = {},
    legacy = {};
  for (const [surface, route] of Object.entries(routes)) {
    const solo = await timed(roles[0], route, surface, "single open");
    assert.ok(solo.nextCursor?.startsWith("rw1."));
    const opened = await Promise.all(
      roles.map((role) => timed(role, route, surface, "concurrent open")),
    );
    sessions[surface] = opened[0];
    if (surface === "gems")
      assert.equal(
        opened[0].items[0].location.canonicalPlaceId,
        sql("select md5('rollout-place-1')::uuid"),
      );
    const pages = await Promise.all(
      roles.map((role, i) =>
        timed(
          role,
          route + "&cursor=" + opened[i].nextCursor,
          surface,
          "concurrent page",
        ),
      ),
    );
    if (surface === "rankedHome") {
      // Count the actual committed rows for each viewer/session, including
      // duplicate or missing item IDs. The scorer writes asynchronously.
      const counts = () => JSON.parse(sql(`select coalesce(json_agg(g),'[]') from (
        select user_id, session_id, count(*)::int events, count(distinct item_id)::int items,
          count(*) filter(where item_id='${f.moment}')::int moments,
          count(*) filter(where item_id in (select id::text from posts where author_id='${f.users.host}'))::int posts
        from rank_events where surface='wall' and outcome='analytics'
          and event_type='ranking_item_scored' and user_id in (${roles.map(r => `'${f.users[r]}'`).join(",")})
        group by user_id, session_id order by user_id,session_id) g`));
      let groups = counts();
      for (let i = 0; i < 100 && groups.reduce((n, g) => n + g.events, 0) < 20005; i++) {
        await delay(50);
        groups = counts();
      }
      assert.equal(groups.length, 5);
      for (const role of roles)
        assert.equal(groups.filter(g => g.user_id === f.users[role]).length, role === "a" ? 2 : 1);
      for (const group of groups) {
        assert.ok(group.session_id);
        assert.equal(group.events, 4001);
        assert.equal(group.posts, 4000);
        assert.equal(group.moments, 1);
        assert.equal(group.items, 4001);
      }
      results.rankedHomeScored = groups;
    }
    const firstOnNextPage = pages[0].items[0];
    withdrawn[surface] =
      surface === "activity" ? firstOnNextPage.object : id(firstOnNextPage);
    for (let i = 0; i < roles.length; i++) {
      assert.equal(
        new Set([...opened[i].items, ...pages[i].items].map(id)).size,
        50,
      );
      if (surface === "activity")
        assert.equal(
          opened[i].items[0].id,
          sql(
            `select id from notifications where user_id='${f.users[roles[i]]}' order by created_at desc,id limit 1`,
          ),
        );
    }
    assert.equal(
      new Set(opened.map((p) => p.nextCursor.split(".")[1])).size,
      4,
    );
    console.log(
      "Measured",
      surface,
      JSON.stringify(results.requests.filter((x) => x.surface === surface)),
    );
    persist();
  }
  // Simulate an unavailable media membership read while other owners are healthy.
  // A failed first open must leave the session store alone. The same cursor
  // must still be usable after a failed continuation.
  const slateCount = () => sql("select count(*) from roam_watch_slates");
  const beforeFailure = slateCount();
  const rankedRoute = routes.rankedHome;
  const continuation = rankedRoute + "&cursor=" + sessions.rankedHome.nextCursor;
  const rpc = client.rpc;
  client.rpc = function(name, args, ...options) {
    if (name === "roam_discovery_ids" && args?.facet === "following")
      return Promise.resolve({ data: null, error: { message: "fixture media source unavailable" } });
    return rpc.call(this, name, args, ...options);
  };
  try {
    await call("a", rankedRoute, undefined, 503);
    await call("a", continuation, undefined, 503);
    assert.equal(slateCount(), beforeFailure);
  } finally {
    client.rpc = rpc;
  }
  const recovered = await read("a", continuation);
  assert.equal(id(recovered.items[0]), withdrawn.rankedHome);
  results.mediaReadFailure = { firstOpen: 503, continuation: 503, newSessions: 0, recovered: true };
  // Hide the actual leading candidate after the complete list has been scored.
  // The delivery projection must reload the viewer's suppression history.
  let hiddenId, hideEvent;
  client.rpc = function(name, args, ...options) {
    const result = rpc.call(this, name, args, ...options);
    if (name !== "roam_watch_slate" || !args?.candidates?.length) return result;
    return result.then(response => {
      assert.ifError(response.error);
      hiddenId = args.candidates[0];
      assert.match(hiddenId, /^[0-9a-f-]{36}$/);
      hideEvent = sql(`insert into rank_events(user_id,item_id,surface,outcome,event_type)
        values ('${f.users.a}','${hiddenId}','wall','analytics','ranking_item_hidden') returning id`);
      return response;
    });
  };
  try {
    const page = await read("a", rankedRoute);
    assert.ok(hiddenId);
    assert.equal(page.items.length, 25);
    assert.ok(page.items.every(row => id(row) !== hiddenId));
    results.hideAfterScoring = { omittedFromFirstPage: true, items: page.items.length };
  } finally {
    client.rpc = rpc;
    if (hideEvent) sql(`delete from rank_events where id='${hideEvent}'`);
  }
  results.snapshots = JSON.parse(
    sql(`select json_agg(d) from(select scope->>'surface' surface,count(*) sessions,min(cardinality(ids)) smallest,max(cardinality(ids)) largest,
    min(pg_column_size(ids)) min_id_bytes,max(pg_column_size(ids)) max_id_bytes from roam_watch_slates where id<>'40740000-0000-4000-8000-000000000001' group by 1 order by 1)d`),
  );
  sql(
    "update places set moderation_status='withheld' where id=md5('rollout-place-1')::uuid",
  );
  flags(false);
  await delay(cache.FLAG_ROW_TTL_MS + 100);
  for (const [surface, route] of Object.entries(routes)) {
    const res = await fetch(
      base + route + "&cursor=" + sessions[surface].nextCursor,
      { headers: { Authorization: "Bearer " + f.tokens.a } },
    );
    const data = await res.json();
    results.rollback[surface] = {
      status: res.status,
      items: data.items?.length ?? 0,
    };
    if (surface !== "activity") {
      const old = await read("a", route);
      assert.ok(old.items.length > 0, surface + " fresh legacy read");
      if (surface === "gems")
        assert.ok(
          old.items.every((row) => id(row) !== id(sessions.gems.items[0])),
          "rollback must respect a withheld place",
        );
      if (old.nextCursor) legacy[surface] = old.nextCursor;
    }
  }
  persist();
  // Withdraw an item from each scoped session while the new surfaces are off.
  for (const [surface, key] of Object.entries(withdrawn)) {
    assert.match(key, /^[0-9a-f-]{36}$/);
    if (surface === "gems")
      sql(
        `update hidden_gems set sensitivity_level='protected' where id='${key}'`,
      );
    else sql(`update posts set visibility='private' where id='${key}'`);
  }
  flags(true);
  await delay(cache.FLAG_ROW_TTL_MS + 100);
  for (const [surface, route] of Object.entries(routes)) {
    if (legacy[surface])
      await call(
        "a",
        route + "&cursor=" + encodeURIComponent(legacy[surface]),
        null,
        400,
      );
    const next = await read(
      "a",
      route + "&cursor=" + sessions[surface].nextCursor,
    );
    assert.ok(next.items.length);
    const hidden = withdrawn[surface];
    assert.ok(
      next.items.every(
        (row) => (surface === "activity" ? row.object : id(row)) !== hidden,
      ),
    );
    results.resume[surface] = {
      count: next.items.length,
      withdrawnExcluded: true,
      legacyCursorRefused: Boolean(legacy[surface]),
    };
  }
  const count = sql(
    "select count(*) from notifications where event_type='pulse.post_comment'",
  );
  assert.equal(count, "16000");
  const expiryId = sessions.activity.nextCursor.split(".")[1];
  sql(`update roam_watch_slates set expires_at=now() where id='${expiryId}'`);
  await call(
    "a",
    routes.activity + "&cursor=" + sessions.activity.nextCursor,
    null,
    400,
  );
  assert.equal(sql("select roam_purge_expired_slates()"), "1");
  assert.equal(
    sql(
      "select count(*) from notifications where event_type='pulse.post_comment'",
    ),
    count,
  );
  results.expiredSessionPurged = true;
  results.historyPreserved = Number(count);
  persist();
  for (const surface of Object.keys(routes)) {
    assert.equal(
      results.rollback[surface].status,
      surface === "activity" ? 404 : 400,
      surface + " stale cursor during rollback",
    );
  }
  // Give search more distinct matched places than its maximum media page.
  // Keep this catalog change after the comparable performance measurements.
  sql(`update places set moderation_status='visible', city='Search stops'
      where id in (select md5('rollout-place-'||n)::uuid from generate_series(1,100)n);
    update posts p set visibility='public',location_city='Search stops',location_name='Search stop',
      sharing_disabled=false, location_privacy_mode='none',canonical_place_id=md5('rollout-place-'||n)::uuid
      from generate_series(1,100)n where p.id=md5('rollout-post-'||n)::uuid;
    update hidden_gems set sensitivity_level='public' where submitted_by='${f.users.host}';
    update hidden_gems set canonical_place_id=upper(md5('rollout-place-100')) where id=md5('rollout-gem-100')::uuid;
    update feature_flags set enabled=true where flag='roam_public_live_plans_enabled';`);
  const searchRoute = "/media/search?city=Search%20stops&limit=25";
  const resultsBefore = await call("a", searchRoute);
  const place = sql("select md5('rollout-place-100')::uuid");
  const gem = sql("select md5('rollout-gem-100')::uuid");
  assert.equal(resultsBefore.totals.hiddenGems, 100);
  assert.ok(resultsBefore.places.every(p => p.freshPerspectiveCount === 0 && p.freshness === "none"));
  assert.equal(resultsBefore.hiddenGems.find(g => g.gemId === gem)?.placeId, place);
  assert.ok(resultsBefore.nextCursor);
  const publicSource = () => sql(`select roam_public_source(md5('rollout-post-100')::uuid,
    '${place}', '${f.users.host}','${f.users.a}')`);
  assert.equal(publicSource(), "t");
  sql(`update hidden_gems set sensitivity_level='protected',city='Different city' where id='${gem}';
    update hidden_gems set visibility='private' where id=md5('rollout-gem-99')::uuid`);
  const later = await call("a", searchRoute + "&cursor=" + resultsBefore.nextCursor);
  assert.equal(later.totals.hiddenGems, 98);
  assert.ok(later.places.every(p => p.placeId !== place));
  assert.equal(publicSource(), "f");
  const crowdedPlace = sql("select md5('rollout-place-2')::uuid");
  sql(`insert into hidden_gems(name,city,category,status,submitted_by,canonical_place_id,sensitivity_level)
    select 'Facet '||n,'Facet rows','art','active','${f.users.host}','${crowdedPlace}','public'
    from generate_series(1,1001)n`);
  const crowded = await call("a", "/media/search?placeId=" + crowdedPlace);
  assert.equal(crowded.totals.hiddenGems, 1002);
  assert.equal(new Set(crowded.hiddenGems.map(g => g.gemId)).size, 1002);
  sql(`update hidden_gems set sensitivity_level='approximate',approx_latitude=split_part(name,' ',2)::float8/1000,approx_longitude=0 where city='Facet rows'`);
  const eligibility = await src("lib/mediaLocationVisibility.ts");
  const restrictions = await eligibility.loadRestrictiveGems(client, { cities: ["Facet rows"] });
  // Every distinct ceiling/point matters, so give each row its own centroid.
  assert.equal(restrictions.length, 1001);
  flags(false);
  await delay(cache.FLAG_ROW_TTL_MS + 100);
  const privatePlace = sql("select md5('rollout-place-99')::uuid");
  const legacyPrivate = await call("a", "/media/search?placeId=" + privatePlace);
  assert.equal(legacyPrivate.totals.hiddenGems, 0);
  assert.ok(!legacyPrivate.undetermined.includes("hiddenGems"));
  results.searchGemPlaces = { withheldDuringRollback: true, publicGemsAtOnePlace: 1002, restrictiveRows: restrictions.length, initiallyVisible: 100, visibleAfterWithdrawal: 98,
    protectedPlaceWithheld: true, publicOutingSourceWithheld: true };
  flags(true);
  sql(`insert into feature_flags(flag,enabled) values ('media_canonical_read_enabled',true)
    on conflict(flag) do update set enabled=true;
    insert into media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,public_url,
      media_type,mime_type,width,height,moderation_status,processing_status,captured_at)
    select md5('capture-'||n)::uuid,'${f.users.host}','${f.users.host}','post-media',
      '${f.users.host}/capture-'||n,'https://fixture.invalid/capture-'||n||'.jpg','image','image/jpeg',64,64,
      'approved','ready',now()+case n when 3 then interval '-5 minutes' else interval '5 minutes' end
    from generate_series(3,4)n;
    insert into media_attachments(media_asset_id,entity_type,entity_id)
    select md5('capture-'||n)::uuid,'post',md5('rollout-post-'||n)::uuid from generate_series(3,4)n`);
  await delay(cache.FLAG_ROW_TTL_MS + 100);
  const fresh = await call("a", searchRoute + "&freshOnly=true");
  assert.deepEqual(fresh.media.map(row => row.id), [sql("select md5('rollout-post-3')::uuid")]);
  assert.equal(fresh.places[0].freshPerspectiveCount, 1);
  results.observationFreshness = { fresh: 1, futureExcluded: true, uploadOnlyExcluded: true };
  persist();
  console.log("PASS populated migration, concurrent opens and flag rollback");
}
