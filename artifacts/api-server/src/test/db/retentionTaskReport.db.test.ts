/**
 * 4509 on a real PostgreSQL: who counts as back on day 7 and day 28 with a completed task (retention upgrade R2).
 *
 * Every case stores its own past in one transaction, asks the function as the service role in a READ ONLY transaction, and is
 * rolled back. The fixtures are written with the triggers off, because those refuse a check-in outside its hours; the
 * corrections are made with the triggers on.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { HAVE_DB, exec, psql, scalar } from "./localDb.js";
import { RETENTION_OUTCOMES, publishRetentionReport, type RawRetentionReport, type RetentionHorizon } from "../../lib/retentionTaskReport.js";

const H = 3_600_000, ANCHOR = Date.parse("2025-03-20T12:00:00Z"); // D7 is 27 March; the clocks of Europe change on 30 March
const at = (ms: number) => new Date(ms).toISOString();
const D7 = ANCHOR + 168 * H, D28 = ANCHOR + 672 * H, CLOSED = at(ANCHOR + 1000 * H);
const q = (v: string | null) => (v === null ? "NULL" : `'${v}'`);

/** One made-up past. Every method adds rows to the script. */
class Past {
  sql: string[] = [];
  key = `t-${randomUUID().slice(0, 8)}`;
  constructor(share = 0.5, metric = "retention-tasks/v1") {
    this.add(`INSERT INTO public.notification_allowance_policies(version,windows,note) VALUES ('${this.key}','[{"hours":24,"limit":1}]','fixture')`,
      `INSERT INTO public.notification_allowance_trials(trial_key,protocol_version,metric_version,policy_version,treatment_share,target_assigned,status,approval_reference,baseline_reference,started_at)
         VALUES ('${this.key}','p1','${metric}','${this.key}',${share},1000,'stopped','fixture','fixture','2025-01-01')`);
  }
  add(...s: string[]): this { this.sql.push(...s); return this; }
  person(arm: "treatment" | "control" | null = "treatment", assigned = ANCHOR): string {
    const id = randomUUID();
    this.add(`INSERT INTO auth.users(id,email) VALUES ('${id}','${id}@local.test')`, `INSERT INTO public.profiles(id,handle,name) VALUES ('${id}','rt_${id.slice(0, 8)}','fixture') ON CONFLICT (id) DO NOTHING`);
    if (arm) this.add(`INSERT INTO public.notification_allowance_assignments(trial_key,recipient_id,arm,assigned_at,protocol_version,policy_version) VALUES ('${this.key}','${id}','${arm}','${at(assigned)}','p1','${this.key}')`);
    return id;
  }
  served(who: string, when: number, more: { outcome?: string; seen?: number; surface?: string } = {}): this {
    return this.add(`INSERT INTO public.rank_events(user_id,item_id,outcome,served_at,surface,first_visible_at) VALUES ('${who}','x','${more.outcome ?? "impression"}','${at(when)}','${more.surface ?? "discovery"}',${more.seen ? q(at(more.seen)) : "NULL"})`);
  }
  acted(who: string, when: number, outcome = "tap"): this {
    return this.add(`INSERT INTO public.rank_event_outcome_receipts(user_id,client_event_id,rank_event_id,item_id,surface,outcome,recorded_at) VALUES ('${who}','${randomUUID()}','${randomUUID()}','x','discovery','${outcome}','${at(when)}')`);
  }
  /** Somebody else uses the app on the days of both windows, so the visit record is alive. */
  alive(): this { const by = this.person(null); for (const d of [D7, D7 + 23 * H, D7 + 47 * H, D28, D28 + 23 * H]) this.served(by, d); return this; }
  event(starts = D7 + H, state = "completed"): string {
    const id = randomUUID();
    this.add(`INSERT INTO public.events(id,title,state,starts_at) VALUES ('${id}','fixture','${state}','${at(starts)}')`);
    return id;
  }
  attended(event: string, who: string, t: { in?: number; confirmed?: number; noShow?: number }): this {
    const v = (x?: number) => (x ? q(at(x)) : "NULL");
    return this.add(`INSERT INTO public.event_attendee_states(event_id,user_id,checked_in_at,confirmed_at,no_show_at) VALUES ('${event}','${who}',${v(t.in)},${v(t.confirmed)},${v(t.noShow)})`);
  }
  going(event: string, who: string, updated = ANCHOR): this { return this.add(`INSERT INTO public.event_rsvps(event_id,user_id,status,created_at,updated_at) VALUES ('${event}','${who}','going','${at(updated)}','${at(updated)}')`); }
  meetup(trip: string, who: string, status: string, checkedIn: number | null, arrivals: number[] = [], geofence: string | null = randomUUID()): this {
    for (const a of arrivals) this.add(`INSERT INTO public.plan_attendance_events(trip_id,user_id,event_type,created_at) VALUES ('${trip}','${who}','checked_in_successfully','${at(a)}')`);
    return this.add(`INSERT INTO public.plan_checkins(trip_id,user_id,geofence_id,status,checked_in_at) VALUES ('${trip}','${who}',${q(geofence)},'${status}',${checkedIn ? q(at(checkedIn)) : "NULL"})`);
  }
  gem(gem: string, who: string, when: number, more: { level?: string; suspicious?: boolean; metres?: number } = {}): this {
    return this.add(`INSERT INTO public.hidden_gem_visits(gem_id,user_id,distance_m,trust_level,is_suspicious,visited_at) VALUES ('${gem}','${who}',${more.metres ?? 20},'${more.level ?? "gps_verified"}',${more.suspicious ?? false},'${at(when)}')`);
  }
  booking(traveler: string, by: string, event: string, from: string, when: number, more: { status?: string; test?: boolean } = {}): string {
    const id = randomUUID();
    this.add(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status,is_test_booking) VALUES ('${id}','${randomUUID()}','${traveler}','2025-03-27',2,'x','x','${more.status ?? "completed"}',${more.test ?? false})`,
      `INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,created_at) VALUES ('${id}','${by}','${event}','${from}','completed','${at(when)}')`);
    return id;
  }
  raw(opts: { asOf?: string; then?: string; settings?: string; cohort?: string; anchor?: string } = {}): RawRetentionReport {
    const ask = `SELECT public.retention_task_report('${opts.cohort ?? `trial:${this.key}`}',${q(opts.anchor ?? null)},'${opts.asOf ?? CLOSED}');`;
    const out = exec(`BEGIN; SET LOCAL session_replication_role = replica; ${this.sql.join(";\n")}; SET LOCAL session_replication_role = origin;
      ${opts.then ?? ""} ${opts.settings ?? ""} SET LOCAL ROLE service_role; SET TRANSACTION READ ONLY; ${ask} ROLLBACK;`);
    return JSON.parse(out.at(-1)!);
  }
  d7(opts: Parameters<Past["raw"]>[0] = {}, arm = "treatment") { return this.raw(opts).arms[arm]!.horizons.d7; }
}
const only = (r: { outcomes: Record<string, number> }) => Object.fromEntries(Object.entries(r.outcomes).filter(([, n]) => n > 0));

describe("4509: a return with a completed task", { skip: !HAVE_DB && "LOCAL_DB_URL not set" }, () => {
  it("only the service role may ask, and the function can only read", () => {
    for (const [role, may] of [["anon", "f"], ["authenticated", "f"], ["service_role", "t"]] as const) assert.equal(scalar(`SELECT has_function_privilege('${role}','public.retention_task_report(text,timestamptz,timestamptz)','EXECUTE')`), may, role);
    assert.equal(scalar("SELECT provolatile::text || prosecdef::text FROM pg_proc WHERE proname='retention_task_report'"), "sfalse");
  });

  it("windows: the first moment is in, the end is out, whatever the time zone of the session", () => {
    const p = new Past().alive();
    // Three just outside on each side and two inside: a window moved by an hour or three cannot count the same number.
    for (const d of [D7, D28]) for (const when of [d, d + 24 * H - 1, d + 24 * H, d + 24 * H + 1, d + 24 * H + 2, d - 1, d - 2, d - 3]) p.attended(p.event(when), p.person(), { in: when });
    for (const settings of ["", "SET LOCAL timezone='Europe/Berlin';", "SET LOCAL timezone='Pacific/Kiritimati';", "SET LOCAL timezone='STD0DST-3,80/0,100/0';"]) {
      const r = p.raw({ settings }).arms.treatment!.horizons;
      for (const h of [r.d7, r.d28]) assert.deepEqual(only(h), { qualified: 2, no_activity: 14 }, settings);
    }
    // A card counts as seen when it was served up to 168 hours before the window, not "seven days": the clocks change in between.
    const card = new Past().alive(), me = card.person();
    card.attended(card.event(), me, { confirmed: D7 + H }).served(me, D7 - 168 * H + 60_000, { seen: D7 + H });
    for (const settings of ["", "SET LOCAL timezone='STD0DST-3,80/0,100/0';"]) assert.deepEqual(only(card.d7({ settings })), { qualified: 1 }, settings);
  });

  it("each person from their own assignment, and nobody before their window has closed", () => {
    const p = new Past().alive(), me = p.person(), later = p.person("treatment", ANCHOR + 24 * H);
    p.attended(p.event(), me, { in: D7 + H }).attended(p.event(), later, { in: D7 + H });
    const closes = D7 + 24 * H + 48 * H;
    const before = p.d7({ asOf: at(closes - 1) }), on = p.d7({ asOf: at(closes) });
    assert.deepEqual([before.mature, before.immature, Date.parse(before.next_matures_at!)], [0, 2, closes]);
    assert.deepEqual([on.mature, on.immature, Date.parse(on.next_matures_at!)], [1, 1, closes + 24 * H]);
    assert.deepEqual(only(p.d7()), { qualified: 1, no_activity: 1 }, "the same hour is day 6 for the other one");
    const early = p.raw({ asOf: at(ANCHOR - 1) }).arms.treatment!;
    assert.deepEqual([early.assigned, early.horizons.d7.mature, early.horizons.d7.immature], [2, 0, 2], "an earlier as_of does not forget who was assigned later");
  });

  it("an as_of between two waves of a stopped trial compares nothing: the second wave is not mature", () => {
    const p = new Past().alive();
    for (const arm of ["treatment", "control"] as const) for (let i = 0; i < 6; i += 1) { p.person(arm); p.person(arm, ANCHOR + 480 * H); }
    const r = publishRetentionReport(p.raw({ asOf: at(ANCHOR + 250 * H) }));
    assert.deepEqual([r.comparison!.d7, r.arms.control!.horizons.d7.status, r.arms.control!.horizons.d7.immature, r.arms.treatment!.horizons.d7.withheld_with_the_comparison], [{ withheld: "not_everybody_mature" }, "interim", 6, true]);
    assert.notEqual(publishRetentionReport(p.raw()).comparison!.d7.withheld, "not_everybody_mature", "later everybody is");
  });

  it("somebody who opened nothing stays in the denominator", () => {
    const p = new Past().alive(); p.person(); p.person(); p.served(p.person(), D7 + H);
    const r = p.d7();
    assert.deepEqual([r.mature, only(r)], [3, { no_activity: 2, active_without_task: 1 }]);
  });

  it("a host's confirmation completes the task and proves no return", () => {
    const p = new Past().alive(), e = p.event(D7 + 2 * H), me = p.person(), back = p.person();
    p.attended(e, me, { confirmed: D7 + 5 * H }).attended(e, back, { confirmed: D7 + 5 * H }).served(back, D7 + 20 * H);
    p.add(`INSERT INTO public.notifications(user_id,event_type,category,title,body,created_at) VALUES ('${me}','passport.stamp_earned','passport','t','b','${at(D7 + 6 * H)}')`);
    p.served(me, D7 + 7 * H, { outcome: "analytics" }); // scored, shown to nobody
    const r = p.d7();
    assert.deepEqual(only(r), { task_without_visit: 1, qualified: 1 });
    assert.deepEqual([r.tasks.participations_by_evidence, r.qualified_by_served_page_only], [{ confirmed_by_host: 1 }, 1]);
  });

  it("every kind of visit counts, for its own person only", () => {
    const p = new Past().alive(), e = p.event();
    const [served, seen, acted, other] = [p.person(), p.person(), p.person(), p.person()];
    for (const who of [served, seen, acted, other]) p.attended(e, who, { confirmed: D7 + 3 * H });
    p.served(served, D7 + H).served(seen, D7 - H, { seen: D7 + H }).acted(acted, D7 + H);
    p.acted(other, D7 - H).acted(other, D7 + 24 * H).served(other, D7 - 30 * H, { seen: D7 - 29 * H });
    const r = p.d7();
    assert.deepEqual([only(r), r.qualified_by_served_page_only], [{ qualified: 3, task_without_visit: 1 }, 1]);
  });

  it("evidence that comes after the window has closed is late, and changes nothing", () => {
    const p = new Past().alive(), me = p.person(), e = p.event(D7 + H), closes = D7 + 72 * H;
    p.served(me, D7 + H).attended(e, me, { confirmed: closes });
    const r = p.d7();
    assert.deepEqual([only(r), r.late_tasks_not_counted], [{ active_without_task: 1 }, 1]);
    const q2 = new Past().alive(), you = q2.person();
    q2.served(you, D7 + H).attended(q2.event(D7 + H), you, { confirmed: closes - 1 });
    assert.deepEqual(only(q2.d7()), { qualified: 1 });
  });

  it("one task however often it was recorded; one person however many tasks", () => {
    const p = new Past().alive(), me = p.person(), gem = randomUUID(), trip = randomUUID();
    for (const h of [1, 2, 3]) p.gem(gem, me, D7 + h * H).acted(me, D7 + h * H).served(me, D7 + h * H);
    p.gem(gem, me, D28 + H).meetup(trip, me, "arrived", D7 + 9 * H, [D7 + 4 * H, D7 + 5 * H, D7 + 9 * H]);
    const { d7, d28 } = p.raw().arms.treatment!.horizons;
    assert.deepEqual([only(d7), d7.tasks.participations, d7.tasks.unique, d7.tasks.by_source], [{ qualified: 1 }, 2, 2, { hidden_gem: 1, trip_meetup: 1 }]);
    assert.equal(d28.outcomes.qualified, 1);
  });

  it("the first arrival of a trip counts, not the last press, and not where the meeting point was moved to", () => {
    const p = new Past().alive(), again = p.person(), moved = p.person(), trip = randomUUID(), other = randomUUID();
    p.meetup(trip, again, "arrived", D7 + H, [D7 - 48 * H, D7 + H]); // arrived on day 5, pressed again on day 7
    p.meetup(other, moved, "arrived", D7 - 48 * H, [D7 - 48 * H, D7 + H], null).meetup(other, moved, "late", D7 + H); // arrived on day 5, and at the new place on day 7
    const r = p.d7();
    assert.deepEqual(only(r), { active_without_task: 2 }, "the press is a visit");
    // Arrived on day 7. A later press, or an arrival at a place the host chose afterwards, takes it from nobody.
    const then = new Past().alive(), pressed = then.person(), went = then.person(), a = randomUUID(), b = randomUUID();
    then.meetup(a, pressed, "arrived", D7 + 120 * H, [D7 + H, D7 + 120 * H]);
    then.meetup(b, went, "arrived", D7 + 48 * H, [D7 + H, D7 + 48 * H, D7 + 300 * H]).meetup(b, went, "arrived", D7 + 300 * H);
    const kept = then.d7();
    assert.deepEqual([only(kept), kept.tasks.participations, kept.tasks.participations_by_evidence], [{ qualified: 2 }, 2, { location_checked: 2 }]);
  });

  it("a shared task: each person once, the task once, and both arms see that they met", () => {
    const p = new Past().alive(), e = p.event(), trip = randomUUID();
    const t = [p.person(), p.person()], c = p.person("control");
    for (const who of [...t, c]) p.attended(e, who, { in: D7 + H });
    for (const who of t) p.meetup(trip, who, "arrived", D7 + 2 * H, [D7 + 2 * H]);
    const r = p.raw();
    assert.deepEqual([r.arms.treatment!.horizons.d7.outcomes.qualified, r.arms.treatment!.horizons.d7.tasks.participations, r.arms.treatment!.horizons.d7.tasks.unique], [2, 4, 2]);
    assert.deepEqual([r.arms.control!.horizons.d7.tasks.unique, r.tasks_shared_across_arms], [1, { d7: 1, d28: 0 }]);
  });

  it("a booking counts only by its own traveler's confirmation", () => {
    const p = new Past().alive(), other = p.person(null), waiting = "completed_pending_traveler_confirmation";
    const ok = [p.person(), p.person()], no = Array.from({ length: 6 }, () => p.person());
    p.booking(ok[0]!, ok[0]!, "traveler_confirmed", waiting, D7 + H); p.booking(ok[1]!, ok[1]!, "completed", "in_progress", D7 + H);
    p.booking(no[0]!, other, "traveler_confirmed", waiting, D7 + H); // somebody else
    p.booking(no[1]!, no[1]!, "auto_completed", waiting, D7 + H); // the sweeper, under the traveler's name
    p.booking(no[2]!, no[2]!, "traveler_confirmed", waiting, D7 + H, { status: "disputed" });
    p.booking(no[3]!, no[3]!, "traveler_confirmed", waiting, D7 + H, { test: true });
    p.booking(no[4]!, no[4]!, "traveler_confirmed", waiting, D7 - H);
    p.booking(no[5]!, no[5]!, "ended_early", "in_progress", D7 + H);
    const late = p.booking(no[1]!, no[1]!, "traveler_confirmed", waiting, D28 + H); // somebody else had closed it on day 7
    p.add(`INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,created_at) VALUES ('${late}','${other}','completed','in_progress','completed','${at(D7 + H)}')`);
    const r = p.d7();
    assert.deepEqual([only(r), r.tasks.participations_by_evidence], [{ qualified: 2, active_without_task: 2, no_activity: 4 }, { confirmed_by_traveler: 2 }], "the two who pressed for a booking that does not count were active");
  });

  it("intent is no completion: a save, a going, a doubtful place, a host's own mark", () => {
    const p = new Past().alive(), gem = randomUUID();
    const [saved, going, far, fake, typed, marked] = Array.from({ length: 6 }, () => p.person()) as [string, string, string, string, string, string];
    p.acted(saved, D7 + H, "save").acted(saved, D7 + H, "attended").served(going, D7 + H).going(p.event(D28 + 90 * H, "open"), going, D7 + H);
    p.gem(gem, far, D7 + H, { metres: 201 }).gem(gem, fake, D7 + H, { suspicious: true }).gem(gem, typed, D7 + H, { level: "manual" });
    p.meetup(randomUUID(), marked, "arrived", null); // set by the host: no time, no press
    const r = p.d7();
    assert.deepEqual(only(r), { active_without_task: 5, no_activity: 1 }, "a press at a doubtful place is use of the app, and no more");
    assert.deepEqual([r.stages.saved, r.stages.agreed_to_go, r.stages.acted, r.active], [1, 1, 4, 5]);
  });

  it("missing evidence is open, never a no", () => {
    const p = new Past().alive(), going = p.person(), cancelled = p.person();
    p.served(going, D7 + H).going(p.event(D7 + 5 * H), going).going(p.event(D7 + 5 * H, "cancelled"), cancelled);
    assert.deepEqual(only(p.d7()), { attendance_unreported: 1, no_activity: 1 });
    const silent = new Past(), me = silent.person(), done = silent.person();
    silent.gem(randomUUID(), done, D7 + H); // nobody at all was served anything on these days
    const r = silent.raw();
    assert.deepEqual([only(r.arms.treatment!.horizons.d7), r.arms.treatment!.horizons.d7.measured], [{ qualified: 1, unmeasured: 1 }, 0]);
    assert.ok(Number(r.records_in_period!["silent_days"]) > 0 && me);
    const out = publishRetentionReport(r).pooled!.d7!.task_qualified_return;
    assert.deepEqual([out.rate, out.upper_bound_if_every_open_result_counted], [0.5, 1]);
  });

  it("a day on which nothing was recorded for anybody leaves activity open, and no bound goes over everybody", () => {
    const p = new Past(), early = p.person(), none = p.person();
    p.served(early, D7 + H); // the first UTC day of the window is alive by this row alone; the second is silent
    const r = p.raw(), d7 = publishRetentionReport({ ...r, trial: null }).arms.treatment!.horizons.d7;
    assert.ok(none);
    assert.deepEqual([only(r.arms.treatment!.horizons.d7), r.arms.treatment!.horizons.d7.active, r.arms.treatment!.horizons.d7.not_active_and_not_measured], [{ unmeasured: 2 }, 1, 1]);
    assert.deepEqual([d7.app_activity_return!.rate, d7.app_activity_return!.upper_bound_if_every_open_result_counted], [0.5, 1]);
    // Any surface shows that the record is alive, not only the one with an index.
    const q2 = new Past(), me = q2.person(), by = q2.person(null);
    for (const d of [D7, D7 + 23 * H]) q2.served(by, d, { surface: "pulse" });
    assert.ok(me);
    assert.deepEqual([only(q2.d7()), q2.raw().records_in_period!["silent_days"]], [{ no_activity: 1 }, 2], "the two days of D28 stay silent");
  });

  it("an arrival that the host took back does not date the trip, unless the host put it right", () => {
    const closes = at(D7 + 72 * H), later = D7 + 288 * H, place = randomUUID();
    const said = (trip: string, who: string, type: string, when: number, status?: string) => `INSERT INTO public.plan_attendance_events(trip_id,user_id,geofence_id,event_type,metadata,created_at) VALUES ('${trip}','${who}','${place}','${type}','${JSON.stringify(status ? { newStatus: status } : {})}','${at(when)}')`;
    const came = (status: string, lastPress: number, ...log: [string, number, string?][]) => {
      const p = new Past().alive(), me = p.person(), trip = randomUUID();
      p.served(me, D7 + H).add(...log.map(([type, when, to]) => said(trip, me, type, when, to))).meetup(trip, me, status, lastPress, [], place);
      return only(p.d7({ asOf: closes }));
    };
    const arrival = "checked_in_successfully", host = "host_manual_override", no = { active_without_task: 1 }, yes = { qualified: 1 };
    assert.deepEqual(came("no_show", D7 + H, [arrival, D7 + H], [host, D7 + 2 * H, "no_show"]), no);
    assert.deepEqual(came("arrived", later, [arrival, D7 + H], [host, D7 + 2 * H, "no_show"], [arrival, later]), no, "a press on day 19 does not bring it back");
    assert.deepEqual(came("arrived", D7 + H, [arrival, ANCHOR + 96 * H], [host, ANCHOR + 97 * H, "no_show"], [arrival, D7 + H]), yes, "the first that stands is the one of day 7");
    assert.deepEqual(came("arrived", later, [arrival, D7 + H], [host, D7 + 2 * H, "no_show"], [host, D7 + 3 * H, "arrived"], [arrival, later]), yes, "a mistake, corrected");
    assert.deepEqual(came("left", later, [arrival, D7 + H], [host, D7 + 2 * H, "left"], [arrival, later]), yes, "who left had come");
    // The same with a second row, after the meeting point was moved: the first place says no, this one yes.
    const p = new Past().alive(), me = p.person(), trip = randomUUID();
    p.served(me, D7 + H).add(said(trip, me, arrival, ANCHOR + 96 * H), said(trip, me, host, ANCHOR + 97 * H, "no_show")).meetup(trip, me, "no_show", ANCHOR + 96 * H, [], place).meetup(trip, me, "arrived", D7 + H, [D7 + H]);
    assert.deepEqual(only(p.d7({ asOf: closes })), yes);
  });

  it("corrections change the past: a no-show, a cancelled event, a taken-back arrival, and back again", () => {
    const p = new Past().alive(), e = p.event(), trip = randomUUID(), [a, b] = [p.person(), p.person()];
    p.attended(e, a, { in: D7 + H }).meetup(trip, b, "arrived", D7 + H, [D7 + H]);
    assert.equal(p.d7().outcomes.qualified, 2);
    const noShow = `UPDATE public.event_attendee_states SET no_show_at='${at(D7 + 9 * H)}' WHERE event_id='${e}';`;
    const replica = (s: string) => `SET LOCAL session_replication_role=replica; ${s} SET LOCAL session_replication_role=origin;`;
    assert.equal(p.d7({ then: replica(noShow) }).outcomes.qualified, 1);
    assert.equal(p.d7({ then: replica(`${noShow} UPDATE public.event_attendee_states SET no_show_at=NULL WHERE event_id='${e}';`) }).outcomes.qualified, 2, "after an appeal");
    assert.equal(p.d7({ then: replica(`UPDATE public.events SET state='cancelled' WHERE id='${e}';`) }).outcomes.qualified, 1);
    assert.equal(p.d7({ then: replica(`UPDATE public.plan_checkins SET status='no_show' WHERE trip_id='${trip}';`) }).outcomes.qualified, 1);
  });

  const asServer = (s: string) => `SET LOCAL session_replication_role=replica; ${s} SET LOCAL session_replication_role=origin;`;
  it("once a result has closed, no proof and no correction changes it, nor its evidence", () => {
    const p = new Past().alive(), closes = D7 + 72 * H, e = p.event(D7 + H), late = p.event(D7 + H), [a, b] = [p.person(), p.person()];
    p.attended(e, a, { in: D7 + H }).attended(late, b, { in: D7 + H });
    const was = p.d7();
    const then = asServer(`UPDATE public.event_attendee_states SET no_show_at='${at(closes)}' WHERE event_id='${e}'; UPDATE public.event_attendee_states SET confirmed_at='${at(closes)}' WHERE event_id='${late}';`);
    assert.deepEqual(p.d7({ then }), was);
    assert.deepEqual(was.tasks.participations_by_evidence, { self_reported: 2 });
    const inTime = asServer(`UPDATE public.event_attendee_states SET no_show_at='${at(closes - 1)}' WHERE event_id='${e}'; UPDATE public.event_attendee_states SET confirmed_at='${at(closes - 1)}' WHERE event_id='${late}';`);
    const now = p.d7({ then: inTime });
    assert.deepEqual([only(now), now.tasks.participations_by_evidence], [{ qualified: 1, active_without_task: 1 }, { confirmed_by_host: 1 }], "the press of the no-show stays a visit");
  });

  it("of the host's two marks the later one holds, when it was made in time", () => {
    const p = new Past().alive(), e = p.event(), mark = (t: Parameters<Past["attended"]>[2]) => p.attended(e, p.person(), { in: D7 + H, ...t }), closes = D7 + 72 * H;
    mark({ noShow: D7 + 3 * H, confirmed: D7 + 4 * H }); // a mistake, corrected
    mark({ noShow: D7 + 4 * H, confirmed: D7 + 3 * H }); mark({ noShow: D7 + 3 * H, confirmed: closes });
    const r = p.d7();
    assert.deepEqual([only(r), r.tasks.participations_by_evidence], [{ qualified: 1, active_without_task: 2 }, { confirmed_by_host: 1 }]);
  });

  it("an event that did not take place completes nothing: postponed, archived after it was called off, moved to another day", () => {
    const p = new Past().alive(), e = p.event(D7 + 2 * H), me = p.person(), going = p.person();
    p.attended(e, me, { in: D7 + H }).going(e, going);
    assert.deepEqual(only(p.d7()), { qualified: 1, attendance_unreported: 1 });
    const gone = { active_without_task: 1, no_activity: 1 }, event = (set: string) => asServer(`UPDATE public.events SET ${set} WHERE id='${e}';`);
    // "archived:draft": the archive entry says what the event was before.
    const logged = (...actions: string[]) => asServer(`UPDATE public.events SET state='archived' WHERE id='${e}';` + actions.map((a) => a.split(":")).map(([action, was], i) =>
      `INSERT INTO public.event_activity_log(event_id,action,metadata,created_at) VALUES ('${e}','${action}','${JSON.stringify(was ? { from_state: was } : {})}','${at(D7 + (10 + i) * H)}');`).join(""));
    for (const [why, then, left] of [
      ["postponed", event("state='draft'"), gone], ["cancelled, then archived", logged("cancelled"), gone], ["removed by an administrator", logged("admin_remove"), gone],
      ["archived after it took place", logged(), null], ["put back by an administrator", logged("admin_cancel", "admin_restore"), null],
      ["postponed, then archived", logged("postponed", "archived:draft"), gone], ["called off without an entry, then archived", logged("archived:cancelled"), gone],
      ["hidden, called off by its host, shown again, archived", logged("cancelled", "admin_restore", "archived:cancelled"), gone], ["the same before the archive entry said more", logged("cancelled", "admin_restore", "archived"), gone],
      ["archived after it was called off, hidden and shown again", logged("archived:cancelled", "admin_remove", "admin_restore"), gone],
      ["postponed, held later, archived", logged("postponed", "completed", "archived:completed"), null], ["archived, removed and put back", logged("archived:completed", "admin_remove", "admin_restore"), null],
      ["moved by 400 hours", event(`starts_at='${at(D7 + 400 * H)}'`), gone], ["delayed by three hours on the day", event(`starts_at='${at(D7 + 5 * H)}'`), null],
    ] as const) assert.deepEqual(only(p.d7({ then })), left ?? { qualified: 1, attendance_unreported: 1 }, why);
    // Archived before its start, it did not take place, whatever it was then and whatever the entry says. Afterwards it did.
    const archived = (when: number, was?: string) => asServer(`UPDATE public.events SET state='archived' WHERE id='${e}';
      INSERT INTO public.event_activity_log(event_id,action,metadata,created_at) VALUES ('${e}','archived','${JSON.stringify(was ? { from_state: was } : {})}','${at(when)}');`);
    for (const was of ["open", "full", undefined]) {
      for (const when of [D7 - 70 * H, D7 + 1.5 * H]) assert.deepEqual(only(p.d7({ then: archived(when, was) })), gone, `${was} ${when}`);
      assert.deepEqual(only(p.d7({ then: archived(D7 + 2 * H, was) })), { qualified: 1, attendance_unreported: 1 }, `${was}, at the start`);
    }
    // A no-show mark of the old date says nothing about the new one.
    const again = new Past().alive(), e3 = again.event(D7 + 2 * H), came = again.person(), silent = again.person();
    again.attended(e3, came, { in: D7 + H, noShow: D7 - 98 * H }).going(e3, came).attended(e3, silent, { noShow: D7 - 98 * H }).going(e3, silent);
    assert.deepEqual(only(again.d7()), { qualified: 1, attendance_unreported: 1 });
    // At its new date it is a task again, for whom the host confirms there.
    const moved = asServer(`UPDATE public.events SET starts_at='${at(D28 + 2 * H)}' WHERE id='${e}'; UPDATE public.event_attendee_states SET confirmed_at='${at(D28 + 3 * H)}' WHERE event_id='${e}';`);
    const r = p.raw({ then: moved }).arms.treatment!.horizons;
    assert.deepEqual([r.d7.outcomes.qualified, r.d28.outcomes.task_without_visit], [0, 1]);
    const only1 = new Past().alive(), e2 = only1.event(D7 + 2 * H), host = only1.person(); // confirmed for the old date only
    only1.attended(e2, host, { confirmed: D7 + 3 * H });
    const then2 = asServer(`UPDATE public.events SET starts_at='${at(D28 + 2 * H)}' WHERE id='${e2}';`);
    assert.deepEqual([only1.raw().arms.treatment!.horizons.d7.outcomes.task_without_visit, only(only1.raw({ then: then2 }).arms.treatment!.horizons.d28)], [1, { no_activity: 1 }]);
  });

  it("leaving a meeting point takes nothing back", () => {
    const p = new Past().alive(), me = p.person(), trip = randomUUID();
    p.meetup(trip, me, "arrived", D7 + H, [D7 + H]);
    const was = p.raw(), now = p.raw({ then: asServer(`UPDATE public.plan_checkins SET status='left' WHERE trip_id='${trip}';`) });
    assert.deepEqual([was.arms.treatment!.horizons.d7.outcomes.qualified, now.arms, now.records_in_period], [1, was.arms, was.records_in_period]);
  });

  it("a card that was seen counts when it was served at most seven days before", () => {
    const p = new Past().alive(), e = p.event(), [recent, old] = [p.person(), p.person()];
    for (const who of [recent, old]) p.attended(e, who, { confirmed: D7 + 3 * H });
    p.served(recent, D7 - 168 * H, { seen: D7 + H }).served(old, D7 - 168 * H - 1000, { seen: D7 + H });
    assert.deepEqual(only(p.d7()), { qualified: 1, task_without_visit: 1 });
  });

  it("a task that people of both arms did together is seen, also when one of them never opened the app", () => {
    const p = new Past().alive(), e = p.event(), t = p.person(), c = p.person("control");
    p.attended(e, t, { in: D7 + H }).attended(e, c, { confirmed: D7 + 3 * H });
    const r = p.raw();
    assert.deepEqual([only(r.arms.control!.horizons.d7), r.tasks_shared_across_arms], [{ task_without_visit: 1 }, { d7: 1, d28: 0 }]);
  });

  it("says when the allowance was not in effect, for each horizon", () => {
    const p = new Past().alive(); p.person(); p.person("control", ANCHOR + 24 * H);
    const log = (...rows: Array<[number, boolean]>) => `ALTER TABLE public.notification_allowance_switches DISABLE TRIGGER notification_allowance_switches_keep; DELETE FROM public.notification_allowance_switches;
      INSERT INTO public.notification_allowance_switches(changed_at,enabled,mode,trial_key) VALUES ${rows.map(([when, on]) => `('${at(when)}',${on},'trial','${p.key}')`).join(",")};
      ALTER TABLE public.notification_allowance_switches ENABLE TRIGGER notification_allowance_switches_keep;
      ALTER TABLE public.notification_allowance_trials DISABLE TRIGGER notification_allowance_trials_keep;
      UPDATE public.notification_allowance_trials SET history='[{"at":"2025-01-01T00:00:00Z","to":"running"}]' WHERE trial_key='${p.key}';
      ALTER TABLE public.notification_allowance_trials ENABLE TRIGGER notification_allowance_trials_keep;`;
    const gaps = (...rows: Array<[number, boolean]>) => p.raw({ then: log(...rows) }).trial!.out_of_effect;
    assert.deepEqual(gaps([ANCHOR - H, true]), { d7: null, d28: null });
    const last = D7 + 48 * H; // the last D7 window ends here: assigned a day later, a day long
    assert.deepEqual(gaps([ANCHOR - H, true], [last, false], [last + 5 * H, true]), { d7: null, d28: { since: gaps([ANCHOR - H, true], [last, false], [last + 5 * H, true]).d28!.since, hours: 5 } });
    assert.equal(gaps([ANCHOR - H, true], [last - 2 * H, false]).d7!.hours, 2);
  });

  it("who withdrew and whose account is gone leave as a number, from their own arm", () => {
    const p = new Past().alive(), [a, b, c] = [p.person(), p.person(), p.person("control")];
    for (const who of [a, b, c]) p.gem(randomUUID(), who, D7 + H);
    const r = p.raw({ then: `SELECT public.notification_allowance_trial_withdraw('${a}'); DELETE FROM auth.users WHERE id='${b}';` });
    assert.deepEqual([r.arms.treatment!.assigned, r.arms.treatment!.removed, r.arms.treatment!.horizons.d7.mature], [0, 2, 0]);
    assert.deepEqual([r.arms.control!.assigned, r.arms.control!.removed, r.arms.control!.horizons.d7.outcomes.qualified], [1, 0, 1]);
  });

  it("a snapshot takes who could be assigned, from one moment", () => {
    const p = new Past().alive();
    const make = (set: string) => { const id = p.person(null); p.add(`UPDATE public.profiles SET account_status='active', role='user', created_at='2025-01-01', expo_push_token='x' WHERE id='${id}'`); if (set) p.add(`UPDATE public.profiles SET ${set} WHERE id='${id}'`); return id; };
    const base = p.raw({ cohort: "snapshot", anchor: at(ANCHOR) }).arms.all!.assigned; // whoever else this database holds
    p.gem(randomUUID(), make(""), D7 + H);
    for (const set of ["created_at='2025-03-21'", "account_status='deactivated'", "role='admin'", "is_official=true", "date_of_birth='2010-01-01'", "expo_push_token=NULL"]) make(set);
    p.add(`INSERT INTO public.notification_preferences(user_id,push_enabled) VALUES ('${make("")}',false)`);
    for (const state of ["banned", "suspended"]) p.add(`INSERT INTO public.user_account_states(user_id,state) VALUES ('${make("")}','${state}')`);
    p.add(`INSERT INTO public.trust_restrictions(user_id,restriction_type) VALUES ('${make("")}','messaging')`);
    p.add(`INSERT INTO public.user_account_states(user_id,state,expires_at) VALUES ('${make("")}','suspended','2025-03-01')`); // over by then: may be assigned
    const r = p.raw({ cohort: "snapshot", anchor: at(ANCHOR) });
    assert.deepEqual([r.arms.all!.assigned - base, r.trial, Object.keys(r.arms)], [2, null, ["all"]]);
    assert.ok(r.arms.all!.horizons.d7.outcomes.qualified >= 1);
  });

  it("everybody is in exactly one group, and the published report says the same", () => {
    const p = new Past().alive();
    for (let i = 0; i < 24; i += 1) {
      const who = p.person(i % 2 ? "treatment" : "control");
      if (i % 3 === 0) p.served(who, D7 + i * 1000);
      if (i % 4 === 0) p.gem(randomUUID(), who, (i % 8 ? D7 : D28) + H);
      if (i % 5 === 0) p.going(p.event(D7 + H), who);
      if (i % 6 === 0) p.attended(p.event(D7 + H), who, { confirmed: D7 + 2 * H });
    }
    const raw = p.raw();
    for (const arm of ["treatment", "control"]) for (const h of ["d7", "d28"] as RetentionHorizon[]) {
      const x = raw.arms[arm]!.horizons[h];
      assert.equal(RETENTION_OUTCOMES.reduce((n, o) => n + x.outcomes[o], 0), 12);
    }
    assert.equal(publishRetentionReport(raw).arms.control!.horizons.d7.mature, 12);
  });

  it("refuses a cohort it does not know, and a moment that has not come", () => {
    const refused = (args: string) => psql(`SET ROLE service_role; SELECT public.retention_task_report(${args});`).stderr;
    assert.match(refused("'everybody'"), /p_cohort is snapshot or trial/);
    assert.match(refused("NULL"), /p_cohort is snapshot or trial/);
    assert.match(refused("'trial:no-such'"), /no such trial/);
    assert.match(refused("'snapshot'"), /needs p_anchor/);
    assert.match(refused("'snapshot', now() + interval '1 day'"), /needs p_anchor/);
    assert.match(refused("'snapshot', now() - interval '9 days', now() + interval '1 day'"), /in the future/);
    const p = new Past();
    assert.throws(() => p.raw({ anchor: at(ANCHOR) }), /measured from each assignment/);
  });
});
