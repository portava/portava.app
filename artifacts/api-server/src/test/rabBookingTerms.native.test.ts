import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appointmentProof, exactMatches } from "../services/rentBuddy/AppointmentInventory.js";
import { appointmentTerms, requestDigest } from "../services/rentBuddy/AppointmentMatcher.js";
import { VideoSegmentNativeCluster } from "./memoryVideoSegmentsPostgresFixture.js";

const bin = process.env.PORTAVA_TEST_POSTGRES_BIN;
const cluster = bin ? new VideoSegmentNativeCluster(bin) : undefined;
const buddy = "10000000-0000-4000-8000-000000000001";
const traveler = "30000000-0000-4000-8000-000000000001";
const provider = "40000000-0000-4000-8000-000000000001";
const digest = "a".repeat(64);
const pkg = "20000000-0000-4000-8000-000000000001";

async function query(sql: string) {
  const session = cluster!.session();
  try {
    return await session.query(sql.trimEnd().endsWith(";") ? sql : sql+";");
  } finally {
    await session.close();
  }
}

describe(
  "RAB booking terms and occupancy in PostgreSQL",
  { skip: !bin && "requires PORTAVA_TEST_POSTGRES_BIN" },
  () => {
    before(async () => {
      await cluster!.start();
      await query(`
      CREATE TABLE profiles(id uuid PRIMARY KEY,verification_level text DEFAULT 'id_verified');
      CREATE TABLE identity_verifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,status text,provider_mode text,is_over_18 boolean,created_at timestamptz DEFAULT now());
      CREATE TABLE trust_restrictions(user_id uuid,restriction_type text,expires_at timestamptz,lifted_at timestamptz);
      CREATE TABLE buddy_booking_events(booking_id uuid,actor_user_id uuid,event text,from_status text,to_status text,metadata jsonb);
      CREATE TABLE rent_buddy_earnings_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),transaction_key text,booking_id uuid,
        account text,entry_reason text,amount_minor bigint,currency text,rule_version text,attribution_kind text,attribution_id uuid,
        beneficiary_user_id uuid,reverses_entry_id uuid UNIQUE,idempotency_key text UNIQUE,provider text DEFAULT 'none');
      CREATE TABLE rent_buddy_earnings_ledger(booking_id uuid,total_booking_usd numeric,addons_usd numeric,tip_usd numeric,
        platform_fee_amount numeric,traveler_service_fee_amount numeric,buddy_gross_amount numeric,buddy_net_estimated_amount numeric,
        deposit_amount numeric,cash_balance_due numeric,updated_at timestamptz,is_estimated boolean,in_app_amount_collected numeric,cash_balance_confirmed boolean);
      CREATE TABLE rent_buddy_payment_refunds(booking_payment_id uuid,state text);
      CREATE TABLE rent_buddy_booking_payments(id uuid DEFAULT gen_random_uuid(),booking_id uuid,provider_cancel_owed boolean DEFAULT false,currency text,amount_minor bigint,tip_minor bigint,state text);
      CREATE TABLE message_thread_members(thread_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE blocks(blocker_id uuid, blocked_id uuid);
      INSERT INTO profiles(id) VALUES ('${traveler}'),('${provider}'),('40000000-0000-4000-8000-000000000002');
      INSERT INTO identity_verifications(user_id,status,provider_mode,is_over_18) SELECT id,'verified','live',true FROM profiles;
      CREATE TABLE rent_buddy_profiles(id uuid PRIMARY KEY, hourly_rate_usd numeric(10,2),
        display_name text, user_id uuid DEFAULT '${provider}', status text DEFAULT 'active', admin_status text DEFAULT 'active',
        risk_hold boolean DEFAULT false, verified boolean DEFAULT true, buffer_minutes integer DEFAULT 0);
      CREATE TABLE rent_buddy_packages(id uuid PRIMARY KEY, buddy_id uuid, is_active boolean,
        admin_review_status text, price_usd numeric(10,2), duration_h numeric(4,1), category text, max_group int);
      CREATE TABLE rent_buddy_bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buddy_id uuid NOT NULL,
        rab_market_offer_terms jsonb, booking_date date NOT NULL, start_time time, duration_h numeric(4,1) NOT NULL,
        notes text,deposit_usd numeric,cash_balance_usd numeric,cash_balance_confirmed_by_buddy boolean,cash_balance_confirmed_by_traveler boolean,payment_mode text,telegraph_thread_id uuid, trip_id uuid, country_code text, traveler_id uuid DEFAULT '${traveler}', city text DEFAULT 'Test',
        expires_at timestamptz DEFAULT '2031-01-01', confirmed_at timestamptz, started_at timestamptz, cancelled_at timestamptz,
        status text NOT NULL, total_usd numeric(10,2) NOT NULL, package_id uuid, category text, group_size int);
      INSERT INTO rent_buddy_profiles VALUES ('${buddy}',25);
      INSERT INTO rent_buddy_packages VALUES ('${pkg}','${buddy}',true,'approved',80,2,'city',4);
    `);
      await query(
        readFileSync(
          new URL("../migrations/4200_rab_booking_terms_and_occupancy.sql", import.meta.url),
          "utf8",
        ),
      );
      for (const name of [
        "4201_rab_scoped_inventory",
        "4202_rab_quote_consent",
        "4203_rab_trip_projection",
        "4204_rab_appointment_finance",
        "4205_rab_party_eligibility",
        "4206_rab_recovery_preview",
        "4207_rab_late_rescue",
        "4208_rab_rescue_meetup",
        "4259_rab_buddy_quote_revisions",
        "4306_rab_prestart_cash_search",
        "4373_rab_quote_write_deadline",
      ]) {
        await query(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8"));
      }
    });
    after(async () => {
      await cluster?.close();
    });

    function insert(start: string, status: string, total: number) {
      return `INSERT INTO rent_buddy_bookings(buddy_id,booking_date,start_time,duration_h,
      status,total_usd,package_id,category,group_size,reviewed_total_minor)
      VALUES ('${buddy}','2030-12-10','${start}',2,'${status}',${total},'${pkg}','city',1,${total * 100});`;
    }
    it("rejects a stale reviewed amount at the database write", async () => {
      await assert.rejects(query(insert("12:00", "requested", 50)), /booking_terms_changed/);
      await query(insert("12:00", "requested", 80));
    });
    it("admits one overlapping assignment and permits an adjacent appointment", async () => {
      const results = await Promise.allSettled([
        query(insert("13:00", "scheduled", 80)),
        query(insert("14:00", "scheduled", 80)),
      ]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      const rejected = results.find((result) => result.status === "rejected");
      assert.match(String(rejected?.reason), /rab_active_booking_no_overlap/);
      const next = results[0].status === "fulfilled" ? "15:00" : "16:00";
      await query(insert(next, "scheduled", 80));
      assert.equal(await query("SELECT count(*) FROM rent_buddy_bookings WHERE status='scheduled';"), "2");
    });
    it("fences scoped inventory, contests final consent and preserves historical receipts", async () => {
      const start = Date.parse("2030-12-12T10:00:00Z") / 1000;
      const terms = JSON.stringify({
        market: "Test",
        service: "city",
        start,
        end: start + 7200,
        required: {},
      });
      await query(`SELECT rab_publish_provider('${buddy}',1,1,${start},
      '{"market":"Test","services":["city"],"account_ok":true,"verified":true,"market_open":true,"transport":{"clearances":[],"seats":{}}}');`);
      const candidates = JSON.stringify([
        {
          id: buddy,
          time_zone: "UTC",
          quote_minor: 8000,
          currency: "USD",
          account_ok: true,
          pair_ok: true,
          market_open: true,
          verified: true,
        },
      ]);
      const publish = (version: number, facts = candidates) =>
        `SELECT rab_ingest_inventory('${traveler}','${digest}',${version},1,${start},'${terms}','${facts}');`;
      await query(publish(2));
      await query(publish(2));
      await assert.rejects(query(publish(1)), /inventory_revision_conflict/);
      await assert.rejects(query(publish(2, "[]")), /inventory_revision_conflict/);
      const newOffer = (proofExpires = start) =>
        query(`INSERT INTO rent_buddy_bookings(buddy_id,booking_date,start_time,duration_h,status,
      total_usd,reviewed_total_minor,package_id,category,group_size,rab_quote_version,rab_starts_at,rab_zone,
      rab_meeting_label,rab_terms_digest,rab_source_version,rab_proof_expires,rab_provider_version,rab_party_fence)
      VALUES ('${buddy}','2030-12-12','10:00',2,'requested',80,8000,'${pkg}','city',1,1,
      to_timestamp(${start}),'UTC','Station','${digest}',2,${proofExpires},1,'[0,0]') RETURNING id;`);
      const expired = Number(await query("SELECT floor(extract(epoch FROM clock_timestamp()))::bigint;"));
      await assert.rejects(newOffer(expired), /inventory_refresh_required/);
      const ids = [await newOffer(), await newOffer()];
      const action = (
        id: string,
        kind: string,
        key: string,
        generation = 0,
        version = 1,
        proofExpires = start,
      ) =>
        `SELECT rab_quote_action('${kind === "confirm" ? traveler : provider}','${id}','${buddy}',${version},${generation},'${kind}','${key}',2,${proofExpires},1,'[0,0]');`;
      await assert.rejects(query(action(ids[0], "confirm", "early")), /buddy_consent_required/);
      await assert.rejects(
        query(action(ids[0], "accept", "expired-accept", 0, 1, expired)),
        /inventory_refresh_required/,
      );
      for (const id of ids) await query(action(id, "accept", id));
      await assert.rejects(
        query(action(ids[0], "confirm", "expired-confirm", 0, 1, expired)),
        /inventory_refresh_required/,
      );
      assert.equal(
        await query(
          "SELECT count(*) FROM rab_action_receipts WHERE action_key IN ('expired-accept','expired-confirm');",
        ),
        "0",
      );
      const interrupted = cluster!.session();
      try {
        await interrupted.query("BEGIN;");
        await interrupted.query(action(ids[0], "confirm", "interrupted"));
      } finally {
        await interrupted.close();
      }
      assert.equal(
        await query("SELECT count(*) FROM rab_action_receipts WHERE action_key='interrupted';"),
        "0",
      );
      assert.equal(await query(`SELECT status FROM rent_buddy_bookings WHERE id='${ids[0]}';`), "requested");
      const outcomes = await Promise.allSettled(ids.map((id) => query(action(id, "confirm", id))));
      assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
      const win = outcomes[0].status === "fulfilled" ? 0 : 1;
      const winner = ids[win];
      const count = () =>
        query(`SELECT jsonb_array_length(rab_read_inventory('${traveler}','${digest}')->'candidates');`);
      assert.equal(await count(), "0");
      const first = JSON.parse(await query(action(winner, "confirm", winner)));
      assert.equal(first.replayed, true);
      await query(`INSERT INTO rent_buddy_earnings_entries(booking_id,transaction_key,account,entry_reason,amount_minor)
      VALUES ('${winner}','estimate','buddy_payable','booking_gross',8000),('${winner}','estimate','traveler_receivable','booking_gross',-8000);`);
      await query(action(winner, "release", "release", 1));
      const retry = await query(
        `SELECT rab_quote_action('${traveler}','${winner}','${buddy}',1,0,'confirm','after-disconnect');`,
      );
      assert.deepEqual(JSON.parse(retry), first);
      await assert.rejects(
        query(
          `SELECT rab_replay_quote_action('${traveler}','${winner}','${buddy}',2,0,'confirm','after-disconnect');`,
        ),
        /action_key_conflict/,
      );
      assert.equal(
        await query(
          `SELECT sum(amount_minor) FROM rent_buddy_earnings_entries WHERE booking_id='${winner}' AND account='buddy_payable';`,
        ),
        "0",
      );
      assert.equal(
        await query(
          `SELECT count(*) FROM rent_buddy_earnings_entries WHERE booking_id='${winner}' AND reverses_entry_id IS NOT NULL;`,
        ),
        "2",
      );
      assert.deepEqual(JSON.parse(await query(action(winner, "confirm", winner))), first);
      assert.equal(await count(), "1");
      await assert.rejects(query(action(ids[1 - win], "confirm", winner)), /action_key_conflict/);
      await query(publish(3, candidates.replace('"pair_ok":true', '"pair_ok":false')));
      await query(publish(4));
      assert.equal(
        await query(
          `SELECT rab_quote_retired AND rab_accepted_version IS NULL FROM rent_buddy_bookings WHERE id='${ids[1 - win]}';`,
        ),
        "t",
      );
      assert.equal(
        JSON.parse(await query(action(ids[1 - win], "accept", "after-restoration"))).replayed,
        true,
      );
      await assert.rejects(
        query(action(ids[1 - win], "confirm", "after-restoration")),
        /stale_appointment_quote/,
      );
      const replacement = "10000000-0000-4000-8000-000000000002";
      const secondActor = "40000000-0000-4000-8000-000000000002";
      await query(`INSERT INTO rent_buddy_profiles(id,hourly_rate_usd,user_id) VALUES ('${replacement}',40,'${secondActor}');
      SELECT rab_publish_provider('${replacement}',1,1,${start},facts) FROM rab_provider_evidence WHERE buddy_id='${buddy}';`);
      const nextFacts = [...JSON.parse(candidates), { ...JSON.parse(candidates)[0], id: replacement }];
      await query(publish(5, JSON.stringify(nextFacts)));
      const reissue = (id: string) =>
        query(`INSERT INTO rent_buddy_bookings(buddy_id,booking_date,start_time,duration_h,status,
      total_usd,reviewed_total_minor,package_id,category,group_size,rab_quote_version,rab_starts_at,rab_zone,
      rab_meeting_label,rab_terms_digest,rab_source_version,rab_proof_expires,rab_provider_version,rab_party_fence,
      rab_supersedes,rab_expected_generation,rab_expected_quote)
      VALUES ('${id}','2030-12-12','10:00',2,'requested',80,8000,${id === buddy ? "'" + pkg + "'" : "NULL"},'city',1,1,
      to_timestamp(${start}),'UTC','Station','${digest}',5,${start},1,'[0,0]','${winner}',2,1) RETURNING id;`);
      await assert.rejects(reissue(buddy), /cannot_reissue_quote/);
      await assert.rejects(
        query(
          `INSERT INTO rent_buddy_booking_payments(booking_id,currency,amount_minor,tip_minor,state) VALUES ('${winner}','USD',8000,0,'creating');`,
        ),
        /appointment_payment_review_required/,
      );
      const nextOffer = await reissue(replacement);
      const confirmReplacement = (actor: string, kind: string) =>
        query(`SELECT rab_quote_action('${actor}','${nextOffer}','${replacement}',1,2,
      '${kind}','second-${kind}',5,${start},1,'[0,0]');`);
      await assert.rejects(confirmReplacement(traveler, "confirm"), /buddy_consent_required/);
      await confirmReplacement(secondActor, "accept");
      const secondReceipt = JSON.parse(await confirmReplacement(traveler, "confirm")).receipt;
      assert.equal(secondReceipt.bookingId, winner);
      assert.equal(secondReceipt.offerId, nextOffer);
      assert.equal(secondReceipt.generation, 3);
      assert.equal(secondReceipt.quoteVersion, 1);
      await assert.rejects(
        query(
          `INSERT INTO rent_buddy_booking_payments(booking_id,currency,amount_minor,tip_minor,state) VALUES ('${nextOffer}','USD',9000,0,'creating');`,
        ),
        /appointment_payment_review_required/,
      );
      await query(
        `INSERT INTO rent_buddy_booking_payments(booking_id,currency,amount_minor,tip_minor,state) VALUES ('${nextOffer}','USD',8500,500,'creating');`,
      );
      assert.deepEqual(JSON.parse(await query(action(winner, "confirm", winner))), first);
    });
    it("freezes prospective turnover and honors the 384/385-second boundary", async () => {
      await query(`SELECT rab_set_turnover('${buddy}',2,0,265);`);
      const book = (time: string) => insert(time, "scheduled", 80).replace("2030-12-10", "2030-12-20");
      await query(book("08:00:00"));
      await query(`SELECT rab_set_turnover('${buddy}',3,120,0);`);
      await assert.rejects(
        query(`SELECT rab_set_turnover('${buddy}',2,0,0);`),
        /inventory_revision_conflict/,
      );
      await assert.rejects(query(book("10:06:24")), /rab_active_booking_no_overlap/);
      await query(book("10:06:25"));
      assert.equal(
        await query(
          "SELECT rab_buffer_after_s FROM rent_buddy_bookings WHERE booking_date='2030-12-20' AND start_time='08:00';",
        ),
        "265",
      );
    });
    it("reads real scoped facts through the checkout adapter and rejects wrong viewers and stale or restricted transport", async () => {
      const now = Math.floor(Date.now() / 1000),
        start = now + 36000;
      const request = appointmentTerms.parse({
        market: "Test",
        place_id: "station",
        service: "city",
        currency: "USD",
        start,
        end: start + 3600,
        radius_m: 100,
        party: 2,
        required: { "transport:car": 5 },
      });
      const key = requestDigest(request);
      const transport = { clearances: ["car"], seats: { car: 2 } };
      const global = {
        market: "Test",
        services: ["city"],
        market_open: true,
        verified: true,
        account_ok: true,
        transport,
      };
      const candidate = {
        id: buddy,
        market: "Test",
        services: ["city"],
        market_open: true,
        verified: true,
        account_ok: true,
        pair_ok: true,
        place_id: "station",
        place_label: "Station",
        time_zone: "UTC",
        covers_place: true,
        capacity: 2,
        distance_m: 100,
        availability_layers: [[[start, start + 3600]]],
        busy: [],
        attributes: {},
        appointment_transport: transport,
        eta_as_of: null,
        eta_s: null,
        completed: 0,
        failures: 0,
        quote_minor: 2500,
        currency: "USD",
      };
      const publish = (v: number, c: unknown) =>
        query(
          `SELECT rab_ingest_inventory('${traveler}','${key}',${v},${now},${start},'${JSON.stringify(request)}','${JSON.stringify([c])}');`,
        );
      const profile = (v: number, seats: number) =>
        query(`SELECT rab_publish_provider('${buddy}',${v},${now},${start},
      '${JSON.stringify({ ...global, transport: { clearances: ["car"], seats: { car: seats } } })}');`);
      const db = {
        rpc: async (name: string, { p_viewer, p_digest }: { p_viewer: string; p_digest: string }) => {
          assert.equal(name, "rab_read_inventory");
          const raw = await query(`SELECT rab_read_inventory('${p_viewer}','${p_digest}');`);
          return { data: raw ? JSON.parse(raw) : null, error: null };
        }, // whose offer it is and whose age was checked come from this database; it holds no bans, closed accounts, limits or dates of birth, so everybody's is open
        from: (table: string) => ({ select: () => ({ in: (_column: string, ids: string[]) => { const read = async (sql: string) => ({ error: null, data: JSON.parse(await query(sql)) }), list = `('${ids.join("','")}')`;
          if (table === "identity_verifications") return { order: () => ({ limit: () => read(`SELECT coalesce(json_agg(v ORDER BY v.created_at DESC),'[]') FROM identity_verifications v WHERE v.user_id IN ${list};`) }) };
          return table === "profiles" ? Promise.resolve({ error: null, data: ids.map((id) => ({ id, account_status: "active", user_account_states: [], date_of_birth: null })) }) : table === "rent_buddy_user_limits" ? Promise.resolve({ error: null, data: [] }) : read(`SELECT coalesce(json_agg(o),'[]') FROM (SELECT id,user_id FROM rent_buddy_profiles WHERE id IN ${list}) o;`); } }) }),
      } as unknown as SupabaseClient;
      await profile(10, 2);
      await publish(1, candidate);
      const search = await exactMatches(db, traveler, { appointment: request });
      assert.equal(search.status, 200);
      assert.ok(await appointmentProof(db, traveler, key, buddy));
      assert.equal(await appointmentProof(db, provider, key, buddy), null);
      await publish(2, { ...candidate, appointment_transport: { clearances: null, seats: { car: 2 } } });
      assert.equal(await appointmentProof(db, traveler, key, buddy), null);
      assert.equal(
        (await exactMatches(db, traveler, { appointment: request, sourceVersion: 1 })).status,
        409,
      );
      await publish(3, candidate);
      await profile(11, 1);
      assert.equal(await appointmentProof(db, traveler, key, buddy), null);
      await profile(12, 2);
      assert.equal((await appointmentProof(db, traveler, key, buddy))?.match.quoteMinor, 2500);
      await query("UPDATE rab_criteria_catalog SET active=false WHERE key='transport:car';");
      assert.equal(await appointmentProof(db, traveler, key, buddy), null);
      assert.equal((await exactMatches(db, traveler, { appointment: request })).status, 409);
      await query("UPDATE rab_criteria_catalog SET active=true WHERE key='transport:car';");
      for (let trial = 0; trial < 8; trial++) {
        const source = 12 + 2 * trial;
        const offer =
          await query(`INSERT INTO rent_buddy_bookings(buddy_id,booking_date,start_time,duration_h,status,
          total_usd,reviewed_total_minor,category,group_size,rab_quote_version,rab_starts_at,rab_zone,
          rab_meeting_label,rab_terms_digest,rab_source_version,rab_proof_expires,rab_provider_version,rab_party_fence)
          VALUES ('${buddy}',(to_timestamp(${start}) AT TIME ZONE 'UTC')::date,
          (to_timestamp(${start}) AT TIME ZONE 'UTC')::time,1,'requested',25,2500,'city',2,1,
          to_timestamp(${start}),'UTC','Station','${key}',3,${start},${source},'[0,0]') RETURNING id;`);
        const act = (kind: string, generation: number, rev: number, keySuffix = "") =>
          query(`SELECT rab_quote_action(
          '${kind === "confirm" ? traveler : provider}','${offer}','${buddy}',1,${generation},'${kind}',
          '${offer}-${kind}${keySuffix}',3,${start},${rev},'[0,0]');`);
        await act("accept", 0, source);
        const [confirm, loss] = await Promise.allSettled([act("confirm", 0, source), profile(source + 1, 1)]);
        assert.equal(loss.status, "fulfilled");
        if (confirm.status === "fulfilled") {
          await act("release", 1, source);
        } else {
          assert.match(String(confirm.reason), /stale_appointment_quote|inventory_refresh_required/);
        }
        await profile(source + 2, 2);
        if (confirm.status === "rejected") {
          await assert.rejects(act("confirm", 0, source + 2, "-after-restore"), /stale_appointment_quote/);
        }
      }
      await query(`INSERT INTO blocks VALUES('${traveler}','${provider}');`);
      assert.equal(await appointmentProof(db, traveler, key, buddy), null);
    });
    it("serializes confirmation and the offline cutoff in both lock orders", async () => {
      const fixtureMarket = "fixture-race-market";
      const service = "fixture-race-service";
      const [assignedOwner, replacementOwner] = [randomUUID(), randomUUID()];
      const providers = [randomUUID(), randomUUID()];
      const proofEnd = Date.parse("2041-01-01T00:00:00Z") / 1000;
      const facts = JSON.stringify({
        market: fixtureMarket,
        services: [service],
        account_ok: true,
        verified: true,
        market_open: true,
        transport: { clearances: [], seats: {} },
      });
      // This entire cluster is disposable. The production policy table stays empty.
      await query(`INSERT INTO profiles(id) VALUES ('${assignedOwner}'),('${replacementOwner}');
        INSERT INTO identity_verifications(user_id,status,provider_mode,is_over_18) VALUES ('${assignedOwner}','verified','live',true),('${replacementOwner}','verified','live',true);
        CREATE OR REPLACE FUNCTION rab_rescue_policy_at(p_market text,p_service text,p_at timestamptz)
        RETURNS TABLE(version bigint,wait_seconds integer,approval_reference text) LANGUAGE sql STABLE AS
        $$ SELECT 1::bigint,600,NULL::text WHERE p_market='${fixtureMarket}' AND p_service='${service}' $$;
        CREATE OR REPLACE FUNCTION rab_rescue_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS
        $$ SELECT coalesce(nullif(current_setting('test.rab_clock',true),'' )::timestamptz,'2040-01-01Z'::timestamptz) $$;`);
      for (const [index, id] of providers.entries()) {
        await query(`INSERT INTO rent_buddy_profiles(id,hourly_rate_usd,user_id) VALUES ('${id}',25,'${index ? replacementOwner : assignedOwner}');
          SELECT rab_publish_provider('${id}',1,1,${proofEnd},'${facts}');`);
      }
      const setClock = (t: number) =>
        `SET TIME ZONE 'UTC'; SET test.rab_clock='${new Date(t * 1000).toISOString()}';`;
      await query(`INSERT INTO rab_rescue_policies(market,service,version,wait_seconds,effective_from,approval_reference,prestart_cash)
        VALUES('${fixtureMarket}','${service}',1,1800,'2039-01-01','fixture only',true)`);
      for (const [index, winner] of ["confirm", "expiry", "confirm", "expiry", "cancel"].entries()) {
        const early=index>=2;
        const t = Date.parse("2040-01-01T10:00Z") / 1000 + index * 86400;
        const [original, replacement] = [randomUUID(), randomUUID()];
        const action = (id: string, alt: boolean, kind: string) => {
          const actor = kind === "confirm" ? traveler : alt ? replacementOwner : assignedOwner;
          const candidate = providers[alt ? 1 : 0];
          return `SELECT rab_quote_action('${actor}','${id}','${candidate}',${alt ? "1,2" : "1,0"},'${kind}','${id}-${kind}',1,${proofEnd},1,rab_read_party_fence('${traveler}','${candidate}'));`;
        };
        for (const [i, id] of [original, replacement].entries()) {
          const when = t + (early && !i ? 300 : i * 600),
            hours = 2 - i,
            candidate = providers[i],
            key = id.replaceAll("-", "").repeat(2);
          const terms = JSON.stringify({
            market: fixtureMarket,
            service,
            start: when,
            end: when + hours * 3600,
            required: {},
          });
          if(winner==="cancel" && i) break;
          if(early && i) {
            await query(setClock(t)+`SELECT rab_ingest_inventory('${traveler}','${key}',1,1,${proofEnd},'${terms}','[{"id":"${candidate}","time_zone":"UTC","eta_s":0,"eta_as_of":${t}}]')`);
            assert.equal(await query(setClock(t)+`SELECT extract(epoch FROM cutoff)::bigint FROM rab_late_rescues WHERE offer_id='${original}'`),String(t+1800));
            assert.equal(await query(setClock(t)+`SELECT extract(epoch FROM arrival_by)::bigint FROM rab_late_rescues WHERE offer_id='${original}'`),String(t+3600));
            await query(setClock(t)+`SELECT rab_prestart_wait('${traveler}','${original}',1,1,10)`);
            const signals=[{buddyId:candidate,termsDigest:key,proof:'a'.repeat(64),start:when,end:when+3600,reviewBy:t+600,totalMinor:2500,sourceVersion:1,providerVersion:1}];
            const publish=`SELECT rab_publish_rescue_signals('${traveler}','${original}',2,'${JSON.stringify(signals)}')`;
            assert.deepEqual(JSON.parse(await query(setClock(t)+publish)),[]);
            assert.deepEqual(JSON.parse(await query(setClock(t)+`SELECT rab_rescue_inbox('${assignedOwner}',NULL,NULL,NULL)`)),[]);
            assert.equal(JSON.parse(await query(setClock(t)+`SELECT rab_rescue_inbox('${replacementOwner}',NULL,NULL,NULL)`)).length,1);
            await query(setClock(t)+`SELECT rab_rescue_inbox('${replacementOwner}','${original}','${signals[0]!.proof}',true)`);
            assert.deepEqual(JSON.parse(await query(setClock(t)+publish)),[signals[0]!.proof]);
          }
          await query(
            setClock(t) +
              `SELECT rab_ingest_inventory('${traveler}','${key}',1,1,${proofEnd},'${terms}','[{"id":"${candidate}","time_zone":"UTC","eta_s":0,"eta_as_of":${t}}]');
            INSERT INTO rent_buddy_bookings(id,buddy_id,city,category,booking_date,start_time,duration_h,group_size,status,total_usd,
              reviewed_total_minor,rab_quote_version,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,rab_source_version,
              rab_proof_expires,rab_provider_version,rab_party_fence,expires_at,rab_rescue_of,rab_rescue_revision,payment_mode,deposit_usd,cash_balance_usd)
            VALUES ('${id}','${candidate}','${fixtureMarket}','${service}',to_timestamp(${when})::date,to_timestamp(${when})::time,${hours},1,'requested',
              ${hours * 25},${hours * 2500},1,to_timestamp(${when}),'UTC','Station','${key}',1,${proofEnd},1,
              rab_read_party_fence('${traveler}','${candidate}'),to_timestamp(${proofEnd}),${i ? "'" + original + "',"+(early?2:1) : "NULL,NULL"},'deposit_plus_cash',0,${hours*25});` +
              (early && i ? "" : action(id, Boolean(i), "accept")) +
              (i
                ? ""
                : action(original, false, "confirm") +
                  (winner==="cancel" ? `SELECT rab_quote_action('${assignedOwner}','${original}','${providers[0]}',1,1,'release','release-cash');`
                  : `SELECT rab_report_delay('${assignedOwner}','${original}',1,0,${early?'to_timestamp('+String(t+400)+')':'NULL'});`)),
          );
        }
        if(winner==="cancel"){
          const receiptCount=()=>query(`SELECT count(*) FROM rab_action_receipts WHERE booking_id='${original}';`);
          const before=await receiptCount();
          assert.equal(await query(`SELECT withdrawn FROM rab_late_rescues WHERE offer_id='${original}';`),'t');
          await query(`UPDATE rent_buddy_bookings SET cash_balance_confirmed_by_traveler=true WHERE id='${original}';`);
          assert.equal(await query(setClock(t+1799)+'SELECT rab_expire_late_rescues();'),'0');
          assert.equal(await query(setClock(t+1800)+'SELECT rab_expire_late_rescues();'),'1');
          assert.equal(await query(setClock(t+1801)+'SELECT rab_expire_late_rescues();'),'0');
          assert.equal(await query(`SELECT outcome||'/'||finance_state FROM rab_late_rescues WHERE offer_id='${original}';`),'closed/cash_review');
          assert.equal(await receiptCount(),before);
          continue;
        }
        const confirm = cluster!.session(),
          worker = cluster!.session();
        try {
          await confirm.query("BEGIN;" + setClock(t + 599));
          await worker.query("BEGIN;" + setClock(t + 600));
          if (winner === "confirm") {
            await confirm.query(action(replacement, true, "confirm"));
            assert.equal(await worker.query("SELECT rab_expire_late_rescues();"), "0");
            await confirm.query("COMMIT;");
            await worker.query("COMMIT;");
          } else {
            assert.equal(await worker.query("SELECT rab_expire_late_rescues();"), "1");
            const blocked = assert.rejects(
              confirm.query(action(replacement, true, "confirm")),
              /stale_appointment_quote|rescue_changed/,
            );
            await worker.query("COMMIT;");
            await blocked;
          }
          assert.equal(await query(setClock(t + 601) + "SELECT rab_expire_late_rescues();"), "0");
          assert.equal(
            await query(`SELECT outcome FROM rab_late_rescues WHERE offer_id='${original}';`),
            winner === "confirm" ? "replaced" : "closed",
          );
          assert.equal(
            await query(
              `SELECT count(*) FROM rent_buddy_bookings WHERE rab_request_id='${original}' AND status='scheduled';`,
            ),
            winner === "confirm" ? "1" : "0",
          );
        } finally {
          await Promise.all([confirm.close(), worker.close()]);
        }
      }
    });
  },
);
