/**
 * The meeting place a traveller chooses, from the booking to both people.
 *
 * The checkout asks for a place with every booking. POST /bookings kept it only
 * for an exact appointment or a layover, so for an ordinary request it was gone:
 * the traveller saw the city, and the Buddy never saw a place at all.
 *
 * Every case books through the real route, reads the stored row from another
 * connection, and then reads the booking back through every route the app shows
 * a booking from, as each of the two people. It runs twice, on two copies of the
 * migrated database: as released, and without the column rab_meeting_label (4202)
 * and the triggers that read it.
 *
 * The routes, supabase-js and PostgreSQL are real; PostgREST is
 * postgrestSqlBridge. All people are synthetic. Layovers are in
 * layoverBuddySpecialist.db.test.ts, which has the airport they need.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { specAliasRewrite } from "../../lib/specAliasRewrite.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.js";
import { buddyWorld } from "./bookingOwnerBuddyWorld.js";
import { HAVE_DB } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

type Row = Record<string, any>;
const PLACE = "Museum entrance, by the clock";
const NOTES = "Architecture and public squares";

for (const [name, hasColumn] of [["on the released schema", true], ["on a database without the column", false]] as const) {
  describe(`the meeting place of a Buddy booking, ${name}`, { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
    let w: World, pool: pg.Pool, bridge: Bridge, server: Server, origin: string;
    let traveler: string, buddy: string, stranger: string, profile: string;
    const people: Record<string, string> = {};

    async function person(label: string): Promise<string> {
      const id = randomUUID();
      await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
      await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,'Synthetic') ON CONFLICT(id) DO NOTHING", [id, `${label}_${id.slice(0, 8)}`]);
      await w.root.all("UPDATE public.profiles SET verification_level='id_verified' WHERE id=$1", [id]);
      await w.root.all("INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES ($1,'stripe','live','verified',true)", [id]);
      people[id] = id;
      return id;
    }

    before(async () => {
      w = await bookingOwnerWorld(hasColumn ? "place" : "placeless");
      if (!hasColumn) {
        // The triggers that read the column came with it or after it, so they go too.
        for (const { tgname } of await w.root.all<{ tgname: string }>(`SELECT t.tgname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE t.tgrelid='public.rent_buddy_bookings'::regclass AND NOT t.tgisinternal AND p.prosrc LIKE '%rab_meeting_label%'`))
          await w.root.all(`DROP TRIGGER ${tgname} ON public.rent_buddy_bookings`);
        await w.root.all("ALTER TABLE public.rent_buddy_bookings DROP COLUMN rab_meeting_label");
      }
      pool = new pg.Pool({ connectionString: w.url, max: 6 });
      const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
      const engine: BridgeEngine = {
        query: async (sql) => last(await pool.query(sql)).rows,
        async request(statements, role, claims) {
          const c = await pool.connect();
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
            let out: pg.QueryResult | undefined;
            for (const s of statements) out = last(await c.query(s));
            await c.query("COMMIT");
            const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
            return typeof v === "string" ? v : JSON.stringify(v ?? null);
          } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
        },
      };
      // Only this copy of the database is open for bookings; it is dropped at the end.
      await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('rent_buddy_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
      await w.root.all("INSERT INTO public.rent_buddy_city_rollouts(city,status) VALUES ('Testville','public_mvp')");
      traveler = await person("placetraveler"); buddy = await person("placebuddy"); stranger = await person("placestranger");
      profile = randomUUID();
      await w.root.all(`INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,verified,hourly_rate_usd)
        VALUES ($1,$2,'Synthetic Buddy','Testville','PT','active','active',true,20)`, [profile, buddy]);
      await w.root.all(`WITH party AS (INSERT INTO public.payment_parties(kind,profile_id) VALUES ('user',$1) RETURNING id)
        INSERT INTO public.rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled)
        SELECT id,'fake','fixture-'||id,'PT','USD','verified',true,true FROM party`, [buddy]);

      bridge = makeBridge(engine, { url: "https://meeting-place.invalid", tokens: () => people });
      _setTestServiceClient(bridge.client);
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
      app.use(specAliasRewrite);
      for (const route of ["rentABuddy", "rentABuddySpec"]) app.use("/api", (await import(`../../routes/${route}.js`)).default);
      server = createServer(app);
      await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      if (server) { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); }
      _setTestServiceClient(null as never);
      await new Promise((ok) => setTimeout(ok, 200)); // what the last request left behind
      await pool?.end();
      await w?.close();
    });

    async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }> {
      const res = await fetch(`${origin}/api${path}`, {
        method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as Row };
    }

    let day = 10;
    const date = () => new Date(Date.now() + day++ * 86_400_000).toISOString().slice(0, 10);
    /** What app/(rent-a-buddy)/checkout.tsx sends for a request without a start time. */
    const request = (over: Row = {}): Row => ({
      buddyId: profile, bookingDate: date(), durationH: 2, groupSize: 1, reviewedTotalMinor: 4000, city: "Testville",
      meetupLocation: PLACE, category: "city", notes: NOTES, acceptSafety: true, ...over,
    });
    async function book(over: Row = {}): Promise<string> {
      const made = await call(traveler, "POST", "/rent-a-buddy/bookings", request(over));
      assert.equal(made.status, 201, JSON.stringify([made.body, bridge.failed.slice(-3), bridge.unmodelled]));
      return made.body.booking.id;
    }
    const stored = async (id: string) => (await w.root.all<Row>("SELECT * FROM public.rent_buddy_bookings WHERE id=$1", [id]))[0]!;
    const count = () => w.root.one<number>("SELECT count(*)::int FROM public.rent_buddy_bookings");

    /** Where each person is shown this booking in `status`, and what the answer says about the place and the notes. */
    async function shown(id: string, status: string): Promise<Record<string, [unknown, unknown]>> {
      const from: Array<[string, string, string, string]> = [
        ["traveller: the booking page and the session screen", traveler, `/rent-a-buddy/bookings/${id}`, "booking"],
        ["traveller: my bookings", traveler, "/rent-a-buddy/bookings", "bookings"],
        ["traveller: the other list of my bookings", traveler, "/me/buddy-bookings", "bookings"],
        ["Buddy: the booking page and the session screen", buddy, `/rent-a-buddy/bookings/${id}`, "booking"],
        ["Buddy: sessions", buddy, `/me/buddy-requests?status=${status}&limit=50`, "requests"],
        ...(["requested", "pending"].includes(status)
          ? [["Buddy: requests", buddy, "/rent-a-buddy/dashboard/requests", "requests"]] as Array<[string, string, string, string]>
          : [["Buddy: Safety Tools", buddy, "/rent-a-buddy/me/requests", "requests"]] as Array<[string, string, string, string]>),
      ];
      const out: Record<string, [unknown, unknown]> = {};
      for (const [where, who, path, key] of from) {
        const r = await call(who, "GET", path);
        assert.equal(r.status, 200, `${where}: ${JSON.stringify(r.body)}`);
        const row = [r.body[key]].flat().find((b: Row) => b.id === id);
        assert.ok(row, `${where}: the booking is not in the answer`);
        out[where] = [row.meetingPlace ?? row.meeting_place ?? null, row.notes];
      }
      return out;
    }
    async function assertShown(id: string, status: string, place: string | null, notes: string | null): Promise<void> {
      const seen = await shown(id, status);
      assert.equal(Object.keys(seen).length, 6);
      assert.deepEqual(seen, Object.fromEntries(Object.keys(seen).map((where) => [where, [place, notes]])));
    }
    /** The row itself: the column where there is one, the first line of the notes where there is none. */
    async function assertStored(id: string, place: string, notes: string | null): Promise<Row> {
      const row = await stored(id);
      if (hasColumn) assert.deepEqual([row.rab_meeting_label, row.notes], [place, notes]);
      else assert.deepEqual(["rab_meeting_label" in row, row.notes], [false, `Public meeting place: ${place}\n${notes ?? ""}`]);
      return row;
    }

    it("is stored with a request that has no start time, and shown to both people until the session runs", async () => {
      const id = await book();
      const row = await assertStored(id, PLACE, NOTES);
      assert.equal(row.start_time, null);
      await assertShown(id, "requested", PLACE, NOTES);

      // It is still an ordinary request: the Buddy accepts and starts it with the ordinary buttons,
      // which refuse an exact appointment.
      for (const c of ["rab_quote_version", "rab_request_id", "rab_starts_at", "rab_zone", "rab_terms_digest"]) assert.equal(row[c], null, c);
      const accepted = await call(buddy, "POST", `/rent-a-buddy/bookings/${id}/accept`);
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
      assert.equal((await stored(id)).status, "scheduled");
      await assertShown(id, "scheduled", PLACE, NOTES);
      const started = await call(buddy, "POST", `/rent-a-buddy/bookings/${id}/start`);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal((await stored(id)).status, "in_progress");
      await assertShown(id, "in_progress", PLACE, NOTES);
      await assertStored(id, PLACE, NOTES);
    });

    it("is not shown to anybody else", async () => {
      const id = await book();
      const r = await call(stranger, "GET", `/rent-a-buddy/bookings/${id}`);
      assert.equal(r.status, 403);
      assert.doesNotMatch(JSON.stringify(r.body), /Museum/);
    });

    it("is stored without notes too, and the notes stay empty", async () => {
      const id = await book({ notes: undefined });
      await assertStored(id, PLACE, null);
      await assertShown(id, "requested", PLACE, null);
    });

    it("keeps one line of what was typed, without what PostgreSQL cannot store", async () => {
      const id = await book({ meetupLocation: "  Café Rossio,\n by the\0 fountain " });
      await assertStored(id, "Café Rossio, by the fountain", NOTES);
      await assertShown(id, "requested", "Café Rossio, by the fountain", NOTES);
    });

    it("a request without a place is taken, and nobody is shown one", async () => {
      const id = await book({ meetupLocation: undefined });
      assert.deepEqual([(await stored(id)).rab_meeting_label ?? null, (await stored(id)).notes], [null, NOTES]);
      await assertShown(id, "requested", null, NOTES);
    });

    it("goes along when the traveller books the same Buddy again", async () => {
      const first = await book();
      await w.root.all("UPDATE public.rent_buddy_bookings SET status='completed' WHERE id=$1", [first]);
      const again = await call(traveler, "POST", `/buddy-bookings/${first}/rebook`, { bookingDate: date() });
      assert.equal(again.status, 201, JSON.stringify(again.body));
      assert.notEqual(again.body.bookingId, first);
      await assertStored(again.body.bookingId, PLACE, NOTES);
      await assertShown(again.body.bookingId, "pending", PLACE, NOTES);
    });

    it("is stored by the short request to a Buddy as well", async () => {
      const made = await call(traveler, "POST", `/buddies/${profile}/request`, request());
      assert.equal(made.status, 201, JSON.stringify(made.body));
      await assertStored(made.body.booking.id, PLACE, NOTES);
      await assertShown(made.body.booking.id, "pending", PLACE, NOTES);
    });

    it("goes through the same policy check as the notes, because the Buddy reads it", async () => {
      const someone = await person("placepolicy"), before = await count();
      const refused = await call(someone, "POST", "/rent-a-buddy/bookings", request({ meetupLocation: "Rossio, and pay outside" }));
      assert.deepEqual([refused.status, refused.body.error], [400, "policy_violation"]);
      assert.equal(await count(), before);
      assert.deepEqual(await w.root.all("SELECT source_type, category FROM public.rent_buddy_policy_flags WHERE flagged_user_id=$1", [someone]),
        [{ source_type: "booking_note", category: "off_app_payment" }]);
      // Two harmless texts stay harmless: they are not read as one.
      const taken = await call(someone, "POST", "/rent-a-buddy/bookings", request({ notes: "Happy to pay", meetupLocation: "Outside the Louvre" }));
      assert.equal(taken.status, 201, JSON.stringify(taken.body));
    });

    if (hasColumn) it("an exact appointment keeps the label of its offer, and both people are shown it", async () => {
      const r = await buddyWorld(w), a = await r.appointment();
      try {
        for (const id of [a.traveler, a.providers[0]!]) {
          people[id] = id;
          const { status, body } = await call(id, "GET", `/rent-a-buddy/bookings/${a.booking}`);
          assert.equal(status, 200, JSON.stringify(body));
          assert.deepEqual([body.booking.meetingPlace, body.booking.quoteVersion, body.booking.timeZone], ["Station", 1, "UTC"]);
        }
      } finally { await r.stopApi(); }
    });
  });
}
