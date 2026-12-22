import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export async function exerciseDiscovery({ sql, f, call, log, src, client }) {
  const { first: viewer, prior: author, attendee: other } = f.users;
  const id = (n) => "d0010000-0000-4000-8000-" + String(n).padStart(12, "0");
  const size = 1110;
  sql(`insert into feature_flags(flag,enabled) values('MEDIA_FOLLOWING_ENABLED',true),('wall_enabled',true) on conflict(flag) do update set enabled=true;
    insert into user_follows(follower_id,following_id) values('${viewer}','${author}'),('${viewer}','${other}') on conflict do nothing;
    insert into posts(id,author_id,content,created_at,published_at,visibility)
    select ('d0010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
      case when n=55 then '${other}'::uuid else '${author}'::uuid end,'Catalog fixture',
      now()-n*interval '1 minute',case when n=1100 then now()-interval '1 second' else now()-interval '2 days' end,
      (case when n=63 then 'private' else 'public' end)::post_visibility from generate_series(1,${size}) n;
    insert into post_media(post_id,user_id,media_type,mime_type,processing_status,moderation_status)
      select id,author_id,'video','video/mp4','ready','approved' from posts where id between '${id(1)}' and '${id(size)}';
    update post_media set public_url='https://fixture.invalid/clip.mp4' where post_id between '${id(1)}' and '${id(size)}';
    update posts set has_video=true,location_city='Catalog fixture city',canonical_place_id='${f.place}' where id between '${id(1)}' and '${id(size)}';`);
  const makeRoute = (mode) =>
    "/media/feed?" + mode + "&limit=50&sessionId=" + randomUUID();
  const routes = [
    makeRoute("mode=fullscreen&feedType=following"),
    makeRoute("mode=grid&filter=following"),
    "/wall?mode=following&limit=40",
  ];
  const facts = JSON.parse(
    sql(
      `select jsonb_agg(jsonb_build_object('id',id,'author',author_id,'released',floor(extract(epoch from published_at)),'audience',case when visibility='public' then 'public' else 'self' end)) from posts where id between '${id(1)}' and '${id(size)}'`,
    ),
  );
  const traces = [];
  const first = await Promise.all(routes.map((route) => call("first", route)));
  const expected = [
    id(1100),
    ...Array.from({ length: size }, (_, i) => i + 1)
      .filter((n) => ![55, 62, 63, 1100].includes(n))
      .map(id),
  ];
  for (const [index, page] of first.entries())
    assert.deepEqual(
      page.items.map((i) => i.id ?? i.canonicalObjectId),
      expected.slice(0, index === 2 ? 40 : 50),
    );
  sql(`delete from user_follows where follower_id='${viewer}' and following_id='${other}';
    update posts set visibility='private' where id='${id(62)}';
    update posts set visibility='public' where id='${id(63)}';`);
  await call("b", routes[0] + "&cursor=" + first[0].nextCursor, null, 400);
  for (const [i, route] of routes.entries()) {
    const ids = first[i].items.map((row) => row.id ?? row.canonicalObjectId);
    let cursor = first[i].nextCursor,
      pages = 1;
    while (cursor) {
      assert.ok(pages < 30);
      const page = await call("first", route + "&cursor=" + cursor);
      ids.push(...page.items.map((row) => row.id ?? row.canonicalObjectId));
      pages++;
      cursor = page.nextCursor;
    }
    assert.deepEqual(ids, expected);
    traces.push({ ids, limit: i === 2 ? 40 : 50 });
    log(
      ["Watch Following", "Grid Following", "Home Following"][i] +
        ", full frozen catalog",
      {
        seeded: size,
        eligible: ids.length,
        pages,
        distinct: new Set(ids).size,
      },
    );
  }
  writeFileSync(
    join(dirname(process.env.ROAM_TRACE), "discovery-comparison.json"),
    JSON.stringify({
      facts,
      viewer,
      initialFollows: [author, other],
      currentFollows: [author],
      private: id(62),
      released: id(63),
      traces,
    }),
  );
  // Reuse issued continuation tokens after the remaining author blocks
  // the reader. A frozen ordering never grants permission to redisplay.
  sql(`insert into blocks(blocker_id,blocked_id) values ('${author}','${viewer}')`);
  try {
    for (const [i, route] of routes.entries()) {
      const afterBlock = await call("first", route + "&cursor=" + first[i].nextCursor);
      assert.equal(afterBlock.items.length, 0, "blocked Following page " + i);
      assert.equal((await call("first", route)).items.length, 0, "blocked Following reopen " + i);
    }
    log("Author block removed continuation and reopened results in all three Following feeds",
      { feeds: routes.length, disclosed: 0 });
  } finally {
    sql(`delete from blocks where blocker_id='${author}' and blocked_id='${viewer}';
      insert into user_follows(follower_id,following_id) values('${viewer}','${author}') on conflict do nothing`);
  }
  const world = await src("services/media/MediaProjectionService.ts");
  const context = await world.resolveViewer(client, viewer, {
    needFollows: false,
  });
  const parent = id(81),
    wrapper = id(82);
  sql(`insert into post_destination_references(id,owner_id,post_id,profile_post_id,operation_id,intent_hash)
    values ('${wrapper}','${author}','${parent}','${wrapper}','${randomUUID()}','world-fixture');
    update posts set post_reference_id=id where id='${wrapper}';`);
  const load = () =>
    world.loadEligibleCandidatesOrRefuse(client, context, {
      feedType: "for_you",
      postIds: [wrapper],
    });
  assert.deepEqual(
    (await load()).map((row) => row.id),
    [wrapper],
  );
  sql(`update posts set visibility='private' where id='${parent}'`);
  assert.deepEqual(await load(), []);
  log("World projection owner rechecked reference visibility", {
    eligibleBefore: 1,
    eligibleAfter: 0,
  });
  const qs = "city=Catalog%20fixture%20city";
  sql(`update posts set content='deep-catalog-term' where id='${id(size)}';
    update posts set location_privacy_mode='city_only' where id='${id(size - 1)}';`);
  const found = await call(
    "first",
    "/media/search?" + qs + "&q=deep-catalog-term",
  );
  assert.deepEqual(
    found.media.map((x) => x.id),
    [id(size)],
  );
  const commentIds = [randomUUID(), randomUUID()],
    socialPost = id(130);
  for (const cid of commentIds)
    sql(`insert into posts_comments(id,post_id,user_id,body) values('${cid}','${socialPost}','${other}','Fixture reply');
    insert into notifications(user_id,actor_id,event_type,category,title,body,source_type,source_id) values('${viewer}','${other}','pulse.post_comment','social','fixture','fixture','comment','${cid}')`);
  sql(`insert into tags(source_type,source_id,tagger_id,tagged_user_id) values('post','${socialPost}','${author}','${viewer}');
    insert into notifications(user_id,actor_id,event_type,category,title,body,source_type,source_id) values('${viewer}','${author}','pulse.user_tagged','social','fixture','fixture','post','${socialPost}');`);
  const activity = async () =>
    (await call("first", "/roam/activity")).items.filter(
      (n) => n.object === socialPost,
    );
  assert.deepEqual((await activity()).map((n) => n.topic).sort(), [
    "mention",
    "reply",
    "reply",
  ]);
  const activityStart = await call("first", "/roam/activity?limit=1");
  assert.ok(activityStart.nextCursor);
  await call(
    "b",
    "/roam/activity?cursor=" + activityStart.nextCursor,
    null,
    400,
  );
  sql(
    `update notifications set created_at=now()+interval '1 day' where user_id='${viewer}' and source_id='${commentIds[1]}'`,
  );
  assert.equal((await activity()).length, 2);
  sql(`update notifications set created_at=now() where user_id='${viewer}' and source_id='${commentIds[1]}';
    insert into post_hides(user_id,post_id) values('${viewer}','${socialPost}')`);
  assert.deepEqual(await activity(), []);
  sql(
    `delete from post_hides where user_id='${viewer}' and post_id='${socialPost}';`,
  );
  sql(
    `update tags set suppressed=true where source_id='${socialPost}';update posts_comments set deleted_at=now() where id='${commentIds[1]}'`,
  );
  assert.deepEqual(
    (await activity()).map((n) => n.topic),
    ["reply"],
  );
  sql(`update posts set visibility='private' where id='${socialPost}'`);
  assert.deepEqual(await activity(), []);
  log("Activity reauthorized replies, suppressed tags and private posts", {
    initial: 3,
    afterSourceWithdrawal: 0,
  });
  // Use a separate inbox and a public source so the preceding small-inbox
  // checks and the remaining engagement fixtures stay independent.
  const inbox = f.users.outsider,
    parentPost = id(131);
  const notice = (n) =>
    "da020000-0000-4000-8000-" + String(n).padStart(12, "0");
  sql(`insert into posts_comments(id,post_id,user_id,body)
    select ('da010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${parentPost}','${other}','Activity paging fixture' from generate_series(1,1101) n;
    insert into notifications(id,user_id,actor_id,event_type,category,title,body,source_type,source_id,created_at,dismissed_at)
    select ('da020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${inbox}','${other}','pulse.post_comment','social','fixture','fixture','comment',
    'da010000-0000-4000-8000-'||lpad(n::text,12,'0'),now()-interval '1 minute',case when n=1101 then now() end from generate_series(1,1101) n;`);
  const activityRoute = "/roam/activity?limit=50",
    start = await call("outsider", activityRoute);
  const snapshot = start.nextCursor.split(".")[1],
    seen = start.items.map((row) => row.id);
  const activeBefore = sql(
    `select count(*) from roam_watch_slates where id='${snapshot}'`,
  );
  assert.equal(activeBefore, "1");
  assert.ok(seen.includes(notice(1)) && !seen.includes(notice(55)));
  sql(`update notifications set dismissed_at=now() where id between '${notice(55)}' and '${notice(139)}';
      update notifications set dismissed_at=null where id='${notice(1101)}';`);
  await call("outsider", "/roam/activity?notice=" + notice(55), null, 404);
  assert.equal(
    (await call("outsider", "/roam/activity?notice=" + notice(54))).item.id,
    notice(54),
  );
  const continuationUrl = (cursor) => activityRoute + "&cursor=" + cursor;
  await call("b", continuationUrl(start.nextCursor), null, 400);
  const altered =
    start.nextCursor.slice(0, -1) +
    (start.nextCursor.endsWith("A") ? "B" : "A");
  await call("outsider", continuationUrl(altered), null, 400);
  let activityPages = 1,
    cursor = start.nextCursor;
  while (cursor) {
    assert.ok(activityPages < 30);
    const next = await call("outsider", continuationUrl(cursor));
    if (next.nextCursor) assert.equal(next.items.length, 50);
    seen.push(...next.items.map((row) => row.id));
    cursor = next.nextCursor;
    activityPages++;
  }
  const expectedActivity = Array.from({ length: 1100 }, (_, i) => i + 1)
    .filter((n) => n < 55 || n > 139)
    .map(notice);
  assert.deepEqual(
    seen.filter((x) => x.startsWith("da020000-")),
    expectedActivity,
  );
  assert.equal(new Set(seen).size, seen.length);
  // A later wave of withdrawals may exceed the maximum recheck work in one request.
  sql(
    `update notifications set dismissed_at=now() where id between '${notice(45)}' and '${notice(780)}'`,
  );
  const blank = await call("outsider", continuationUrl(start.nextCursor));
  assert.deepEqual(blank.items, []);
  assert.equal(
    Number(blank.nextCursor.split(".")[2]) -
      Number(start.nextCursor.split(".")[2]),
    256,
  );
  let sparse = blank;
  for (let i = 0; i < 4 && sparse.items.length === 0; i++)
    sparse = await call("outsider", continuationUrl(sparse.nextCursor));
  assert.equal(sparse.items[0].id, notice(781));
  sql(`update roam_watch_slates set expires_at=now() where id='${snapshot}';
    insert into roam_watch_slates(viewer,scope,ids,expires_at) select '${inbox}','{"fixture":"cleanup"}','{}',now()-interval '1 day' from generate_series(1,513);`);
  await call("outsider", continuationUrl(start.nextCursor), null, 400);
  assert.equal(sql("select public.roam_purge_expired_slates()"), "512");
  const activeSnapshot = await call("outsider", activityRoute);
  const { startRoamSlateRetention } = await src(
    "services/roam/SlateRetention.ts",
  );
  const stopRetention = startRoamSlateRetention();
  try {
    for (
      let i = 0;
      i < 50 &&
      sql("select count(*) from roam_watch_slates where expires_at<=now()") !==
        "0";
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      sql("select count(*) from roam_watch_slates where expires_at<=now()"),
      "0",
    );
  } finally {
    stopRetention();
  }
  assert.equal(
    sql(
      `select count(*) from roam_watch_slates where id='${activeSnapshot.nextCursor.split(".")[1]}'`,
    ),
    "1",
  );
  assert.equal(
    sql(
      `select count(*) from notifications where user_id='${inbox}' and id between '${notice(1)}' and '${notice(1101)}'`,
    ),
    "1101",
  );
  log(
    "Activity catalog, live withdrawals, signed cursors and scheduled snapshot cleanup",
    {
      frozen: 1100,
      withdrawn: 85,
      retained: expectedActivity.length,
      pages: activityPages,
      newlyEligibleExcluded: true,
      maxCandidatesPerRequest: 256,
      firstAfterLongWithdrawal: sparse.items[0].id,
      cleanupBatch: 512,
      historyPreserved: 1101,
    },
  );
  const pageQuery = "/media/search?" + qs + "&q=paged-caption&limit=1";
  sql(
    `update posts set content='paged-caption' where id in ('${id(10)}','${id(20)}','${id(30)}')`,
  );
  const searchFirst = await call("first", pageQuery);
  assert.deepEqual(
    searchFirst.media.map((m) => m.id),
    [id(10)],
  );
  assert.ok(searchFirst.nextCursor);
  const continuation = pageQuery + "&cursor=" + searchFirst.nextCursor;
  await call("b", continuation, null, 400);
  await call(
    "first",
    continuation.replace("paged-caption", "another-term"),
    null,
    400,
  );
  sql(
    `update posts set content='no longer matches' where id='${id(20)}';update posts set content='paged-caption' where id='${id(25)}'`,
  );
  const searchNext = await call("first", continuation);
  assert.deepEqual(
    searchNext.media.map((m) => m.id),
    [id(30)],
  );
  assert.equal(searchNext.nextCursor, null);
  const forYou = makeRoute("mode=fullscreen&feedType=for_you");
  const ranked = await call("first", forYou);
  const slate = ranked.nextCursor.split(".")[1];
  const frozenIds = JSON.parse(
    sql(`select to_json(ids) from roam_watch_slates where id='${slate}'`),
  );
  assert.ok(frozenIds.length > 1000);
  assert.ok(frozenIds.includes(id(size)));
  assert.ok(!frozenIds.includes(wrapper));
  const map = await call("first", "/media/map?" + qs);
  const place = await call("first", "/media/places/" + f.place);
  const timeline = await call("first", "/media/timeline?placeId=" + f.place);
  for (const body of [map, place, timeline]) {
    assert.ok(!JSON.stringify(body).includes(wrapper));
    assert.ok(!JSON.stringify(body).includes(id(size - 1)));
  }
  assert.ok(map.totalPerspectives >= 1000);
  const nearbyPlace = randomUUID(),
    nearby = makeRoute("mode=grid&filter=nearby&lat=10&lng=20");
  sql(`insert into places(id,name,normalized_name,latitude,longitude) values('${nearbyPlace}','Public fixture landmark','public-fixture-landmark',10,20);
    update posts set canonical_place_id='${nearbyPlace}',location_lat=-35,location_lng=-120 where id in ('${id(7)}','${id(8)}');
    update posts set location_privacy_mode='hidden' where id='${id(8)}';
    update posts set location_lat=10,location_lng=20 where id='${id(9)}' `);
  assert.deepEqual(
    (await call("first", nearby)).items.map((row) => row.id),
    [id(7)],
  );
  await call("first", makeRoute("mode=grid&filter=nearby"), null, 400);
  const saved = makeRoute("mode=grid&filter=saved").replace(
    "limit=50",
    "limit=1",
  );
  sql(
    `insert into post_saves(user_id,post_id) values('${viewer}','${id(7)}'),('${viewer}','${id(8)}');`,
  );
  const savedPage = await call("first", saved);
  assert.equal(savedPage.items[0].id, id(7));
  sql(
    `delete from post_saves where user_id='${viewer}' and post_id='${id(8)}'`,
  );
  assert.deepEqual(
    (await call("first", saved + "&cursor=" + savedPage.nextCursor)).items,
    [],
  );
  const trip = randomUUID(),
    tripRoute = makeRoute("mode=fullscreen&feedType=following");
  sql(`insert into trips(id,owner_id,title,destination_city) values('${trip}','${author}','Catalog membership','Catalog City');
    insert into trip_members(trip_id,user_id,role,status) values('${trip}','${viewer}','member','invited');
    update posts set visibility='trip_only',trip_id='${trip}',published_at=now() where id='${id(88)}'`);
  const memberships = await src("lib/mediaEligibility.ts");
  sql(`insert into trips(id,owner_id,title,destination_city) select ('d0070000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${author}','Catalog membership fixture','Fixture city'
      from generate_series(1,1010) n;
    insert into trip_members(trip_id,user_id,role,status) select id,'${viewer}','member','accepted' from trips where id::text like 'd0070000%'`);
  const tripSet = await memberships.loadViewerTripIds(client, viewer);
  assert.equal(
    [...tripSet].filter((id) => id.startsWith("d0070000")).length,
    1010,
  );
  assert.ok(!tripSet.has(trip));
  // Public publication of this independent clip does not reveal the private
  // itinerary it belongs to. Check the trip selector as well as the media row.
  sql(
    `update posts set trip_id='${trip}',content='scope fixture' where id='${id(89)}'`,
  );
  const scopedTrip =
    "/media/search?q=scope%20fixture&scope=trip&tripId=" + trip;
  const tripMedia = async () =>
    (await call("first", scopedTrip)).media.map((m) => m.id);
  assert.deepEqual(await tripMedia(), []);
  const hasTrip = async () =>
    (await call("first", tripRoute)).items.some((row) => row.id === id(88));
  assert.equal(await hasTrip(), false);
  sql(
    `update trip_members set status='accepted' where trip_id='${trip}' and user_id='${viewer}'`,
  );
  assert.equal(await hasTrip(), true);
  assert.deepEqual(await tripMedia(), [id(89)]);
  sql(`update trip_members set permissions='{"access":"retained_record_only"}'
       where trip_id='${trip}' and user_id='${viewer}'`);
  assert.equal(await hasTrip(),false);
  assert.deepEqual(await tripMedia(),[]);
  const retainedTrip = await call("first","/media/experiences/"+trip);
  assert.equal(retainedTrip.title,null);
  assert.equal(retainedTrip.available,false);
  sql(`update trip_members set permissions=null where trip_id='${trip}' and user_id='${viewer}'`);
  assert.deepEqual(await tripMedia(),[id(89)]);
  sql(
    `update trip_members set status='left' where trip_id='${trip}' and user_id='${viewer}'`,
  );
  assert.equal(await hasTrip(), false);
  assert.deepEqual(await tripMedia(), []);
  const withdrawnTrip = await call("first", "/media/experiences/" + trip);
  assert.equal(withdrawnTrip.available, false);
  assert.equal(withdrawnTrip.title, null);
  assert.equal(withdrawnTrip.perspectiveCount, 0);
  assert.ok(
    (await call("first", "/media/search?q=scope%20fixture")).media.some(
      (m) => m.id === id(89),
    ),
  );
  log("Nearby disclosure, saved withdrawal and trip membership", {
    nearby: 1,
    withdrawnSaves: 1,
    tripStates: ["invited", "accepted", "retained_record_only", "restored", "left"],
  });
  const gemId = (n) => "d0020000-0000-4000-8000-" + String(n).padStart(12, "0");
  sql(`insert into feature_flags(flag,enabled) values('MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED',true) on conflict(flag) do update set enabled=true;
    insert into hidden_gems(id,name,city,category,status,submitted_by,canonical_place_id,sensitivity_level,created_at)
    select ('d0020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Catalog gem '||n,'Fixture gems','art','active','${author}','${nearbyPlace}',
      case when n<=75 then 'protected'::hidden_gem_sensitivity else 'public'::hidden_gem_sensitivity end, now()-n*interval '1 minute' from generate_series(1,302) n;`);
  const gems =
    "/media/gems-feed?areaMode=this_city&city=Fixture%20gems&limit=50";
  let gemPage = await call("first", gems);
  const gemIds = gemPage.items.map((row) => row.id);
  assert.deepEqual(
    gemIds,
    Array.from({ length: 50 }, (_, i) => gemId(i + 76)),
  );
  sql(
    `update hidden_gems set sensitivity_level='protected' where id='${gemId(128)}';update hidden_gems set sensitivity_level='public' where id='${gemId(5)}'`,
  );
  await call("b", gems + "&cursor=" + gemPage.nextCursor, null, 400);
  await call(
    "first",
    gems.replace("Fixture%20gems", "Elsewhere") +
      "&cursor=" +
      gemPage.nextCursor,
    null,
    400,
  );
  while (gemPage.nextCursor) {
    gemPage = await call("first", gems + "&cursor=" + gemPage.nextCursor);
    gemIds.push(...gemPage.items.map((row) => row.id));
  }
  assert.deepEqual(
    gemIds,
    Array.from({ length: 227 }, (_, i) => i + 76)
      .filter((n) => n !== 128)
      .map(gemId),
  );
  await call(
    "first",
    "/media/gems-feed?areaMode=my_trip&tripId=" + trip,
    null,
    403,
  );
  log(
    "Gems paging after a protected first window and mid-session withdrawals",
    { seeded: 302, distinct: new Set(gemIds).size },
  );
  const community = randomUUID(),
    groupRoute = "/roam/communities/" + community;
  sql(
    `insert into circles(id,owner_id,name,visibility) values('${community}','${author}','Catalog community','public');`,
  );
  const list = async (role) =>
    (await call(role, "/roam/communities")).communities.find(
      (c) => c.id === community,
    );
  assert.equal(await list("b"), undefined);
  await call("b", groupRoute, { action: "enable" }, 403);
  await call("prior", groupRoute, { action: "enable" });
  assert.equal((await list("b")).following, false);
  for (const n of [2, 5])
    await call("prior", groupRoute, { action: "attach", post: id(n) });
  await call("prior", groupRoute, { action: "attach", post: id(55) }, 404);
  await call("prior", groupRoute, { action: "attach", post: parent }, 404);
  await call("b", groupRoute, { action: "follow" });
  assert.equal((await list("b")).following, true);
  const communityFeeds = [
    "mode=fullscreen&feedType=following",
    "mode=grid&filter=following",
  ]
    .map((mode) => makeRoute(mode).replace("limit=50", "limit=1"))
    .concat("/wall?mode=following&limit=1");
  const starts = [];
  for (const route of communityFeeds) {
    const first = await call("b", route);
    assert.equal(
      first.items[0]?.id ?? first.items[0]?.canonicalObjectId,
      id(2),
    );
    assert.ok(first.nextCursor);
    starts.push(first.nextCursor);
  }
  await call("b", groupRoute, { action: "unfollow" });
  for (const [i, route] of communityFeeds.entries())
    assert.deepEqual(
      (await call("b", route + "&cursor=" + starts[i])).items,
      [],
    );
  await call("b", groupRoute, { action: "follow" });
  sql(`update circles set visibility='private' where id='${community}'`);
  assert.equal(await list("b"), undefined);
  assert.deepEqual((await call("b", communityFeeds[0])).items, []);
  sql(`update circles set visibility='public' where id='${community}'`);
  assert.equal(await list("b"), undefined);
  log("Public community subscriptions, post ownership and withdrawal", {
    feeds: 3,
    publishedPosts: 2,
    privateCircleWithdrawn: true,
  });
  // Even the publisher's management screen rechecks the current parent of a share.
  sql(
    `update posts set published_at=now()+interval '1 day',visibility='public' where id='${parent}'`,
  );
  assert.deepEqual(await load(), []);
  await call("prior", groupRoute, { action: "enable" });
  await call("prior", groupRoute, { action: "attach", post: wrapper }, 404);
  const picker = await call("prior", groupRoute + "/posts?after=" + id(79));
  assert.ok(!picker.sources.some((p) => p.id === wrapper || p.id === parent));
  sql(
    `update posts set visibility='private',published_at=now()-interval '2 days' where id='${parent}'`,
  );
  const rankedHome = "/wall?mode=for_you&limit=40";
  const firstHome = await call("first", rankedHome);
  assert.ok(firstHome.nextCursor);
  assert.ok(firstHome.resumeCursor);
  const resumedHome = await call(
    "first",
    rankedHome + "&cursor=" + firstHome.resumeCursor,
  );
  assert.deepEqual(
    resumedHome.items.map((p) => p.canonicalObjectId),
    firstHome.items.map((p) => p.canonicalObjectId),
  );
  const homeSession = firstHome.nextCursor.split(".")[1];
  const homeIds = JSON.parse(
    sql(`select to_json(ids) from roam_watch_slates where id='${homeSession}'`),
  );
  assert.ok(homeIds.length > 1000);
  assert.deepEqual(
    firstHome.items.map((p) => p.canonicalObjectId),
    homeIds.slice(0, 40),
  );
  const revokedHome = homeIds[43];
  sql(`update posts set visibility='private' where id='${revokedHome}'`);
  const expectedHome = homeIds.filter((key) => key !== revokedHome);
  await call("b", rankedHome + "&cursor=" + firstHome.nextCursor, null, 400);
  await call(
    "first",
    rankedHome.replace("for_you", "following") +
      "&cursor=" +
      firstHome.nextCursor,
    null,
    400,
  );
  const allHome = [...firstHome.items];
  let homeCursor = firstHome.nextCursor,
    homePages = 1;
  while (homeCursor) {
    const page = await call("first", rankedHome + "&cursor=" + homeCursor);
    allHome.push(...page.items);
    homeCursor = page.nextCursor;
    assert.ok(++homePages < 40);
  }
  assert.deepEqual(
    allHome.map((p) => p.canonicalObjectId),
    expectedHome,
  );
  assert.ok(
    allHome.every(
      (p) =>
        p.ranking.session === homeSession &&
        homeIds[p.ranking.rank] === p.canonicalObjectId,
    ),
  );
  sql(`update posts set visibility='public' where id='${revokedHome}'`);
  log(
    "Ranked Home retained session positions and withdrew a post on a later page",
    {
      frozen: homeIds.length,
      served: allHome.length,
      pages: homePages,
    },
  );
  // The member owns the share, but another author controls its required source.
  const ownCopy = id(1008),
    required = id(55),
    oldDraft = id(1109);
  sql(`insert into post_destination_references(id,owner_id,post_id,profile_post_id,operation_id,intent_hash)
    values('${ownCopy}','${author}','${required}','${ownCopy}','${randomUUID()}','library-fixture');
    update posts set post_reference_id=id,post_status='draft' where id='${ownCopy}';
    update posts set post_status='draft' where id='${oldDraft}';`);
  const library = async () => (await call("prior", "/media/me")).buckets;
  const drafts = (buckets) =>
    buckets
      .find((bucket) => bucket.key === "drafts")
      .media.map((row) => row.id);
  const beforeLibrary = await library();
  assert.ok(
    beforeLibrary.find((bucket) => bucket.key === "posts").count > 1000,
  );
  assert.ok(drafts(beforeLibrary).includes(ownCopy));
  assert.ok(drafts(beforeLibrary).includes(oldDraft));
  sql(`update posts set visibility='private' where id='${required}'`);
  const afterLibrary = await library();
  assert.ok(!drafts(afterLibrary).includes(ownCopy));
  assert.ok(drafts(afterLibrary).includes(oldDraft));
  assert.ok(!JSON.stringify(await call("b", "/media/me")).includes(oldDraft));
  const people = await call("first", "/media/people");
  assert.ok(people.totalPerspectives > 1000);
  sql(`insert into tags(tagger_id,tagged_user_id,source_type,source_id,status)
    select '${author}','${viewer}','post',id::text,'approved' from posts where id between '${id(400)}' and '${id(651)}' on conflict do nothing;`);
  const tagCount = async () =>
    (await call("first", "/media/me")).buckets.find((b) => b.key === "tagged")
      .count;
  const visibleTags = await tagCount();
  assert.ok(visibleTags >= 252);
  sql(
    `update tags set suppressed=true where tagged_user_id='${viewer}' and source_id='${id(650)}'`,
  );
  assert.equal(await tagCount(), visibleTags - 1);
  sql(
    `insert into tags(tagger_id,tagged_user_id,source_type,source_id,status) values('${other}','${viewer}','post','${id(661)}','approved')`,
  );
  assert.equal(await tagCount(), visibleTags);
  sql(
    `insert into user_mutes(muter_id,muted_id) values('${viewer}','${other}') on conflict do nothing`,
  );
  assert.equal(await tagCount(), visibleTags - 1);
  sql(
    `delete from user_mutes where muter_id='${viewer}' and muted_id='${other}'`,
  );
  log(
    "Owner library, private source withdrawal and People across the full catalog",
    {
      published: beforeLibrary.find((bucket) => bucket.key === "posts").count,
      independentOldDraft: true,
      withdrawnCopy: true,
      people: people.totalPerspectives,
      visibleTags,
    },
  );

  const projection = await src("lib/media/mediaProjection.ts");
  const placeClock = 1800001000;
  const placeFacts = [
    [20, 60],
    [20, 70],
    [30, 50],
    [null, 95],
    [1001, 90],
    [0, 10],
    [30, 50],
  ].map(([observed, released], index) => ({
    id: id(index + 1),
    author,
    released: placeClock - 1000 + released,
    observed: observed == null ? null : placeClock - 1000 + observed,
  }));
  const iso = (second) => new Date(second * 1000).toISOString();
  const order = placeFacts
    .map((fact) =>
      projection.toMediaProjection(
        {
          id: fact.id,
          created_at: iso(fact.released),
          published_at: iso(fact.released),
          canonical_media: [
            {
              id: fact.id,
              media_type: "image",
              public_url: "https://fixture.invalid/p.jpg",
              processing_status: "ready",
              moderation_status: "approved",
              captured_at: fact.observed == null ? null : iso(fact.observed),
            },
          ],
        },
        placeClock * 1000,
      ),
    )
    .sort(projection.comparePlaceObservations);
  for (const item of order) {
    const fact = placeFacts.find((f) => f.id === item.id);
    assert.equal(
      item.observedAt,
      fact.observed != null && fact.observed <= placeClock
        ? iso(fact.observed)
        : null,
    );
    assert.equal(item.publishedAt, iso(fact.released));
  }
  writeFileSync(
    join(dirname(process.env.ROAM_TRACE), "place-comparison.json"),
    JSON.stringify({
      viewer,
      now: placeClock,
      facts: placeFacts,
      ids: order.map((row) => row.id),
    }),
  );
  const publisher = f.users.manager,
    subscriber = f.users.b;
  sql(`insert into user_follows(follower_id,following_id) values('${subscriber}','${publisher}') on conflict do nothing;
    insert into posts(id,author_id,content,visibility,created_at,published_at)
    select ('d0020000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'${publisher}','Ranked reference fixture','public',now()-interval '1 hour',now()-interval '1 hour'
    from generate_series(1,8) i;
    insert into roam_feed_facts(viewer,post_id,source_revision,starts_at,expires_at,interest,value,affinity,destination,freshness,hide)
    select '${subscriber}',p.id,p.updated_at,now()-interval '1 hour',now()+interval '1 day',
      mod(right(p.id::text,2)::integer,4)/3.0,.4,.7,.5,.2,.1 from posts p where p.id::text like 'd0020000-%'`);
  const factsResult = await client.rpc("roam_current_feed_facts", {
    actor: subscriber,
    ids: Array.from(
      { length: 8 },
      (_, i) => "d0020000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
    ),
  });
  assert.ifError(factsResult.error);
  assert.equal(factsResult.data.length, 8);
  const ordinaryHome = await call("b", rankedHome);
  const rankedPosts = ordinaryHome.items.filter(
    (p) =>
      p.objectType !== "shared_moment" &&
      p.objectType !== "contextual_opportunity",
  );
  assert.deepEqual(
    new Set(rankedPosts.map((p) => p.canonicalObjectId)),
    new Set(factsResult.data.map((row) => row.key)),
  );
  writeFileSync(
    join(dirname(process.env.ROAM_TRACE), "home-ranking-comparison.json"),
    JSON.stringify({
      facts: factsResult.data,
      ids: rankedPosts.map((p) => p.canonicalObjectId),
    }),
  );
  if (process.env.ROAM_DISCOVERY_DEVICE === "1") {
    const { exerciseDiscoveryDevice } = await import(
      "./exercise_discovery_device.mjs"
    );
    await exerciseDiscoveryDevice({ sql, call, log });
  }
  log("Large catalog ranked Watch, deep search, Map, place and timeline", {
    watchSlate: frozenIds.length,
    search: found.media.length,
    mapPerspectives: map.totalPerspectives,
  });
}
