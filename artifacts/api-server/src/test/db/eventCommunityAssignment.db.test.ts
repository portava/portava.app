/**
 * 4461: only an administrator assigns a person to a local community for event signals (owner, 27 Dec 2026).
 *
 * In a throwaway clone with real sessions as service_role. The suite takes 4461 off first if the database has it, so that the
 * control sees what was possible before. People, events and communities are synthetic: which communities exist is not decided.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bare, migration, rollback } from "./proposalFixtures.ts";

const LAYER = migration(4461), UNDO = rollback(4461), FILE = "4461_event_community_assignment.sql";
const FUNCTION = "public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text)";
const REASON = "Lives here, checked by phone";

describe("4461: assigning a person to a local community", { skip: !HAVE_DB }, () => {
  let w: World, service: Awaited<ReturnType<World["session"]>>, admin = "", other = "", ann = "", ben = "";
  type Request = { p_actor: string | null; p_command: string | null; p_person: string | null; p_community: string | null; p_qualified: boolean | null; p_reason: string | null };
  const request = (over: Partial<Request> = {}): Request => ({ p_actor: admin, p_command: randomUUID(), p_person: ann, p_community: randomUUID(), p_qualified: true, p_reason: REASON, ...over });
  const assign = (r: Request, by = service) => by.rpc("assign_event_menu_community", r) as Promise<string>;
  const actors = () => w.root.all("SELECT viewer,qualified,community_id,assigned_at IS NOT NULL dated FROM public.event_menu_evidence_actors ORDER BY viewer");
  const lines = () => w.root.all("SELECT command_id,person,community_id,qualified,reason,assigned_by FROM public.event_menu_community_assignments ORDER BY recorded_at");
  const line = (r: Request) => ({ command_id: r.p_command, person: r.p_person, community_id: r.p_community, qualified: r.p_qualified, reason: REASON, assigned_by: r.p_actor });
  const acl = () => w.root.one<string>("SELECT relacl::text FROM pg_class WHERE oid='public.event_menu_evidence_actors'::regclass");
  const installed = () => w.root.one<boolean>("SELECT to_regclass('public.event_menu_community_assignments') IS NOT NULL OR to_regprocedure($1) IS NOT NULL", [FUNCTION]);
  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.script(sql), why); await w.root.all("ROLLBACK"); };
  /** A new person, who can be deleted without touching the others. */
  const person = async (label: string, role = "user") => { const id = seedUser(label); await w.root.all("UPDATE public.profiles SET role=$2 WHERE id=$1", [id, role]); return id; };

  before(async () => {
    w = await bookingOwnerWorld("community");
    if (await installed()) await w.script(UNDO);
    [admin, other, ann, ben] = [await person("admin", "admin"), await person("other", "admin"), await person("ann"), await person("ben")] as [string, string, string, string];
    service = await w.session("service_role", true);
  });
  after(async () => { await w?.close(); });
  beforeEach(async () => {
    await w.root.all("DELETE FROM public.event_menu_evidence_actors");
    if (await installed()) await w.root.all("DELETE FROM public.event_menu_community_assignments");
  });

  it("CONTROL: before it, any server code can put anybody into a community, and nothing is kept about it", async () => {
    await service.all("INSERT INTO public.event_menu_evidence_actors(viewer,qualified,community_id) VALUES ($1,true,gen_random_uuid())", [ann]);
    await service.all("UPDATE public.event_menu_evidence_actors SET qualified=false WHERE viewer=$1", [ann]);
    assert.equal((await actors()).length, 1);
    await assert.rejects(assign(request()), { code: "42883" });
  });

  it("installs once, refuses a second time without a change, comes off, and installs again", async () => {
    await w.root.all("INSERT INTO public.event_menu_evidence_actors(viewer,qualified) VALUES ($1,true)", [ben]);
    const before = await acl(), rows = await actors();
    await w.script(LAYER);
    assert.deepEqual(await actors(), rows, "who was assigned before stays");
    await refused(LAYER, /PRECONDITION FAILED \(4461\): .*already installed/);
    assert.equal(await installed(), true);
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,repeat('a',64),'ci') ON CONFLICT(filename) DO NOTHING", [FILE]);
    await w.script(UNDO);
    assert.deepEqual([await installed(), await acl(), await actors()], [false, before, rows], "as it was before");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [FILE]), 0, "its receipt goes with it");
    await refused(UNDO, /ROLLBACK REFUSED \(4461\): it is not installed/);
    await w.script(LAYER);
    assert.equal(await installed(), true);
  });

  it("does not install without the trigger of 4341, nor where somebody else could write", async () => {
    await w.script(UNDO);
    try {
      await refused(`BEGIN; ALTER TABLE public.event_menu_evidence_actors DISABLE TRIGGER event_menu_community; ${bare(LAYER)}`, /PRECONDITION FAILED \(4461\): the community column/);
      await refused(`BEGIN; GRANT UPDATE (qualified) ON public.event_menu_evidence_actors TO authenticated; ${bare(LAYER)}`, /POSTCONDITION FAILED \(4461\)/);
      await refused(`BEGIN; GRANT DELETE ON public.event_menu_evidence_actors TO service_role; ${bare(LAYER)}`, /POSTCONDITION FAILED \(4461\)/);
    } finally { await w.script(LAYER); }
  });

  it("nobody writes either table directly, and only the server may ask", async () => {
    for (const [sql, args] of [
      ["INSERT INTO public.event_menu_evidence_actors(viewer,qualified,community_id) VALUES ($1,true,gen_random_uuid())", [ann]],
      ["UPDATE public.event_menu_evidence_actors SET qualified=true WHERE viewer=$1", [ann]],
      ["DELETE FROM public.event_menu_evidence_actors WHERE viewer=$1", [ann]],
      ["INSERT INTO public.event_menu_community_assignments(command_id,person,community_id,qualified,reason,assigned_by) VALUES (gen_random_uuid(),$1,gen_random_uuid(),true,'not by the function',$1)", [ann]],
      ["UPDATE public.event_menu_community_assignments SET reason='another reason' WHERE person=$1", [ann]],
      ["DELETE FROM public.event_menu_community_assignments WHERE person=$1", [ann]],
    ] as const) await assert.rejects(service.all(sql, [...args]), { code: "42501" }, sql);
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await w.root.one("SELECT has_function_privilege($1,$2,'EXECUTE')", [role, FUNCTION]), false);
      for (const table of ["event_menu_evidence_actors", "event_menu_community_assignments"])
        assert.equal(await w.root.one("SELECT has_table_privilege($1,'public.'||$2,'SELECT,INSERT,UPDATE,DELETE')", [role, table]), false, `${role} ${table}`);
    }
    assert.deepEqual(await service.all("SELECT * FROM public.event_menu_evidence_actors"), [], "the lists still read it");
  });

  it("an administrator assigns somebody: one assignment and one line that says who, whom, where and why", async () => {
    const r = request({ p_reason: `  ${REASON} ` });
    assert.equal(await assign(r), "assigned");
    assert.deepEqual(await actors(), [{ viewer: ann, qualified: true, community_id: r.p_community, dated: true }]);
    assert.deepEqual(await lines(), [line(r)]);
  });

  it("nobody else can, whatever the server says about them", async () => {
    const left = await person("left", "admin"), suspended = await person("suspended", "admin"), served = await person("served", "admin");
    await w.root.all("UPDATE public.profiles SET account_status='deactivated' WHERE id=$1", [left]);
    await w.root.all("INSERT INTO public.user_account_states(user_id,state,expires_at) VALUES ($1,'suspended',NULL),($2,'suspended',now()-interval '1 day')", [suspended, served]);
    for (const p_actor of [ben, ann, left, suspended, randomUUID(), null]) assert.equal(await assign(request({ p_actor })), "forbidden", String(p_actor));
    assert.deepEqual([await actors(), await lines()], [[], []]);
    assert.equal(await assign(request({ p_actor: served })), "assigned", "a suspension that is over stops nobody");
  });

  it("somebody who was an administrator cannot repeat it either", async () => {
    const was = await person("was_admin", "admin"), r = request({ p_actor: was });
    assert.equal(await assign(r), "assigned");
    await w.root.all("UPDATE public.profiles SET role='user' WHERE id=$1", [was]);
    assert.equal(await assign(r), "forbidden");
    assert.equal((await lines()).length, 1);
  });

  it("nothing is guessed: whatever is missing is refused", async () => {
    for (const over of [{ p_command: null }, { p_person: null }, { p_community: null }, { p_qualified: null }, { p_reason: null }, { p_reason: "" }, { p_reason: "        " }, { p_reason: " why " }, { p_reason: "x".repeat(501) }])
      assert.equal(await assign(request(over)), "invalid", JSON.stringify(over).slice(0, 60));
    assert.deepEqual([await actors(), await lines()], [[], []]);
  });

  it("a person without an active account is not assigned", async () => {
    const gone = await person("closed");
    await w.root.all("UPDATE public.profiles SET account_status='deactivated' WHERE id=$1", [gone]);
    for (const p_person of [gone, randomUUID()]) assert.equal(await assign(request({ p_person })), "not_found");
    assert.deepEqual([await actors(), await lines()], [[], []]);
  });

  it("the same request twice counts once, and the same number with other content is refused", async () => {
    const r = request();
    assert.equal(await assign(r), "assigned");
    assert.equal(await assign(r), "replayed");
    const kept = [await actors(), await lines()];
    for (const over of [{ p_person: ben }, { p_community: randomUUID() }, { p_qualified: false }, { p_reason: "Another reason altogether" }, { p_actor: other }])
      assert.equal(await assign({ ...r, ...over }), "conflict", JSON.stringify(over));
    assert.deepEqual([await actors(), await lines()], kept);
  });

  it("nobody moves to another community, and the same one can be switched off and on, with a line each time", async () => {
    const r = request();
    assert.equal(await assign(r), "assigned");
    assert.equal(await assign(request()), "conflict");
    assert.deepEqual(await lines(), [line(r)]);
    const off = request({ p_actor: other, p_community: r.p_community, p_qualified: false }), on = request({ p_community: r.p_community });
    assert.deepEqual([await assign(off), await assign(on)], ["assigned", "assigned"]);
    assert.deepEqual(await lines(), [line(r), line(off), line(on)]);
    assert.deepEqual((await actors()).map((a) => [a.qualified, a.community_id]), [[true, r.p_community]]);
  });

  it("somebody who was entered before this, without a community, can get one", async () => {
    await w.root.all("INSERT INTO public.event_menu_evidence_actors(viewer,qualified) VALUES ($1,true)", [ann]);
    const r = request({ p_qualified: false });
    assert.equal(await assign(r), "assigned");
    assert.deepEqual(await actors(), [{ viewer: ann, qualified: false, community_id: r.p_community, dated: true }]);
  });

  it("when the line cannot be written there is no assignment", async () => {
    await w.root.all("ALTER TABLE public.event_menu_community_assignments ADD CONSTRAINT refuse_all CHECK (false) NOT VALID");
    try { await assert.rejects(assign(request()), { code: "23514" }); }
    finally { await w.root.all("ALTER TABLE public.event_menu_community_assignments DROP CONSTRAINT refuse_all"); }
    assert.deepEqual([await actors(), await lines()], [[], []]);
  });

  for (const [title, second, answers, count] of [
    ["the same request, sent twice", (r: Request) => r, ["assigned", "replayed"], 1],
    ["two administrators who want different communities", () => request({ p_actor: other }), ["assigned", "conflict"], 1],
  ] as const) it(`at the same moment: ${title}`, async () => {
    const one = await w.session(), two = await w.session(), r = request();
    const held = await w.hold("SELECT FROM public.profiles WHERE id=$1 FOR UPDATE", [ann]);
    try {
      const first = assign(r, one); await w.waitingOnLock(one.pid);
      const then = assign(second(r), two); await w.waitingTogether(one.pid, two.pid);
      await held.release();
      assert.deepEqual((await Promise.all([first, then])).sort(), [...answers]);
    } finally { await w.sweep(); }
    assert.equal((await actors()).length, 1);
    assert.equal((await lines()).length, count);
  });

  it("an administrator who loses the role at that moment assigns nobody", async () => {
    const leaving = await person("leaving", "admin"), one = await w.session();
    await w.root.all("BEGIN");
    await w.root.all("UPDATE public.profiles SET role='user' WHERE id=$1", [leaving]);
    const answer = assign(request({ p_actor: leaving }), one);
    await w.waitingOnLock(one.pid);
    await w.root.all("COMMIT");
    assert.equal(await answer, "forbidden");
    await w.sweep();
    assert.deepEqual([await actors(), await lines()], [[], []]);
  });

  it("the account of the administrator goes and the line stays without them; the account of the person takes both along", async () => {
    const boss = await person("boss", "admin"), cat = await person("cat"), r = request({ p_actor: boss, p_person: cat });
    assert.equal(await assign(r), "assigned");
    await w.root.all("DELETE FROM auth.users WHERE id=$1", [boss]);
    await w.root.all("DELETE FROM public.profiles WHERE id=$1", [boss]);
    assert.deepEqual(await lines(), [{ ...line(r), assigned_by: null }]);
    assert.equal(await assign({ ...r, p_actor: admin }), "conflict", "another administrator does not repeat it by accident");
    await w.root.all("DELETE FROM auth.users WHERE id=$1", [cat]);
    await w.root.all("DELETE FROM public.profiles WHERE id=$1", [cat]);
    assert.deepEqual([await actors(), await lines()], [[], []]);
  });

  it("an action counts for an event only on a list that was given out after the assignment, and only while it is switched on", async () => {
    const [event, place, community] = [randomUUID(), randomUUID(), randomUUID()], hostId = ben;
    await w.root.all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Square','square','Lisbon','active')", [place]);
    await w.root.all("INSERT INTO public.events(id,host_id,title,state,visibility,starts_at,ends_at) VALUES ($1,$2,'Walk','open','public',now()+interval '1 day',now()+interval '2 days')", [event, hostId]);
    await w.root.all(`INSERT INTO public.event_menu_source_terms(event_id,event_updated_at,place_id,revision,observed_s,until_s,safety,categories,requirements,quality_bp,exposures,successes,trend_bp,receipt,qualified_evidence)
      SELECT id,updated_at,$2,1,1,2,'PASS','{}','{}',0,0,0,0,'synthetic',true FROM public.events WHERE id=$1`, [event, place]);
    /** A list that was given to Ann, and which she saw and saved from. */
    const listed = async () => {
      await w.root.all(`WITH r AS (INSERT INTO public.event_menu_legacy_responses(viewer,device,session_id,surface,city,items,issued,expires,qualified_at_issue,source_bindings)
          SELECT $2,gen_random_uuid(),gen_random_uuid(),'pulse','Lisbon',ARRAY[e.id],clock_timestamp(),clock_timestamp()+interval '5 minutes',true,
            jsonb_build_object(e.id::text,jsonb_build_array(e.host_id,to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),e.visibility,'1'))
          FROM public.events e WHERE e.id=$1 RETURNING id,issued)
        INSERT INTO public.event_menu_legacy_actions(response,event,kind,occurred) SELECT r.id,$1,k,r.issued+interval '1 millisecond' FROM r,unnest(ARRAY['visible_impression','save']) k`, [event, ann]);
    };
    const counted = async () => (await service.all("SELECT exposures::int,successes::int FROM public.event_menu_qualified_signals(ARRAY[$1::uuid],floor(extract(epoch FROM clock_timestamp()))::bigint+1)", [event]))[0];
    await listed();
    assert.equal(await assign(request({ p_community: community })), "assigned");
    assert.deepEqual(await counted(), { exposures: 0, successes: 0 }, "a list from before does not count");
    await listed();
    assert.deepEqual(await counted(), { exposures: 1, successes: 1 });
    assert.equal(await assign(request({ p_community: community, p_qualified: false })), "assigned");
    assert.deepEqual(await counted(), { exposures: 0, successes: 0 }, "switched off");
  });

  it("the rollback refuses while there is a line, changes nothing, and gives the old rights back once there is none", async () => {
    const r = request();
    assert.equal(await assign(r), "assigned");
    await refused(UNDO, /ROLLBACK REFUSED \(4461\): there are assignments on record/);
    assert.deepEqual(await lines(), [line(r)]);
    await assert.rejects(service.all("UPDATE public.event_menu_evidence_actors SET qualified=false"), { code: "42501" });
    assert.equal(await assign(r), "replayed");
    // What its header offers instead.
    await w.root.all(`REVOKE EXECUTE ON FUNCTION ${FUNCTION} FROM service_role`);
    await assert.rejects(assign(request({ p_person: ben })), { code: "42501" });
    await w.root.all("DELETE FROM public.event_menu_community_assignments");
    await w.script(UNDO);
    assert.equal((await actors()).length, 1, "the assignment itself stays");
    await service.all("UPDATE public.event_menu_evidence_actors SET qualified=false WHERE viewer=$1", [ann]);
    await w.script(LAYER);
  });
});
