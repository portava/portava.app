/**
 * Erasing a person who decided a join request or attendance
 * (4418_event_manager_erasure.sql, on top of 4358), in a throwaway clone.
 * The control runs the same erasures on 4358 alone and must see them refused.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";

const file = (path: string) => readFileSync(new URL(`../../${path}.sql`, import.meta.url), "utf8");
const LAYER = file("migrations/4418_event_manager_erasure"), UNDO = file("../../../db/rollback/2026-12-24-4418-event-manager-erasure-rollback");
const CATALOG = `SELECT jsonb_build_object(
  'function',(SELECT jsonb_build_array(md5(prosrc),prosecdef,proconfig,proacl::text,proowner) FROM pg_proc WHERE oid='public.event_guard_manager_decision()'::regprocedure),
  'triggers',(SELECT jsonb_agg(pg_get_triggerdef(oid)||tgenabled::text ORDER BY tgname) FROM pg_trigger WHERE tgfoid='public.event_guard_manager_decision()'::regprocedure)) v`;

describe("erasing an event manager keeps the decisions and removes the name", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await bookingOwnerWorld("event_erasure"); await w.root.all(UNDO); }); // 4358 alone, as it was before 4418
  after(async () => { await w?.close(); });

  const person = async (label: string) => seedUser(label); // in this world's clone
  /** Decisions by `actor` on an event of `host`: one approval, one denial, one confirmation, one no-show. */
  async function decided(host: string, actor: string) {
    const guests = await Promise.all(["one", "two"].map(person));
    const event = await w.root.one<string>("INSERT INTO public.events(host_id,title,state,max_attendees) VALUES ($1,'Erasure rehearsal','open',9) RETURNING id", [host]);
    if (actor !== host) await w.root.all("INSERT INTO public.event_roles(event_id,user_id,role) VALUES ($1,$2,'moderator')", [event, actor]);
    const api = await w.session();
    for (const g of guests) {
      await w.root.all("INSERT INTO public.event_join_requests(event_id,user_id,status) VALUES ($1,$2,'pending')", [event, g]);
      await api.rpc("event_manage_rsvp", { p_event_id: event, p_actor_id: actor, p_user_id: g, p_action: "status", p_status: "going" });
    }
    await w.root.all("UPDATE public.events SET state='started' WHERE id=$1", [event]);
    await api.all("UPDATE public.event_join_requests SET status='approved',reviewed_by=$2,reviewed_at=now() WHERE event_id=$1 AND user_id=$3", [event, actor, guests[0]]);
    await api.all("UPDATE public.event_join_requests SET status='denied',reviewed_by=$2,reviewed_at=now() WHERE event_id=$1 AND user_id=$3", [event, actor, guests[1]]);
    await api.all("INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) VALUES ($1,$2,$3,clock_timestamp())", [event, guests[0], actor]);
    await api.all("INSERT INTO public.event_attendee_states(event_id,user_id,no_show_by,no_show_at) VALUES ($1,$2,$3,clock_timestamp())", [event, guests[1], actor]);
    // One row naming the same person twice: two foreign keys, two updates.
    await api.all("UPDATE public.event_attendee_states SET no_show_by=$2,no_show_at=clock_timestamp() WHERE event_id=$1 AND user_id=$3", [event, actor, guests[0]]);
    return { event, guests, api };
  }
  const history = (event: string) => w.root.all(`
    SELECT 'request' kind,user_id::text,to_jsonb(r)-'reviewed_by' kept,reviewed_by::text actor,NULL::text AS "second" FROM public.event_join_requests r WHERE event_id=$1
    UNION ALL SELECT 'attendance',user_id::text,to_jsonb(a)-'confirmed_by'-'no_show_by',confirmed_by::text,no_show_by::text FROM public.event_attendee_states a WHERE event_id=$1
    ORDER BY 1,2`, [event]);
  const erase = (id: string) => w.root.all("DELETE FROM auth.users WHERE id=$1", [id]);
  const exists = (id: string) => w.root.one<boolean>("SELECT EXISTS(SELECT FROM public.profiles WHERE id=$1)", [id]);
  const kept = (h: any[]) => h.map(({ kind, user_id, kept: k }) => ({ kind, user_id, kept: k }));

  it("CONTROL: on 4358 alone the erasure is refused and rolls back", async () => {
    const host = await person("host"), moderator = await person("moderator");
    const { event } = await decided(host, moderator), before = await history(event);
    await assert.rejects(erase(moderator), /Attendance authority changed/);
    assert.equal(await exists(moderator), true);
    assert.deepEqual(await history(event), before);
  });

  it("installs once, changes only the function body, and refuses an unknown body", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.notEqual(next.function[0], prior.function[0]);
    assert.deepEqual(next.function.slice(1), prior.function.slice(1));
    assert.deepEqual(next.triggers, prior.triggers);
    await assert.rejects(w.root.all(LAYER), /not the 4358 body/);
    await w.root.all("ROLLBACK");
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  it("erases a moderator: decisions and times stay, every name is gone", async () => {
    const host = await person("host"), moderator = await person("moderator");
    const { event } = await decided(host, moderator), before = await history(event);
    assert.ok(before.every((h: any) => h.actor === moderator || h.second === moderator));
    await erase(moderator);
    const later = await history(event);
    assert.equal(await exists(moderator), false);
    assert.equal(later.length, 4);
    assert.deepEqual(kept(later), kept(before));
    assert.ok(later.every((h: any) => h.actor === null && h.second === null), JSON.stringify(later));
  });

  it("leaves another manager's decisions on the same event untouched", async () => {
    const host = await person("host"), moderator = await person("moderator");
    const { event, api } = await decided(host, moderator), other = await person("other");
    await w.root.all("INSERT INTO public.event_join_requests(event_id,user_id,status) VALUES ($1,$2,'pending')", [event, other]);
    await api.all("UPDATE public.event_join_requests SET status='approved',reviewed_by=$2,reviewed_at=now() WHERE event_id=$1 AND user_id=$3", [event, host, other]);
    const mine = async () => (await history(event)).filter((h: any) => h.user_id === other);
    const before = await mine();
    await erase(moderator);
    assert.deepEqual(await mine(), before);
  });

  it("erases a host who decided on their own event", async () => {
    const host = await person("host");
    await decided(host, host);
    await erase(host);
    assert.equal(await exists(host), false);
  });

  it("still refuses to clear a name, or to decide without one, while the person exists", async () => {
    const host = await person("host"), moderator = await person("moderator");
    const { event, guests, api } = await decided(host, moderator), before = await history(event);
    for (const [sql, args] of [
      ["UPDATE public.event_join_requests SET reviewed_by=NULL WHERE event_id=$1", [event]],
      ["UPDATE public.event_join_requests SET reviewed_by=NULL,status='approved' WHERE event_id=$1 AND user_id=$2", [event, guests[1]]],
      ["UPDATE public.event_attendee_states SET confirmed_by=NULL WHERE event_id=$1 AND user_id=$2", [event, guests[0]]],
      ["UPDATE public.event_attendee_states SET no_show_by=NULL WHERE event_id=$1", [event]],
      ["UPDATE public.event_attendee_states SET no_show_by=NULL,no_show_at=clock_timestamp() WHERE event_id=$1", [event]],
    ] as Array<[string, unknown[]]>) await assert.rejects(api.all(sql, args), /Attendance authority changed/, sql);
    assert.deepEqual(await history(event), before);
  });

  it("after an erasure the decision still cannot be changed by nobody, and a current manager can change it", async () => {
    const host = await person("host"), moderator = await person("moderator");
    const { event, guests, api } = await decided(host, moderator);
    await erase(moderator);
    await assert.rejects(api.all("UPDATE public.event_join_requests SET status='approved' WHERE event_id=$1 AND user_id=$2", [event, guests[1]]), /Attendance authority changed/);
    await assert.rejects(api.all("UPDATE public.event_attendee_states SET no_show_at=clock_timestamp() WHERE event_id=$1 AND user_id=$2", [event, guests[1]]), /Attendance authority changed/);
    await api.all("UPDATE public.event_join_requests SET status='approved',reviewed_by=$3,reviewed_at=now() WHERE event_id=$1 AND user_id=$2", [event, guests[1], host]);
    assert.equal(await w.root.one("SELECT reviewed_by::text FROM public.event_join_requests WHERE event_id=$1 AND user_id=$2", [event, guests[1]]), host);
  });

  it("rolls back to the exact 4358 body, refuses a second rollback, and installs again", async () => {
    const next = await w.root.one<any>(CATALOG);
    await w.root.all(UNDO);
    assert.equal(await w.root.one("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.event_guard_manager_decision()'::regprocedure"),
      /IS DISTINCT FROM '([0-9a-f]{32})'/.exec(LAYER)![1]);
    await assert.rejects(w.root.all(UNDO), /not the erasure body/);
    await w.root.all("ROLLBACK");
    const host = await person("host"), moderator = await person("moderator");
    const { event } = await decided(host, moderator);
    await assert.rejects(erase(moderator), /Attendance authority changed/);
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(CATALOG), next);
    await erase(moderator);
    assert.equal((await history(event)).length, 4);
  });
});
