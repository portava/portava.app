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
import { HAVE_DB, LOCAL_DB_URL, deleteUser, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

describe("personal data export on the migrated schema", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set" }, () => {
  let pool: Pool, bridge: Bridge, alice = "", bob = "";
  const listing = randomUUID(), booking = randomUUID(), intro = randomUUID(), trail = randomUUID();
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
    alice = seedUser("export_a"); bob = seedUser("export_b");
    await sql(`BEGIN;
      INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city) VALUES ('${listing}','${bob}','Synthetic','Testville');
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category) VALUES ('${booking}','${listing}','${alice}','2027-01-02',2,'Testville','nightlife');
      -- An introduction is made only through its command; this one is laid down as history.
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.rab_introductions(id,booking_id,traveler,sponsor,recipient,market,service,state) VALUES ('${intro}','${booking}','${alice}','${bob}','${listing}','Testville','nightlife','introduced');
      SET LOCAL session_replication_role = origin;
      INSERT INTO public.trails(id,slug,title) VALUES ('${trail}','export-${trail.slice(0, 8)}','Synthetic');
      INSERT INTO public.moderation_reports(reporter_id,subject_type,subject_id,subject_user_id,category,details,resolver_id,resolver_note) VALUES ('${alice}','user','${bob}','${bob}','safety_concern','what Alice wrote','${bob}','staff wrote this');
      INSERT INTO public.rent_buddy_support_reports(booking_id,reporter_id,category,details,admin_notes) VALUES ('${booking}','${alice}','harassment','what Alice told support','staff wrote this');
      INSERT INTO public.rab_intro_contact_reports(intro,reporter) VALUES ('${intro}','${alice}');
      INSERT INTO public.trail_reports(trail_id,reported_by,reason,resolution) VALUES ('${trail}','${alice}','abuse','marked_stale');
      COMMIT;`);
  });
  after(async () => {
    if (!pool) return;
    await sql(`
      DELETE FROM public.trails WHERE id='${trail}';
      DELETE FROM public.moderation_reports WHERE reporter_id='${alice}';
      DELETE FROM public.rab_intro_contact_reports WHERE intro='${intro}'; DELETE FROM public.rab_introductions WHERE id='${intro}';
      DELETE FROM public.rent_buddy_support_reports WHERE booking_id='${booking}'; DELETE FROM public.rent_buddy_bookings WHERE id='${booking}'; DELETE FROM public.rent_buddy_profiles WHERE id='${listing}';`);
    await pool.end();
    for (const id of [alice, bob]) deleteUser(id);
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
    for (const withheld of ["staff wrote this", "marked_stale"]) assert.equal(JSON.stringify(f).includes(withheld), false, withheld);

    const his = await buildPersonalDataExport(bridge.client, bob);
    for (const s of his.sections.filter((x) => /ReportsFiled$/.test(x.key))) assert.equal(s.rows, 0, `${s.key} tells Bob of Alice's report`);
  });
});
