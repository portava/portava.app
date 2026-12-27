/**
 * The location settings of a person, over PostgREST and the mounted routes, on the table as it is: with the column
 * defaults and CHECKs of production. A fake table hides what goes wrong here, because it has neither. The same goes for
 * the first save on the privacy page, of a passport setting and in a notification category.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import express from "express";

import { _setTestClient } from "../../lib/http.ts";
import { effectiveDiscoveryVisibility } from "../../lib/mapTravelers.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import locationPreferences from "../../routes/locationPreferences.ts";
import passportStamps from "../../routes/passportStamps.ts";
import profile from "../../routes/profile.ts";
import { effectivePulseVisibility, loadPreferences } from "../../services/location/LocationPermissionService.ts";
import { NotificationPreferenceService } from "../../services/notifications/NotificationPreferenceService.ts";
import { loadCollectionVisibility } from "../../services/passport/PassportProjectionService.ts";
import { LOCAL_DB_URL, exec, scalar, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

type Json = Record<string, any>;
const binary = process.env["TRIPS_LOCAL_POSTGREST"];
const proposal = (name: string) => readFileSync(new URL(`./proposals/${name}`, import.meta.url), "utf8");
const portOf = async (server: { address(): unknown }) => { await once(server as never, "listening"); return (server.address() as { port: number }).port; };
const CHOICES = ["city_only", "neighborhood", "venue_tagged", "exact_hidden", "no_location"] as const;

it("saving one location setting changes no other, and what is stored is a choice the page knows", { skip: !LOCAL_DB_URL }, () => onOwnCopy("location_row", async (database) => {
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const probe = createServer().listen(0, "127.0.0.1"); const restPort = await portOf(probe);
  await new Promise<void>((done) => probe.close(() => done()));
  const rest = `http://127.0.0.1:${restPort}`, secret = randomBytes(32).toString("hex");
  const signed = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 900 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env,
    PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon", PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(restPort), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");

  const people = new Set<string>();
  const person = (label: string) => { const id = seedUser(label); people.add(id); return id; };
  const db = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) } });
  db.auth.getUser = (async (id?: string) => ({ data: { user: id && people.has(id) ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null })) as typeof db.auth.getUser;
  _setTestClient(db, true); _setTestServiceClient(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  app.use("/api", locationPreferences, profile, passportStamps);
  const server = app.listen(0, "127.0.0.1");
  try {
    const api = `http://127.0.0.1:${await portOf(server)}/api`;
    const readable = () => fetch(`${rest}/location_preferences?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
    let ready = false;
    for (let i = 0; i < 100 && !ready && gateway.exitCode === null; i++) { ready = await readable(); if (!ready) await new Promise((done) => setTimeout(done, 50)); }
    assert.ok(ready, "Local database gateway is available");

    const call = async (who: string, method: "GET" | "PATCH" | "POST", path: string, body?: object) => {
      const r = await fetch(`${api}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
      return { status: r.status, body: await r.json() as Json };
    };
    const settings = async (who: string) => {
      const a = await call(who, "GET", "/me/location-preferences"); assert.equal(a.status, 200);
      const { modeDescriptions: _words, updatedAt: _at, ...own } = a.body; return own;
    };
    const save = (who: string, patch: object) => call(who, "PATCH", "/me/location-preferences", patch);
    const shown = { locationMode: "city_only", sharingPaused: false, pulseVisibility: null, discoveryVisibility: null, safeReturnEnabled: true, trustedCircleShare: false, hotelBlurEnabled: true };

    // Without a row, after the first change, and after signing up.
    const first = person("first_change");
    assert.deepEqual(await settings(first), shown);
    assert.equal((await save(first, { hotelBlurEnabled: false })).status, 200);
    assert.deepEqual(await settings(first), { ...shown, hotelBlurEnabled: false }, "only what was changed is different");
    assert.equal(scalar(`SELECT trusted_circle_share::text FROM location_preferences WHERE user_id='${first}'`), "false", "nothing is shared with the circle that was not switched on");

    const signedUp = person("signed_up");
    assert.equal((await call(signedUp, "POST", "/profile/ensure", { email: "signed_up@local.test" })).status, 200);
    assert.deepEqual(await settings(signedUp), shown);
    assert.equal((await save(signedUp, { trustedCircleShare: true, locationMode: "nearby" })).status, 200);
    assert.equal((await call(signedUp, "POST", "/profile/ensure", { email: "signed_up@local.test" })).status, 200);
    assert.deepEqual(await settings(signedUp), { ...shown, trustedCircleShare: true, locationMode: "nearby" }, "signing in again changes nothing");

    // A row that an older server left to the column defaults.
    const older = person("older_row");
    exec(`INSERT INTO location_preferences(user_id) VALUES('${older}')`);
    const read = await settings(older);
    assert.deepEqual([read.locationMode, read.pulseVisibility, read.discoveryVisibility], ["city_only", null, null], "words that the page has");
    const [row] = (await db.from("location_preferences").select("*").eq("user_id", older)).data as Json[];
    assert.equal(effectiveDiscoveryVisibility(row as never), "city_only", "the map shows this person by city, as the page says");
    assert.equal(effectivePulseVisibility(await loadPreferences(db, older)), "city_only", "and so does a post");

    // Hiding always works. For the other words the table has no room yet: that is said, and nothing changes.
    for (const key of ["pulseVisibility", "discoveryVisibility"]) {
      assert.equal((await save(first, { [key]: "no_location" })).status, 200, key);
      assert.equal((await settings(first))[key], "no_location");
      for (const word of CHOICES.slice(0, 4)) {
        const refused = await save(first, { [key]: word, hotelBlurEnabled: true });
        assert.equal(refused.status, 503, `${key} ${word}`);
        assert.match(refused.body.message, /can't be saved yet\. Nothing was changed/);
      }
      assert.deepEqual([(await settings(first))[key], (await settings(first)).hotelBlurEnabled], ["no_location", false]);
      assert.equal((await save(first, { [key]: null })).status, 200, key);
      assert.equal((await settings(first))[key], null);
    }

    // With the proposed update every choice can be saved, and a row left to the defaults is what the person was shown.
    exec(proposal("location_preference_words.sql"));
    for (const key of ["pulseVisibility", "discoveryVisibility"]) {
      for (const word of [...CHOICES, null]) {
        assert.equal((await save(first, { [key]: word })).status, 200, `${key} ${word}`);
        assert.equal((await settings(first))[key], word);
      }
    }
    const later = person("later_row");
    exec(`INSERT INTO location_preferences(user_id) VALUES('${later}')`);
    assert.deepEqual(await settings(later), shown);
    assert.throws(() => exec(`UPDATE location_preferences SET pulse_visibility='anything' WHERE user_id='${later}'`), /pulse_visibility_check/);

    // Its rollback refuses while such a choice stands, and otherwise brings the old words back and can be followed by the update again.
    assert.equal((await save(later, { pulseVisibility: "neighborhood" })).status, 200);
    assert.throws(() => exec(proposal("location_preference_words.rollback.sql")), /ROLLBACK REFUSED/);
    assert.equal((await save(later, { pulseVisibility: null })).status, 200);
    exec(proposal("location_preference_words.rollback.sql"));
    assert.equal((await save(later, { pulseVisibility: "neighborhood" })).status, 503);
    exec(proposal("location_preference_words.sql"));
    assert.equal((await save(later, { pulseVisibility: "neighborhood" })).status, 200);

    // The privacy page: opening it writes nothing, and a change writes only itself.
    const privacy = person("privacy");
    assert.equal((await call(privacy, "GET", "/me/privacy")).status, 200);
    assert.equal(scalar(`SELECT count(*)::text FROM profile_privacy_settings WHERE user_id='${privacy}'`), "0", "a page that was only opened chose nothing");
    exec(`INSERT INTO profile_privacy_settings(user_id, show_current_city) VALUES('${privacy}', false)`);
    assert.equal((await call(privacy, "PATCH", "/me/privacy", { allow_messages_from: "nobody" })).status, 200);
    assert.equal(scalar(`SELECT show_current_city::text || ' ' || allow_messages_from FROM profile_privacy_settings WHERE user_id='${privacy}'`), "false nobody");

    // The first passport setting leaves the memories as open as they were, and a later one leaves the row's own choice.
    const passport = person("passport");
    const stranger = async () => (await loadCollectionVisibility(db, passport, "public")).memories;
    assert.equal(await stranger(), true);
    assert.equal((await call(passport, "PATCH", "/me/passport/visibility-preferences", { showCityMap: false })).status, 200);
    assert.equal(await stranger(), true, "one switch does not close the memories");
    exec(`UPDATE passport_visibility_preferences SET memories_visible='circle' WHERE user_id='${passport}'`);
    assert.equal((await call(passport, "PATCH", "/me/passport/visibility-preferences", { showCityMap: true })).status, 200);
    assert.equal(await stranger(), false);

    // The first switch of a category keeps its digest, also when an older app sends all four. The next save counts as it is.
    const notices = new NotificationPreferenceService(db), reader = person("reader");
    const digest = async (category: string) => (await notices.getCategoryPreferences(reader)).find((c) => c.category === category)?.digestEnabled;
    const older4 = { inAppEnabled: true, pushEnabled: false, emailEnabled: false, digestEnabled: false };
    await notices.upsertCategoryPreferences(reader, "trips", { pushEnabled: false });
    await notices.upsertCategoryPreferences(reader, "pulse", older4);
    assert.deepEqual([await digest("trips"), await digest("pulse")], [true, true]);
    await notices.upsertCategoryPreferences(reader, "pulse", older4);
    await notices.upsertCategoryPreferences(reader, "trips", { inAppEnabled: false });
    assert.deepEqual([await digest("trips"), await digest("pulse")], [true, false]);
    assert.equal(scalar(`SELECT push_enabled::text || ' ' || in_app_enabled FROM notification_category_preferences WHERE user_id='${reader}' AND category='trips'`), "false false");
  } finally {
    server.close(); server.closeAllConnections();
    gateway.kill(); await ended;
    _setTestClient(null, false); _setTestServiceClient(null);
  }
}));
