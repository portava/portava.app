/**
 * "Download your data" on the migrated schema.
 *
 * The export is all or nothing, so one table that the service role may not
 * read, or one column that is not there, would cost every person their whole
 * export. src/test/personalDataExport.test.ts checks the names against files;
 * here the export's own reads run as service_role on the real tables, through
 * the real supabase-js client.
 *
 * Run: LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/personalDataExport.db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { buildPersonalDataExport, EXPORT_SECTIONS } from "../../lib/personalDataExport.js";
import { HAVE_DB, LOCAL_DB_URL, atEnd, idList, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

describe("personal data export on the migrated schema", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set" }, () => {
  let pool: Pool, bridge: Bridge, alice = "", bob = "";
  const listing = randomUUID(), booking = randomUUID(), intro = randomUUID(), trail = randomUUID(), herTrip = randomUUID(), hisTrip = randomUUID();
  // The shared transfer identifier may contain the digits of Bob's private amount.
  const transfer = randomUUID().replace(/^..../, "9900");
  const sql = async (text: string) => (await pool.query(text)).rows;
  const engine = {
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const c = await pool.connect();
      try {
        await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const v = Object.values(last?.rows?.[0] ?? { v: null })[0];
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    query: sql,
  };

  before(async () => {
    pool = new Pool({ connectionString: LOCAL_DB_URL, max: 6, options: "-c search_path=public,extensions" });
    bridge = makeBridge(engine as any, { url: "http://data-export.invalid", tokens: () => ({}) });
    atEnd("their records", () => `
      DELETE FROM public.safe_return_sessions WHERE user_id IN (${idList([alice, bob])});
      DELETE FROM public.trails WHERE id='${trail}';
      DELETE FROM public.moderation_reports WHERE reporter_id IN (${idList([alice])});
      DELETE FROM public.rab_intro_contact_reports WHERE intro='${intro}'; DELETE FROM public.rab_introductions WHERE id='${intro}';
      DELETE FROM public.rab_cash_reports WHERE booking_id='${booking}'; DELETE FROM public.rent_buddy_disputes WHERE booking_id='${booking}';
      DELETE FROM public.rent_buddy_safety_events WHERE booking_id='${booking}'; DELETE FROM public.rent_buddy_safety_checkins WHERE booking_id='${booking}';
      DELETE FROM public.rent_buddy_support_reports WHERE booking_id='${booking}'; DELETE FROM public.rent_buddy_bookings WHERE id='${booking}'; DELETE FROM public.rent_buddy_profiles WHERE id='${listing}';`);
    alice = seedUser("export_a"); bob = seedUser("export_b");
    await sql(`BEGIN;
      INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city) VALUES ('${listing}','${bob}','Synthetic','Testville');
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category) VALUES ('${booking}','${listing}','${alice}','2027-01-02',2,'Testville','nightlife');
      INSERT INTO public.rent_buddy_safety_checkins(booking_id,user_id,checkin_type,response) VALUES ('${booking}','${alice}','could_not_find','I waited for an hour'),('${booking}','${alice}','uncomfortable','I want to leave');
      INSERT INTO public.rent_buddy_safety_events(booking_id,actor_user_id,target_user_id,event_type,metadata,admin_notes) VALUES ('${booking}','${alice}','${bob}','no_show','{"notes":"He did not come"}','staff wrote this'),('${booking}','${alice}','${bob}','feel_unsafe','{"details":"He is blocking the door"}','staff wrote this'),('${booking}','${alice}',NULL,'venue_scam_complaint','{"reportCount":3}',NULL);
      INSERT INTO public.rent_buddy_disputes(booking_id,raised_by,reason) VALUES ('${booking}','${alice}','no_show'),('${booking}','${bob}','policy_violation');
      -- An introduction is made and a price agreed only through their commands; these are laid down as history.
      SET LOCAL session_replication_role = replica;
      UPDATE public.rent_buddy_bookings SET status='confirmed', rab_quote_version=1 WHERE id='${booking}';
      INSERT INTO public.rab_introductions(id,booking_id,traveler,sponsor,recipient,market,service,state) VALUES ('${intro}','${booking}','${alice}','${bob}','${listing}','Testville','nightlife','introduced');
      SET LOCAL session_replication_role = origin;
      SELECT public.rab_record_cash('${alice}','${booking}','${transfer}',1,3000,'USD','to_buddy');
      SELECT public.rab_record_cash('${alice}','${booking}','${transfer}',2,4000,'USD','to_buddy');
      SELECT public.rab_record_cash('${bob}','${booking}','${transfer}',1,9900,'USD','to_buddy');
      INSERT INTO public.trails(id,slug,title) VALUES ('${trail}','export-${trail.slice(0, 8)}','Synthetic');
      INSERT INTO public.moderation_reports(reporter_id,subject_type,subject_id,subject_user_id,category,details,resolver_id,resolver_note) VALUES ('${alice}','user','${bob}','${bob}','safety_concern','what Alice wrote','${bob}','staff wrote this');
      INSERT INTO public.rent_buddy_support_reports(booking_id,reporter_id,category,details,admin_notes) VALUES ('${booking}','${alice}','harassment','what Alice told support','staff wrote this');
      INSERT INTO public.rab_intro_contact_reports(intro,reporter) VALUES ('${intro}','${alice}');
      INSERT INTO public.safe_return_sessions(id,user_id,status,emergency_note) VALUES ('${herTrip}','${alice}','safe','Blue jacket'),('${hisTrip}','${bob}','safe','what Bob noted');
      INSERT INTO public.safe_return_contacts(session_id,contact_user_id,contact_name,notified_at) VALUES ('${herTrip}','${bob}','Bobby',now()),('${hisTrip}','${alice}','Ally',now());
      INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata) VALUES ('${herTrip}','${alice}','safe_confirmed','{"reason":"a server note"}'),('${hisTrip}','${bob}','check_in_missed','{}');
      INSERT INTO public.safe_return_live_shares(session_id,user_id,recipient_user_id,status) VALUES ('${herTrip}','${alice}','${bob}','stopped'),('${hisTrip}','${bob}','${alice}','stopped');
      INSERT INTO public.trail_reports(trail_id,reported_by,reason,resolution) VALUES ('${trail}','${alice}','abuse','marked_stale');
      COMMIT;`);
  });
  after(async () => {
    await pool?.end();
  });

  it("the service role can read every section, and a person's reports are in theirs alone", async () => {
    const f = await buildPersonalDataExport(bridge.client, alice);
    assert.equal(f.complete, true);
    assert.deepEqual(f.sections.map((s) => s.key), EXPORT_SECTIONS.map((s) => s.key));
    assert.equal(f.sections.some((s) => /nothing was read/.test(s.omitted ?? "")), false, "every table is there on this schema");
    assert.deepEqual(bridge.failed, []);
    assert.deepEqual(bridge.unmodelled, []);

    assert.deepEqual(f.data.safetyReportsFiled.map((r) => [r.subject_id, r.details, r.status]), [[bob, "what Alice wrote", "open"]]);
    assert.deepEqual(f.data.buddyBookingReportsFiled.map((r) => [r.booking_id, r.details, r.status]), [[booking, "what Alice told support", "open"]]);
    assert.deepEqual(f.data.introductionReportsFiled.map((r) => r.intro), [intro]);
    assert.deepEqual(f.data.trailReportsFiled.map((r) => [r.trail_id, r.reason]), [[trail, "abuse"]]);
    assert.deepEqual(f.data.buddySafetyCheckins.map((r) => [r.booking_id, r.checkin_type, r.response]).sort(), [[booking, "could_not_find", "I waited for an hour"], [booking, "uncomfortable", "I want to leave"]]);
    assert.deepEqual(f.data.buddySafetyAlerts.map((r) => [r.booking_id, r.event_type, Object.values(r.metadata as object)[0]]).sort(), [[booking, "feel_unsafe", "He is blocking the door"], [booking, "no_show", "He did not come"]]);
    assert.deepEqual(f.data.disputesRaised.map((r) => [r.booking_id, r.reason, r.status]), [[booking, "no_show", "open"]]);
    assert.deepEqual(f.data.cashAmountsReported.map((r) => [r.transfer_id, r.revision, Number(r.amount_minor)]).sort(), [[transfer, 1, 3000], [transfer, 2, 4000]]);
    assert.deepEqual(f.data.safeReturnSessions.map((r) => [r.id, r.emergency_note]), [[herTrip, "Blue jacket"]]);
    assert.deepEqual(f.data.safeReturnContacts.map((r) => [r.session_id, r.contact_user_id, r.contact_name]), [[herTrip, bob, "Bobby"]]);
    assert.deepEqual(f.data.safeReturnEvents.map((r) => [r.session_id, r.event_type]), [[herTrip, "safe_confirmed"]]);
    assert.deepEqual(f.data.safeReturnShares.map((r) => [r.session_id, r.recipient_user_id]), [[herTrip, bob]]);
    // Check the amount across every section, including a bigint returned as text.
    const serialized = JSON.stringify(f, (key, value: unknown) => {
      assert.notEqual(value, 9900, `Bob's cash amount in ${key}`);
      assert.notEqual(value, "9900", `Bob's cash amount in ${key}`);
      return value;
    });
    for (const withheld of ["what Bob noted", "Ally", hisTrip, "a server note", "notified_at", "staff wrote this", "marked_stale", "reportCount", "policy_violation"]) assert.equal(serialized.includes(withheld), false, withheld);

    const his = await buildPersonalDataExport(bridge.client, bob);
    for (const s of his.sections.filter((x) => /ReportsFiled$|^buddySafety/.test(x.key))) assert.equal(s.rows, 0, `${s.key} tells Bob of Alice's report`);
    assert.deepEqual(his.data.disputesRaised.map((r) => r.reason), ["policy_violation"]);
    assert.deepEqual(his.data.cashAmountsReported.map((r) => Number(r.amount_minor)), [9900]);
  });
});
