/**
 * A live share is served only while the whole grant behind it is current.
 *
 * The grant is five rows' worth of facts: the traveler, the share, the named
 * recipient, the session it belongs to, and the consent on the contact. The
 * product rule is `lib/locationPurposes.ts` (`safety_return`): "Only the
 * emergency contacts the traveler nominated, and only while a session is
 * active"; the hard cutoff is the header of `SafeReturnLiveShareService`.
 *
 * Everything here goes through the mounted routes with a controlled clock and a
 * store that can be stopped at a named statement. The store is a stand-in, so
 * these tests say what the server does with the answers it is given. They do not
 * prove database atomicity.
 *
 * Run: node --import tsx/esm --test src/test/safeReturnShareGrant.test.ts
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AREA, CONTACT, MINUTE, OTHER_CONTACT, OTHER_CONTACT_USER, OTHER_SESSION, OTHER_SESSION_CONTACT, OTHER_SHARE,
  OTHER_TRAVELER, OUTAGE, PRIVATE, RECIPIENT, SESSION, SHARE, SHARER, STRANGER, T0,
  ShareApp, clock, iso, readsArea, readsSharerProfile, seed, session, share, touching, withOtherSession, writing,
  type Answer, type Match, type Pause, type ShareStore,
} from "./helpers/safeReturnShareHarness.js";
import { SHARE_RECEIPTS, getRecipientView } from "../services/safeReturn/SafeReturnLiveShareService.js";
import { processExpiredLiveShares, processExpiredSessions } from "../lib/safeReturnScheduler.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";

let store: ShareStore;
let app: ShareApp;

async function use(next: ShareStore): Promise<void> {
  if (app) await app.close();
  store = next;
  app = await ShareApp.start(store);
}

beforeEach(async () => { clock.start(); await use(seed()); });
afterEach(async () => { await app.close(); clock.stop(); });

const theShare = () => store.row("safe_return_live_shares", SHARE);
const theSession = () => store.row("safe_return_sessions", SESSION);
const theContact = () => store.row("safe_return_contacts", CONTACT);
const events = (type: string) => store.rows("safe_return_events").filter((e) => e.event_type === type);

/** Nothing private, and no area, anywhere in the bytes that were sent. */
function assertWithheld(r: Answer, label = ""): void {
  assert.ok(r.status >= 400, `${label} expected a refusal, got ${r.status} ${r.text}`);
  assert.equal(r.body.share, undefined, label);
  assert.ok(!r.text.includes("Synthetic City"), `${label} the area left in a refusal: ${r.text}`);
}

function assertNothingPrivate(text: string): void {
  for (const [field, value] of Object.entries(PRIVATE)) {
    assert.ok(!text.includes(String(value)), `${field} must not be in ${text}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
describe("who may open a live share", () => {
  it("CONTROL: the named recipient of a current grant sees an area, and nothing else about the traveler", async () => {
    const r = await app.view();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.body.share).sort(), [
      "approximateArea", "areaFreshness", "areaObservedAt", "areaStatus", "expiresAt", "secondsRemaining", "sharingUserName", "shareId", "status",
    ].sort());
    assert.equal(r.body.share.approximateArea, AREA);
    assert.equal(r.body.share.areaStatus, "known");
    assert.equal(r.body.share.status, "active");
    assert.equal(r.body.share.secondsRemaining, 30 * 60);
    for (const key of ["lat", "lng", "district", "formatted", "emergencyNote", "contactPhone", "contactEmail"] as const) {
      assert.ok(!r.text.includes(String(PRIVATE[key])), `${key} must not reach the recipient`);
    }
  });

  it("the sharer is named by handle unless they opted in to showing a real name (lib/publicIdentity.ts)", async () => {
    const hidden = await app.view();
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.share.sharingUserName, "@qa_sharer");
    assertNothingPrivate(hidden.text);

    store.rows("profile_privacy_settings").push({ user_id: SHARER, show_real_name: true });
    const shown = await app.view();
    assert.equal(shown.body.share.sharingUserName, PRIVATE.realName, "an opt-in is honoured");
  });

  it("an unreadable name setting hides the name; an unreadable profile leaves the generic label", async () => {
    store.rows("profile_privacy_settings").push({ user_id: SHARER, show_real_name: true });
    store.fail(touching("profile_privacy_settings"));
    const settings = await app.view();
    assert.equal(settings.status, 200);
    assert.equal(settings.body.share.sharingUserName, "@qa_sharer");

    store.heal();
    store.fail(readsSharerProfile);
    const profile = await app.view();
    assert.equal(profile.status, 200, "a name is not worth refusing a safety view over");
    assert.equal(profile.body.share.sharingUserName, "A traveler");
  });

  it("CONTROL: the sharer's preview exists in the service and not on the recipient route", async () => {
    const preview = await getRecipientView(store as any, SHARE, SHARER);
    assert.ok("view" in preview, JSON.stringify(preview));
    assert.equal(preview.view.approximateArea, AREA);
    const overHttp = await app.view(SHARER);
    assert.equal(overHttp.status, 403);
    assertWithheld(overHttp);
  });

  // They were told "not an authorized recipient", "expired" or "no longer active" before: each says that there is such a share.
  for (const [name, change] of [
    ["open", () => {}],
    ["past its end", () => { theShare().expires_at = iso(T0 - 1); }],
    ["at its end", () => { theShare().expires_at = iso(T0); }],
    ["swept", () => { theShare().status = "expired"; theShare().expires_at = iso(T0 - 1); }],
    ["stopped", () => { theShare().status = "stopped"; }],
    ["without an end time", () => { theShare().expires_at = null; }],
    ["with an unreadable end time", () => { theShare().expires_at = "invalid"; }],
    ["of a closed session", () => { theSession().status = "safe"; }],
  ] as Array<[string, () => void]>) {
    it(`${name}: an unrelated account and another contact on the same session read what they read of a share that does not exist`, async () => {
      change();
      for (const viewer of [STRANGER, OTHER_TRAVELER, OTHER_CONTACT_USER]) {
        const r = await app.view(viewer), none = await app.view(viewer, OTHER_SHARE);
        assert.deepEqual([r.status, r.text], [404, none.text], `${viewer}: ${r.text}`);
        assertWithheld(r);
        assert.deepEqual(await getRecipientView(store as any, SHARE, viewer), { error: "not_found" });
      }
      assert.equal(theShare().status, name === "swept" ? "expired" : name === "stopped" ? "stopped" : "active", "nor does their question end it");
    });
  }

  it("a suspension closes the traveler's area until the suspension expires", async () => {
    const restriction = { user_id: SHARER, state: "suspended", expires_at: iso(T0 + MINUTE) };
    store.rows("user_account_states").push(restriction);
    assertWithheld(await app.view());
    clock.set(T0 + MINUTE);
    assert.equal((await app.view()).body.share.approximateArea, AREA);
    theSession().closed_at = iso(T0 + MINUTE);
    assertWithheld(await app.view());
  });

  it("withdrawing the contact's permission refuses; granting it again restores", async () => {
    theContact().can_receive_live_location = false;
    const refused = await app.view();
    assert.equal(refused.status, 403);
    assertWithheld(refused);
    theContact().can_receive_live_location = true;
    assert.equal((await app.view()).status, 200);
  });

  it("a removed contact loses the view, although the foreign key nulls the share's contact id", async () => {
    store.deleteContact(CONTACT);
    assert.equal(theShare().recipient_contact_id, null, "0167: ON DELETE SET NULL");
    assert.equal(theShare().recipient_user_id, RECIPIENT, "and the share still names them");
    const r = await app.view();
    assert.equal(r.status, 403, r.text);
    assertWithheld(r);
    await app.restart();
    assertWithheld(await app.view(), "after restart");
  });

  it("a contact reassigned to somebody else serves neither the old account nor the new one", async () => {
    theContact().contact_user_id = OTHER_CONTACT_USER;
    const before = await app.view(RECIPIENT);
    assert.equal(before.status, 403, before.text);
    assertWithheld(before);
    assert.equal((await app.view(OTHER_CONTACT_USER)).status, 404, "the share was never addressed to them, so they are not told of it");
  });

  it("a contact from another session does not authorize this share", async () => {
    withOtherSession(store);
    theShare().recipient_contact_id = OTHER_SESSION_CONTACT;
    const r = await app.view();
    assert.equal(r.status, 403, r.text);
    assertWithheld(r);
  });

  it("a session that belongs to another traveler does not authorize this share", async () => {
    theSession().user_id = OTHER_TRAVELER;
    const r = await app.view();
    assert.equal(r.status, 403, r.text);
    assertWithheld(r);
  });

  it("a session whose live sharing is off refuses its shares", async () => {
    theSession().live_share_enabled = false;
    const r = await app.view();
    assert.equal(r.status, 403, r.text);
    assertWithheld(r);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a session that ends takes its shares with it", () => {
  for (const [name, end] of [
    ["confirmed safe", () => app.confirm()],
    ["cancelled", () => app.cancel()],
  ] as const) {
    it(`${name}: the open share stops answering, also after a restart`, async () => {
      assert.equal((await app.view()).status, 200, "CONTROL: open before");
      assert.equal((await end()).status, 200);
      const r = await app.view();
      assert.equal(r.status, 404, r.text);
      assert.equal(r.body.message, "Live share has been stopped");
      assertWithheld(r);
      await app.restart();
      assertWithheld(await app.view(), "after restart");
    });
  }

  it("CONTROL: extending the timer, and missing it, both leave the share open", async () => {
    assert.equal((await app.extend(30)).status, 200);
    assert.equal((await app.view()).status, 200);

    theSession().timer_end_at = iso(T0 - 1000);
    await processExpiredSessions(store as any);
    assert.equal(theSession().status, "missed");
    const r = await app.view();
    assert.equal(r.status, 200, "a missed check-in is when the contact needs it most");
    assert.equal(r.body.share.approximateArea, AREA);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("unavailable, denied and unrecorded stay three answers", () => {
  for (const table of ["safe_return_live_shares", "safe_return_contacts", "safe_return_sessions"]) {
    it(`an unreadable ${table} is 503 and retryable, and the retry works`, async () => {
      store.fail((s) => s.kind === "select" && s.touches.includes(table));
      const r = await app.view();
      assert.equal(r.status, 503, r.text);
      assert.equal(r.body.error, "degraded_unavailable");
      assert.equal(r.body.retryable, true);
      assertWithheld(r);
      store.heal();
      assert.equal((await app.view()).status, 200);
    });
  }

  it("an unreadable area is said to be unavailable; a missing one is said to be unknown", async () => {
    store.fail(readsArea);
    const unreadable = await app.view();
    assert.equal(unreadable.status, 200);
    assert.equal(unreadable.body.share.areaStatus, "unavailable");
    store.heal();
    store.rows("user_location_state").length = 0;
    const unrecorded = await app.view();
    assert.equal(unrecorded.status, 200);
    assert.equal(unrecorded.body.share.areaStatus, "none_recorded");
  });

  it("a share that does not exist is 404", async () => {
    store.rows("safe_return_live_shares").length = 0;
    const r = await app.view();
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "not_found");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the expiry instant", () => {
  const EXPIRES = T0 + 30 * MINUTE;

  it("the share is open a millisecond before expiry and closed at the exact cutoff", async () => {
    clock.set(EXPIRES - 1);
    const before = await app.view();
    assert.equal(before.status, 200);
    assert.equal(before.body.share.secondsRemaining, 0);
    assert.deepEqual(await processExpiredLiveShares(store as any), { swept: true, ok: 0, noMatch: 0, unavailable: 0 });

    // The moment itself counts as ended everywhere, as for a timer (owner, 27 December 2026): the gate, the service and the sweep.
    clock.set(EXPIRES);
    const after = await app.view();
    assert.equal(after.status, 404);
    assert.equal(after.body.message, "Live share has expired");
    assertWithheld(after);
    assert.deepEqual(await getRecipientView(store as any, SHARE, RECIPIENT), { error: "expired" });
  });

  it("the sweep ends a share at the moment itself, and the sender no longer reads it as open", async () => {
    clock.set(EXPIRES);
    assert.deepEqual((await app.request("GET", `/me/safe-return/sessions/${SESSION}/live-shares`, SHARER)).body.shares, []);
    assert.equal(theShare().status, "active", "not by reading the list");
    assert.equal((await processExpiredLiveShares(store as any)).ok, 1);
    assert.equal(theShare().status, "expired");
  });

  it("a share whose end comes while the area is being read is refused at the moment itself", async () => {
    const paused = store.pause(readsArea);
    const pending = app.view();
    await paused.reached;
    clock.set(EXPIRES);
    paused.release();
    const r = await pending;
    assert.deepEqual([r.status, r.body.message], [404, "Live share has expired"]);
    assertWithheld(r);
  });

  it("checks the caller before disclosing an ended share or attempting cleanup", async () => {
    const initial = await app.view(STRANGER); // the answer for a share that does not exist
    assert.equal(initial.status, 404);
    for (const status of ["stopped", "expired", "active"]) {
      theShare().status = status;
      if (status === "active") clock.set(EXPIRES + 1);
      const response = await app.view(STRANGER);
      assert.deepEqual([response.status, response.body], [initial.status, initial.body]);
      assertWithheld(response);
      assert.deepEqual(await getRecipientView(store as any, SHARE, STRANGER), { error: "not_found" });
      assert.equal(theShare().status, status);
    }
  });

  it("closes the service preview at the exact cutoff, before the next sweep", async () => {
    clock.set(EXPIRES);
    assert.deepEqual(await getRecipientView(store as any, SHARE, SHARER), { error: "expired" });
  });

  it("a late sweep changes the row and not the answer", async () => {
    clock.set(EXPIRES + 10 * MINUTE);
    assertWithheld(await app.view(), "unswept");
    assert.equal(theShare().status, "active", "the gate did not wait for the sweep");
    assert.equal((await processExpiredLiveShares(store as any)).ok, 1);
    assert.equal(theShare().status, "expired");
    await app.restart();
    assertWithheld(await app.view(), "swept, after restart");
  });

  it("CONTROL: a refresh inside the window is served, and counts down from the moment it is answered", async () => {
    const paused = store.pause(readsArea);
    const pending = app.view();
    await paused.reached;
    clock.set(T0 + 10 * MINUTE);
    paused.release();
    const r = await pending;
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.share.approximateArea, AREA);
    assert.equal(r.body.share.secondsRemaining, 20 * 60, "not the 30 minutes left when the request arrived");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a grant that ends while the view is being read", () => {
  /** The handler's last read of the grant, after the area and the name are already in hand. */
  function lastGrantRead(): Match {
    let sawName = false;
    return (s) => {
      if (readsSharerProfile(s)) sawName = true;
      return sawName && s.kind === "select" && s.touches.includes("safe_return_live_shares");
    };
  }

  const stops: Array<[string, () => Match]> = [
    ["the area read", () => readsArea],
    ["the name read", () => readsSharerProfile],
    ["the last grant read", lastGrantRead],
  ];

  const ends: Array<[string, () => Promise<unknown> | void]> = [
    ["the share expires", () => clock.set(T0 + 30 * MINUTE + 1)],
    ["the share is stopped", async () => assert.equal((await app.stopShare()).status, 200)],
    ["the session is confirmed safe", async () => assert.equal((await app.confirm()).status, 200)],
    ["the session is cancelled", async () => assert.equal((await app.cancel()).status, 200)],
    ["the contact's permission is withdrawn", () => { theContact().can_receive_live_location = false; }],
    ["the contact is removed", () => store.deleteContact(CONTACT)],
    ["the traveler is suspended", () => { store.rows("user_account_states").push({ user_id: SHARER, state: "suspended", expires_at: null }); }],
    ["the recipient is suspended", () => { store.rows("user_account_states").push({ user_id: RECIPIENT, state: "suspended", expires_at: null }); }],
    ["the contact is reassigned", () => { theContact().contact_user_id = OTHER_CONTACT_USER; }],
  ];

  async function holding(paused: Pause, pending: Promise<Answer>): Promise<void> {
    const first = await Promise.race([paused.reached.then(() => null), pending]);
    assert.equal(first, null, `the view answered before reaching that read: ${first?.status} ${first?.text}`);
  }

  for (const [where, match] of stops) {
    for (const [what, end] of ends) {
      it(`${what} during ${where}: neither the first answer nor the retry carries the area`, async () => {
        const paused = store.pause(match());
        const pending = app.view();
        await holding(paused, pending);
        await end();
        paused.release();
        assertWithheld(await pending, "first answer");
        assertWithheld(await app.view(), "retry");
        await app.restart();
        assertWithheld(await app.view(), "after restart");
      });
    }
  }

  it("does not send a previous traveler's area under a reassigned grant", async () => {
    const paused = store.pause(lastGrantRead());
    const pending = app.view();
    await holding(paused, pending);
    theShare().user_id = OTHER_TRAVELER;
    theSession().user_id = OTHER_TRAVELER;
    paused.release();
    assertWithheld(await pending);
    const current = await app.view();
    assert.equal(current.status, 200);
    assert.ok(!current.text.includes("Synthetic City"));
  });

  it("refuses an unreadable expiry without treating it as an unlimited grant", async () => {
    theShare().expires_at = "invalid";
    const r = await app.view();
    assertWithheld(r);
    assert.equal(r.status, 503);
  });

  it("a share without an end time opens nothing, however new it is", async () => {
    theShare().expires_at = null;
    const r = await app.view();
    assert.equal(r.status, 404, r.text);
    assertWithheld(r);
    assert.deepEqual(await getRecipientView(store as any, SHARE, RECIPIENT), { error: "expired" });
    assert.deepEqual(await getRecipientView(store as any, SHARE, SHARER), { error: "expired" });
    assert.equal(theShare().status, "active", "a read ends nothing by itself and invents no time");
    assert.equal(theShare().expires_at, null);
  });

  it("an end time taken away while the area is being read drops the area", async () => {
    const paused = store.pause(lastGrantRead());
    const answer = app.view();
    await paused.reached;
    theShare().expires_at = null;
    paused.release();
    assertWithheld(await answer);
  });

  it("refuses an invalid state returned by the last grant read", async () => {
    const paused = store.pause(lastGrantRead());
    const pending = app.view();
    await holding(paused, pending);
    theShare().status = "unknown";
    paused.release();
    assertWithheld(await pending);
  });

  it("time is read after the last grant read returns, not when it is sent", async () => {
    const match = lastGrantRead();
    const paused = store.pause(match, "after");
    const pending = app.view();
    await holding(paused, pending);
    clock.set(T0 + 30 * MINUTE + 1);
    paused.release();
    assertWithheld(await pending);
  });

  it("an unreadable last grant read is unavailable, not a denial and not a view", async () => {
    store.fail(lastGrantRead());
    const r = await app.view();
    assert.equal(r.status, 503, r.text);
    assertWithheld(r);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/** A start that may have been stored: the traveler is sent to their live shares, and never told that sharing failed. */
function assertUnconfirmed(r: Answer): void {
  assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], r.text);
  assert.equal(r.body.message, "We could not confirm that sharing started. It may be on, but your contact has not been told. " +
    "Your earlier share may have ended too. Check your live shares.");
}

describe("starting a share", () => {
  beforeEach(() => { store.rows("safe_return_live_shares").length = 0; });
  const shares = () => store.rows("safe_return_live_shares");

  const reviewed = (recipient: string | null) => app.request("POST",
    `/me/safe-return/sessions/${SESSION}/live-share/start`, SHARER,
    { recipientContactId: CONTACT, reviewedRecipientUserId: recipient });

  const keyed = (body: Record<string, unknown> = {}) => app.request("POST",
    `/me/safe-return/sessions/${SESSION}/live-share/start`, SHARER,
    { reviewedShare: { recipientContactId: CONTACT, reviewedRecipientUserId: RECIPIENT, requestId: OTHER_SHARE, durationMinutes: 35, recoverOnly: false, ...body } });

  it("a keyed request needs the reviewed recipient and a valid request id", async () => {
    assert.equal((await keyed({ reviewedRecipientUserId: undefined })).status, 400);
    assert.equal((await keyed({ requestId: "bad" })).status, 400);
    assert.equal(shares().length, 0);
  });

  it("a missing receipt command never falls back to inserting a fresh share: a first request started nothing, a repeated one is unconfirmed", async () => {
    const first = await keyed();
    assert.deepEqual([first.status, first.body.error, first.body.reason], [409, "conflict", "not_started"], first.text);
    const again = await keyed({ recoverOnly: true });
    assert.equal(again.status, 503, again.text);
    for (const r of [first, again]) assertWithheld(r);
    assert.equal(shares().length, 0);
    assert.equal(store.rows("notifications").length, 0);
  });

  it("the contacts of a session offer receipts only on a database with exactly the receipt command", async () => {
    const offered = async () => {
      const r = await app.request("GET", `/me/safe-return/sessions/${SESSION}/contacts`, SHARER);
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.contacts.length > 0, true);
      return r.body.shareReceipts;
    };
    const ledger = store.rows("schema_migration_ledger");
    assert.equal(await offered(), undefined, "4452 is not applied");
    ledger.push({ filename: SHARE_RECEIPTS.filename, checksum: "another file of that name" });
    assert.equal(await offered(), undefined);
    ledger[0]!.checksum = SHARE_RECEIPTS.checksum;
    assert.equal(await offered(), true);
    store.fail((s) => s.table === "schema_migration_ledger");
    assert.equal(await offered(), undefined, "a ledger that cannot be read offers nothing, and the contacts stay readable");
    ledger.length = 0;
  });

  it("the older keyed form, and both forms together, are refused before anything is stored", async () => {
    installReceipts();
    const old = { recipientContactId: CONTACT, reviewedRecipientUserId: RECIPIENT, durationMinutes: 35, requestId: OTHER_SHARE };
    const both = { recipientContactId: CONTACT, reviewedShare: { ...old, recoverOnly: false } };
    for (const body of [old, { ...old, recoverOnly: true }, both]) {
      const r = await app.request("POST", `/me/safe-return/sessions/${SESSION}/live-share/start`, SHARER, body);
      assert.equal(r.status, 400, r.text);
    }
    assert.deepEqual([shares().length, store.rows("notifications").length], [0, 0]);
  });

  /** The receipt command over this store. Any other function stays "not installed", as in the harness. */
  function installReceipts(): { calls: Array<Record<string, any>>; lose: number; outcome?: string } {
    const command: { calls: Array<Record<string, any>>; lose: number; outcome?: string } = { calls: [], lose: 0 };
    const other = store.rpc.bind(store);
    const issued = new Map<string, Record<string, any>>();
    Object.assign(store, { rpc: async (name: string, args: Record<string, any>) => {
      if (name !== "safe_return_start_live_share") return other();
      command.calls.push(args);
      const known = issued.get(args.p_request_id);
      const outcome = command.outcome ?? (known ? known.status === "active" ? "replayed" : "ended" : args.p_recover_only ? "receipt_missing" : "ok");
      if (outcome === "ok") {
        for (const s of shares()) if (s.status === "active") s.status = "stopped"; // the replacement rule
        const row = store.insertRow("safe_return_live_shares", { ...share({ id: undefined }), started_at: iso(T0), expires_at: iso(T0 + args.p_minutes * MINUTE) });
        issued.set(args.p_request_id, row);
      }
      if (command.lose > 0) { command.lose -= 1; return { data: null, error: { ...OUTAGE, details: `row of ${RECIPIENT}` } }; }
      const row = issued.get(args.p_request_id);
      return { data: [{ outcome, share: outcome === "ok" || outcome === "replayed" ? structuredClone(row) : null }], error: null };
    } });
    return command;
  }
  const pushes = () => store.rows("notification_delivery_attempts").filter((a) => a.channel === "push");
  const told = () => store.rows("notifications").map((n) => [n.user_id, n.action_url]);
  const toldOf = (id: string) => [[RECIPIENT, `/safe-return/${id}`]];

  it("a keyed retry returns the same receipt without trying to notify twice", async () => {
    const command = installReceipts();
    const first = await keyed();
    assert.equal(first.status, 201, first.text);
    assert.equal(first.body.recipientNotified, true);
    assert.equal(first.body.replayed, false);
    assert.deepEqual([told(), pushes().length], [toldOf(first.body.share.id), 1]);
    for (const recoverOnly of [true, true]) {
      const retry = await keyed({ recoverOnly });
      assert.equal(retry.status, 200, retry.text);
      assert.deepEqual(retry.body.share, first.body.share);
      assert.equal(retry.body.requestId, OTHER_SHARE);
      assert.equal(retry.body.replayed, true);
      assert.equal(retry.body.recipientNotified, true, "the stored notice is the proof");
      assertNothingPrivate(retry.text);
    }
    const args = { p_session_id: SESSION, p_user_id: SHARER, p_contact_id: CONTACT, p_recipient: RECIPIENT, p_minutes: 35, p_request_id: OTHER_SHARE };
    assert.deepEqual(command.calls, [false, true, true].map((p_recover_only) => ({ ...args, p_recover_only })));
    assert.deepEqual([told().length, pushes().length, shares().length], [1, 1, 1], "one notice and one push, however often it is asked");
  });

  it("the start was stored but the server stopped before the notice: the retry tells the contact, once", async () => {
    store.rows("safe_return_live_shares").push(share());
    installReceipts();
    store.fail((s) => s.table === "safe_return_live_shares" && s.kind === "select");
    const first = await keyed();
    assert.equal(first.status, 503, first.text);
    assert.deepEqual([told(), pushes().length], [[], 0]);
    store.heal();
    const open = shares().filter((s) => s.status === "active");
    assert.equal(open.length, 1, "the earlier share is over, so this one is all the contact has");
    for (let i = 0; i < 2; i++) {
      const retry = await keyed({ recoverOnly: true });
      assert.deepEqual([retry.status, retry.body.replayed, retry.body.recipientNotified, retry.body.share.id], [200, true, true, open[0]!.id], retry.text);
      assert.deepEqual([told(), pushes().length], [toldOf(open[0]!.id), 1]);
    }
  });

  it("the database's answer to a keyed start is lost: its receipt is read, and the contact is told in the same request", async () => {
    const command = installReceipts();
    command.lose = 1;
    const r = await keyed();
    assert.deepEqual([r.status, r.body.replayed, r.body.recipientNotified], [200, true, true], r.text);
    assert.deepEqual(command.calls.map((c) => c.p_recover_only), [false, true], "the second question can only read");
    assert.deepEqual([told(), pushes().length, shares().length], [toldOf(r.body.share.id), 1, 1]);
  });

  it("a keyed start that never arrived is unconfirmed, not refused, and is not sent again", async () => {
    const command = installReceipts();
    command.outcome = "receipt_missing";
    command.lose = 1;
    const r = await keyed();
    assert.equal(r.status, 503, r.text);
    assert.deepEqual([shares().length, told().length], [0, 0]);
    assert.ok(command.calls.slice(1).every((c) => c.p_recover_only === true));
  });

  it("a retry that meets the first attempt's notice while it is being stored adds neither a notice nor a push", async () => {
    installReceipts();
    const gate = store.pause(writing("notifications", "insert"), "after");
    const first = keyed();
    await gate.reached;
    const retry = await keyed({ recoverOnly: true }).finally(gate.release);
    assert.equal((await first).body.recipientNotified, true);
    assert.deepEqual([retry.status, retry.body.recipientNotified, retry.body.recipientNoticeReason], [200, null, "previous_delivery_unknown"],
      `the first attempt had not decided its push yet: ${retry.text}`);
    assert.deepEqual([told().length, pushes().length], [1, 1]);
    assert.equal((await keyed({ recoverOnly: true })).body.recipientNotified, true, "now the push is recorded");
    assert.deepEqual([told().length, pushes().length], [1, 1]);
  });

  it("the notice was stored but its push was never decided: a retry does not say that the contact was told, and sends no push", async () => {
    installReceipts();
    const route = NotificationRouter.prototype.route;
    NotificationRouter.prototype.route = async () => { throw new Error("the server stopped here"); };
    try { assert.equal((await keyed()).status, 201); } finally { NotificationRouter.prototype.route = route; }
    assert.deepEqual([told().length, pushes().length], [1, 0]);
    // Neither another channel's record of this notice nor a push of another notice says anything about this push.
    const [notice] = store.rows("notifications");
    store.rows("notification_delivery_attempts").push(
      { id: "attempt-email", notification_id: notice!.id, user_id: RECIPIENT, channel: "email", status: "suppressed" },
      { id: "attempt-other", notification_id: "another-notice", user_id: RECIPIENT, channel: "push", status: "sent" });
    for (let i = 0; i < 2; i++) {
      const retry = await keyed({ recoverOnly: true });
      assert.deepEqual([retry.status, retry.body.replayed, retry.body.recipientNotified, retry.body.recipientNoticeReason],
        [200, true, null, "previous_delivery_unknown"], retry.text);
      assert.deepEqual([told().length, pushes().map((a) => a.id)], [1, ["attempt-other"]]);
    }
  });

  it("a push record that cannot be read is not taken for one", async () => {
    installReceipts();
    assert.equal((await keyed()).status, 201);
    store.fail((s) => s.table === "notification_delivery_attempts" && s.kind === "select");
    const retry = await keyed({ recoverOnly: true });
    assert.deepEqual([retry.status, retry.body.recipientNotified, retry.body.recipientNoticeReason], [200, null, "previous_delivery_unknown"], retry.text);
    store.heal();
    assert.equal((await keyed({ recoverOnly: true })).body.recipientNotified, true);
    assert.deepEqual([told().length, pushes().length], [1, 1]);
  });

  it("a retry whose notice cannot be stored or looked up does not say that the contact was not told", async () => {
    installReceipts();
    assert.equal((await keyed()).status, 201);
    store.fail(touching("notifications"));
    const retry = await keyed({ recoverOnly: true });
    assert.deepEqual([retry.status, retry.body.recipientNotified, retry.body.recipientNoticeReason], [200, null, "previous_delivery_unknown"], retry.text);
  });

  it("a refused keyed start names which refusal it was", async () => {
    const command = installReceipts();
    for (const [outcome, reason] of [["ended", "ended"], ["receipt_missing", "receipt_missing"], ["request_changed", "request_changed"],
      ["contact_not_found", "contact_changed"], ["not_permitted", "contact_changed"], ["session_closed", "not_started"], ["not_enabled", "not_started"]] as const) {
      command.outcome = outcome;
      const r = await keyed({ recoverOnly: true });
      assert.deepEqual([r.status, r.body.error, r.body.reason], [409, "conflict", reason], `${outcome}: ${r.text}`);
    }
    theContact().contact_user_id = OTHER_CONTACT_USER;
    const reassigned = await keyed();
    assert.deepEqual([reassigned.status, reassigned.body.reason], [409, "contact_changed"], reassigned.text);
    assert.deepEqual([shares().length, told().length], [0, 0]);
  });

  it("the start event names the share and not the contact's account", async () => {
    const r = await app.startShare();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(events("live_share_started").map((e) => e.metadata), [{ shareId: r.body.share.id, durationMinutes: 30 }]);
  });

  for (const [expected, actual] of [[RECIPIENT, OTHER_CONTACT_USER], [RECIPIENT, null], [null, OTHER_CONTACT_USER]] as const) {
    it(`a contact changed after selection (${expected} -> ${actual}) cannot start sharing`, async () => {
      theContact().contact_user_id = expected;
      const picked = await app.request("GET", `/me/safe-return/sessions/${SESSION}/contacts`, SHARER);
      const choice = picked.body.contacts.find((c: {id: string}) => c.id === CONTACT);
      assert.equal(choice.contactUserId, expected);
      theContact().contact_user_id = actual;
      const result = await reviewed(choice.contactUserId);
      assert.equal(result.status, 409, result.text);
      assertWithheld(result);
      assertNothingPrivate(result.text);
      assert.equal(shares().length, 0);
      assert.equal(events("live_share_started").length, 0);
      assert.equal(store.rows("notifications").length, 0);
    });
  }

  for (const recipient of [RECIPIENT, null]) {
    it(`a reviewed start acknowledges the exact session, contact and recipient (${recipient})`, async () => {
      theContact().contact_user_id = recipient;
      const result = await reviewed(recipient);
      assert.equal(result.status, 201, result.text);
      const { id, sessionId, recipientContactId, recipientUserId } = result.body.share;
      assert.deepEqual([id, sessionId, recipientContactId, recipientUserId], [shares()[0]!.id, SESSION, CONTACT, recipient]);
      assert.equal(result.body.recipientNotified, recipient !== null);
      assert.equal(events("live_share_started").length, 1);
      assertNothingPrivate(result.text);
    });
  }

  it("a stored share that is not the reviewed one is unconfirmed, and nobody is notified", async () => {
    const insertRow = store.insertRow.bind(store);
    store.insertRow = (table, row) => insertRow(table, table === "safe_return_live_shares" ? { ...row, recipient_user_id: OTHER_CONTACT_USER } : row);
    assertUnconfirmed(await reviewed(RECIPIENT));
    assert.equal(shares().length, 1);
    assert.equal(store.rows("notifications").length, 0);
  });

  for (const status of ["pending", "active", "missed"]) {
    it(`CONTROL: a session that is ${status} can start one, and the recipient can open it`, async () => {
      theSession().status = status;
      const r = await app.startShare();
      assert.equal(r.status, 201, r.text);
      assert.equal(r.body.recipientNotified, true);
      assert.equal(shares().length, 1);
      assert.deepEqual(
        [shares()[0]!.id, shares()[0]!.status, shares()[0]!.session_id, shares()[0]!.recipient_contact_id],
        [r.body.share.id, "active", SESSION, CONTACT],
      );
      assert.equal((await app.view(RECIPIENT, r.body.share.id)).status, 200);
      assertNothingPrivate(r.text);
    });
  }

  for (const status of ["safe", "cancelled"]) {
    it(`a session that is ${status} cannot start one: no row, and nobody is told`, async () => {
      Object.assign(theSession(), { status, closed_at: iso(T0) });
      const r = await app.startShare();
      assert.equal(r.status, 404, r.text);
      assert.equal(r.body.error, "not_found");
      assert.equal(shares().length, 0);
      assert.equal(store.rows("notifications").length, 0);
    });
  }

  it("a contact from another session, one without permission and an unreadable one are three refusals", async () => {
    withOtherSession(store);
    shares().length = 0;
    assert.equal((await app.startShare(OTHER_SESSION_CONTACT)).status, 404);
    theContact().can_receive_live_location = false;
    assert.equal((await app.startShare()).status, 403);
    theContact().can_receive_live_location = true;
    store.fail(touching("safe_return_contacts"));
    assert.equal((await app.startShare()).status, 503);
    assert.equal(shares().length, 0);
    assert.equal(store.rows("notifications").length, 0);
  });

  it("another traveler cannot start one on this session", async () => {
    assert.equal((await app.startShare(CONTACT, SESSION, OTHER_TRAVELER)).status, 404);
    assert.equal(shares().length, 0);
  });

  it("an insert without an answer is unconfirmed, not failed; it leaves no row and tells nobody", async () => {
    store.fail(writing("safe_return_live_shares", "insert"));
    assertUnconfirmed(await app.startShare());
    assert.equal(shares().length, 0);
    assert.equal(store.rows("notifications").length, 0);
  });

  // The session and the contact are read before the insert, so either can change while it is on its way.
  const contactRead: Match = (s) => s.table === "safe_return_contacts" && s.kind === "select";
  const during = async (change: () => void) => {
    const gate = store.pause(contactRead, "after");
    const starting = app.startShare();
    await gate.reached;
    change();
    gate.release();
    return starting;
  };
  for (const [name, change] of [
    ["the session is confirmed safe", () => { Object.assign(theSession(), { status: "safe", closed_at: iso(T0) }); }],
    ["the session is cancelled", () => { Object.assign(theSession(), { status: "cancelled", closed_at: iso(T0) }); }],
    ["live sharing is switched off", () => { theSession().live_share_enabled = false; }],
    ["the contact's permission is withdrawn", () => { theContact().can_receive_live_location = false; }],
    ["the contact is reassigned", () => { theContact().contact_user_id = OTHER_CONTACT_USER; }],
    ["the contact is removed", () => { store.deleteContact(CONTACT); }],
  ] as Array<[string, () => void]>) {
    it(`${name} while a share is starting: a conflict, a stopped share and no notice`, async () => {
      const r = await during(change);
      assert.equal(r.status, 409, r.text);
      assertWithheld(r);
      assertNothingPrivate(r.text);
      assert.deepEqual(shares().map((s) => s.status), ["stopped"]);
      assert.equal(store.rows("notifications").length, 0);
      assert.equal((await app.view(RECIPIENT, shares()[0]!.id)).status >= 400, true);
    });
  }

  const rereadsGrant: Match = (s) => s.table === "safe_return_live_shares" && s.kind === "select";
  it("a grant that cannot be read back is not confirmed and not announced; it stays open, and can be found and stopped", async () => {
    store.fail(rereadsGrant);
    const r = await app.startShare();
    assert.equal(r.status, 503, r.text);
    assert.match(r.body.message, /could not confirm that sharing started\. It may be on, but your contact has not been told/);
    assert.deepEqual(shares().map((s) => s.status), ["active"]);
    assert.equal(store.rows("notifications").length, 0);
    store.heal();
    const listed = await app.request("GET", `/me/safe-return/sessions/${SESSION}/live-shares`, SHARER);
    assert.deepEqual(listed.body.shares.map((s: { id: string }) => s.id), [shares()[0]!.id]);
    assert.equal((await app.stopShare(shares()[0]!.id)).status, 200);
    assertWithheld(await app.view(RECIPIENT, shares()[0]!.id));
  });

  it("a grant that cannot be read back shows nothing once the session is closed", async () => {
    store.fail(rereadsGrant);
    assert.equal((await during(() => { Object.assign(theSession(), { status: "safe", closed_at: iso(T0) }); })).status, 503);
    store.heal();
    assertWithheld(await app.view(RECIPIENT, shares()[0]!.id));
  });

  it("one failed read back does not end a share that started: it is read again", async () => {
    for (const times of [1, 2]) {
      await use(seed({ safe_return_live_shares: [] }));
      store.fail(rereadsGrant, { times });
      const r = await app.startShare();
      assert.equal(r.status, 201, r.text);
      assert.deepEqual(shares().map((s) => s.status), ["active"]);
      assert.equal(store.rows("notifications").length, 1);
    }
  });

  it("D42-8: the earlier share ended with the insert and the read back never works: the new one stays, and the old link leads to it", async () => {
    store.rows("safe_return_live_shares").push(share());
    const gate = store.pause(writing("safe_return_live_shares", "insert"), "after");
    store.fail(rereadsGrant);
    const starting = app.startShare();
    await gate.reached;
    theShare().status = "stopped"; // what the database rule does in the transaction of the insert
    gate.release();
    const r = await starting;
    assert.equal(r.status, 503, r.text);
    assert.match(r.body.message, /Your earlier share may have ended too\. Check your live shares\./);
    assert.deepEqual(shares().map((s) => s.status), ["stopped", "active"]);
    assert.equal(store.rows("notifications").length, 0);
    store.heal();
    assert.equal((await app.view()).body.newerShareId, shares()[1]!.id);
  });

  it("D42-8: a start the database refused under lock is a conflict, with no row and no notice; another refusal is not", async () => {
    store.fail(writing("safe_return_live_shares", "insert"), { error: { code: "PT409", message: "safe_return_share_refused" }, times: 1 });
    const r = await app.startShare();
    assert.deepEqual([r.status, r.body.error], [409, "conflict"], r.text);
    store.fail(writing("safe_return_live_shares", "insert"), { error: { code: "PT409", message: "something else" }, times: 1 });
    assertUnconfirmed(await app.startShare()); // CONTROL
    assert.deepEqual([shares().length, store.rows("notifications").length], [0, 0]);
  });

  it("D42-8: a share that was replaced while it started is not announced, and the newer one stays open", async () => {
    const gate = store.pause(rereadsGrant);
    const starting = app.startShare();
    await gate.reached;
    shares()[0]!.status = "stopped";
    store.rows("safe_return_live_shares").push(share({ id: OTHER_SHARE }));
    gate.release();
    const r = await starting;
    assert.equal(r.status, 503, r.text);
    assert.match(r.body.message, /Check your live shares/);
    assert.equal(store.rows("notifications").length, 0);
    assert.equal((await app.view(RECIPIENT, OTHER_SHARE)).status, 200);
  });

  it("before the database rule exists, a second share still stands beside the first", async () => {
    for (let i = 0; i < 2; i += 1) assert.equal((await app.startShare()).status, 201);
    assert.deepEqual(shares().map((s) => s.status), ["active", "active"]);
    for (const s of shares()) assert.equal((await app.view(RECIPIENT, s.id)).status, 200);
  });

  it("a stop that also fails is reported as unconfirmed, and the closed session still serves nothing", async () => {
    store.fail(writing("safe_return_live_shares", "update"));
    const r = await during(() => { Object.assign(theSession(), { status: "safe", closed_at: iso(T0) }); });
    assert.equal(r.status, 503, r.text);
    assert.equal(store.rows("notifications").length, 0);
    store.heal();
    assertWithheld(await app.view(RECIPIENT, shares()[0]!.id));
  });

  it("a lost audit row or a lost notice does not unsay a share that started", async () => {
    store.fail(writing("safe_return_events", "insert"));
    store.fail(writing("notifications", "insert"));
    const r = await app.startShare();
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.recipientNotified, false, "and the sharer is told the contact does not know");
    assert.equal(r.body.recipientNoticeReason, "notice_failed");
    assert.equal(shares()[0]!.status, "active");
  });

  const notices = () => store.rows("notifications");
  const stores: Match = writing("notifications", "insert");
  const looksUp: Match = (s) => s.table === "notifications" && s.kind === "select";
  for (const [name, breakIt] of [
    ["was not stored twice", () => store.fail(stores, { times: 2 })],
    ["was stored, but the answer was lost", () => store.fail(stores, { afterCommit: true })],
    ["was stored, the answer was lost and the list of notices cannot be read for a moment", () => {
      store.fail(stores, { afterCommit: true });
      store.fail((s) => looksUp(s) && notices().length > 0, { times: 2 });
    }],
    ["was held up by a list of notices or a privacy setting that could not be read", () => {
      store.fail(looksUp, { times: 2 });
      store.fail(touching("location_preferences"), { times: 1 });
    }],
    ["was held up by a block list that could not be read", () => store.fail(touching("blocks"), { times: 1 })],
  ] as Array<[string, () => void]>) {
    it(`a notice that ${name}: the contact is told once, and the sharer hears that they were`, async () => {
      breakIt();
      const r = await app.startShare();
      assert.equal(r.status, 201, r.text);
      assert.deepEqual([r.body.recipientNotified, notices().map((n) => [n.user_id, n.action_url])],
        [true, [[RECIPIENT, `/safe-return/${r.body.share.id}`]]]);
    });
  }

  it("a replacing share whose notice cannot be stored: the sharer hears that the contact was not told", async () => {
    store.rows("safe_return_live_shares").push(share());
    const gate = store.pause(writing("safe_return_live_shares", "insert"), "after");
    store.fail(stores);
    const starting = app.startShare();
    await gate.reached;
    theShare().status = "stopped"; // what the database rule does in the transaction of the insert
    gate.release();
    const r = await starting;
    assert.deepEqual([r.status, r.body.recipientNotified, notices().length], [201, false, 0], r.text);
  });

  it("a hidden sharer or a blocked contact: the answer never claims a notice that does not exist", async () => {
    for (const hide of [
      () => store.rows("location_preferences").push({ user_id: SHARER, location_mode: "off" }),
      () => store.rows("blocks").push({ blocker_id: RECIPIENT, blocked_id: SHARER }),
    ]) {
      await use(seed({ safe_return_live_shares: [] }));
      hide();
      const r = await app.startShare();
      assert.equal(r.status, 201, r.text);
      assert.equal(r.body.recipientNotified, notices().length === 1, r.text);
    }
    assert.equal(notices().length, 0, "nobody is told across a block");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("D42-8: an old link while a newer share is open", () => {
  const NEWER = "A newer live share with you is open. Look for it in your notifications, or ask them to share again";
  const newer = (over: Record<string, any> = {}) =>
    void store.rows("safe_return_live_shares").push(share({ id: OTHER_SHARE, started_at: iso(T0), expires_at: iso(T0 + 60 * MINUTE), ...over }));

  for (const [name, end, ended] of [
    ["stopped", () => { theShare().status = "stopped"; }, "Live share is no longer active"],
    ["past its end", () => { theShare().expires_at = iso(T0 - 1); }, "Live share has expired"],
  ] as Array<[string, () => void, string]>) {
    it(`${name}: it stays closed and leads to the newer share, without an area`, async () => {
      end();
      assert.equal((await app.view()).body.message, ended, "CONTROL: nothing newer");
      newer();
      const r = await app.view();
      assert.deepEqual([r.status, r.body], [404, { error: "not_found", message: NEWER, newerShareId: OTHER_SHARE }]);
      assertWithheld(r);
      assertNothingPrivate(r.text);
      assert.equal((await app.view(RECIPIENT, OTHER_SHARE)).status, 200, "CONTROL: the newer one opens");
    });
  }

  for (const [name, change] of [
    ["the newer share is for another contact", () => newer({ recipient_contact_id: OTHER_CONTACT, recipient_user_id: OTHER_CONTACT_USER })],
    ["the newer share ended too", () => newer({ status: "stopped" })],
    ["permission was withdrawn", () => { newer(); theContact().can_receive_live_location = false; }],
    ["the session is closed", () => { newer(); theSession().status = "safe"; }],
    ["one of them blocked the other", () => { newer(); store.rows("blocks").push({ blocker_id: SHARER, blocked_id: RECIPIENT }); }],
  ] as Array<[string, () => void]>) {
    it(`${name}: the usual text`, async () => {
      theShare().status = "stopped";
      change();
      const r = await app.view();
      assert.deepEqual([r.status, r.body.message, r.text.includes(OTHER_SHARE)], [404, "Live share is no longer active", false]);
    });
  }

  const looksForNewer: Match = (s) => s.table === "safe_return_live_shares" && s.kind === "select" && s.filters.some((f) => f.col === "session_id");
  const readsNewer: Match = (s) => s.table === "safe_return_live_shares" && s.kind === "select" && s.filters.some((f) => f.col === "id" && f.val === OTHER_SHARE);
  for (const [name, unreadable, exists] of [
    ["whether there is a newer share", looksForNewer, true],
    ["whether there is a newer share, and there is none", looksForNewer, false],
    ["whether the newer share admits them", readsNewer, true],
  ] as Array<[string, Match, boolean]>) {
    it(`cannot be read ${name}: the contact is asked to try again, everybody else gets the usual text`, async () => {
      theShare().status = "stopped";
      if (exists) newer();
      store.fail(unreadable);
      const r = await app.view();
      // A 404, because an older app takes the area away only then; it shows this text after "This live share has ended."
      assert.deepEqual([r.status, r.body], [404, { error: "not_found", newerShareUnknown: true,
        message: "We could not check whether a newer one is open. Please open the link again" }]);
      assertWithheld(r);
      for (const who of [STRANGER, SHARER, OTHER_CONTACT_USER]) {
        const other = await app.view(who);
        assert.deepEqual([other.status, other.body], [404, { error: "not_found", message: who === SHARER ? "Live share is no longer active" : "Live share not found" }]);
      }
      store.heal();
      assert.deepEqual([(await app.view()).status, (await app.view()).body.newerShareId], [404, exists ? OTHER_SHARE : undefined]);
    });
  }

  for (const [name, end, ended] of [
    ["replaced", () => { theShare().status = "stopped"; }, "Live share has been stopped"],
    ["past its end", () => { theShare().expires_at = iso(T0 - 1); }, "Live share has expired"],
  ] as Array<[string, () => void, string]>) {
    it(`${name} while it is being opened: the answer leads to the newer share as well`, async () => {
      const during = async (change: () => void) => {
        const gate = store.pause(readsArea);
        const opening = app.view();
        await gate.reached;
        change();
        gate.release();
        return opening;
      };
      assert.equal((await during(end)).body.message, ended, "CONTROL: nothing newer");
      Object.assign(theShare(), share());
      const r = await during(() => { end(); newer(); });
      assert.deepEqual([r.status, r.body], [404, { error: "not_found", message: NEWER, newerShareId: OTHER_SHARE }]);
      Object.assign(theShare(), share());
      const lost = await during(() => { end(); store.fail(looksForNewer); });
      assert.deepEqual([lost.status, lost.body.newerShareUnknown], [404, true]);
      assertWithheld(lost);
    });
  }

  it("a stranger and the traveler learn nothing of a newer share", async () => {
    theShare().status = "stopped";
    newer();
    for (const who of [STRANGER, SHARER, OTHER_CONTACT_USER]) {
      const r = await app.view(who);
      assert.deepEqual([r.body.message, r.body.newerShareId], [who === SHARER ? "Live share is no longer active" : "Live share not found", undefined]);
    }
  });
});

describe("D42-8: a start whose reply was lost", () => {
  const shares = () => store.rows("safe_return_live_shares"), started = () => shares().at(-1)!;
  it("was stored: the share is confirmed and the contact is told, as after any start", async () => {
    store.fail(writing("safe_return_live_shares", "insert"), { afterCommit: true });
    const r = await app.startShare();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.body.share.id, r.body.recipientNotified], [started().id, true]);
    assert.equal(store.rows("notifications").length, 1);
  });

  it("was not stored, or cannot be read back: the sharer is not told that it started, and nobody is notified", async () => {
    const before = shares().length;
    store.fail(writing("safe_return_live_shares", "insert"));
    assertUnconfirmed(await app.startShare());
    assert.equal(shares().length, before);
    store.heal();
    store.fail(writing("safe_return_live_shares", "insert"), { afterCommit: true });
    store.fail((s) => s.table === "safe_return_live_shares" && s.filters.some((f) => f.col === "id"));
    assertUnconfirmed(await app.startShare());
    assert.equal(store.rows("notifications").length, 0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("stopping a share", () => {
  it("CONTROL: a stop is durable, recorded once, and the recipient is refused", async () => {
    const r = await app.stopShare();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { ok: true, share: { id: SHARE, status: "stopped", stoppedAt: iso(T0) } });
    assert.equal(theShare().status, "stopped");
    assert.equal(events("live_share_stopped").length, 1);
    assertWithheld(await app.view());
    await app.restart();
    assertWithheld(await app.view(), "after restart");
  });

  it("a stop on one session leaves another session's share alone", async () => {
    withOtherSession(store);
    const r = await app.stopShare(OTHER_SHARE, SESSION);
    assert.equal(r.status, 404, r.text);
    assert.equal(store.row("safe_return_live_shares", OTHER_SHARE).status, "active");
    assert.equal((await app.view(RECIPIENT, OTHER_SHARE)).status, 200);
    assert.equal((await app.stopShare(OTHER_SHARE, OTHER_SESSION)).status, 200, "CONTROL: its own session stops it");
  });

  it("another traveler cannot stop it", async () => {
    assert.equal((await app.stopShare(SHARE, SESSION, OTHER_TRAVELER)).status, 404);
    assert.equal(theShare().status, "active");
  });

  it("a repeated stop changes neither the stopped share nor the one started after it", async () => {
    store.rows("safe_return_live_shares").push(share({
      id: OTHER_SHARE, recipient_contact_id: OTHER_CONTACT, recipient_user_id: OTHER_CONTACT_USER,
    }));
    assert.equal((await app.stopShare()).status, 200);
    const settled = structuredClone(store.rows("safe_return_live_shares"));
    clock.set(T0 + MINUTE);
    const again = await app.stopShare();
    assert.equal(again.status, 404);
    assert.equal(again.body.error, "not_found");
    assert.deepEqual(store.rows("safe_return_live_shares"), settled);
    assert.equal(events("live_share_stopped").length, 1);
    assert.equal((await app.view(OTHER_CONTACT_USER, OTHER_SHARE)).status, 200);
  });

  it("a stop that could not be written is unavailable: the share is still open, and the retry closes it", async () => {
    store.fail(writing("safe_return_live_shares", "update"), { times: 1 });
    const r = await app.stopShare();
    assert.equal(r.status, 503, r.text);
    assert.equal(r.body.error, "degraded_unavailable");
    assert.equal(r.body.retryable, true);
    assert.equal(theShare().status, "active");
    assert.equal((await app.view()).status, 200, "which is why the sharer must not be told it is gone");
    assert.equal((await app.stopShare()).status, 200);
    assertWithheld(await app.view());
  });

  it("a stop whose answer was lost after it was written is unavailable, and the retry finds it already stopped", async () => {
    store.fail(writing("safe_return_live_shares", "update"), { afterCommit: true, times: 1 });
    assert.equal((await app.stopShare()).status, 503);
    assert.equal(theShare().status, "stopped");
    assertWithheld(await app.view());
    assert.equal((await app.stopShare()).status, 404);
  });

  it("a share id that is not an id is a bad request, not an outage", async () => {
    for (const bad of ["not-a-share", "", 7, null]) {
      const r = await app.stopShare(bad);
      assert.equal(r.status, 400, r.text);
      assert.equal(r.body.error, "invalid_payload");
    }
    assert.equal(theShare().status, "active");
  });

  it("a lost audit row does not unsay a stop", async () => {
    store.fail(writing("safe_return_events", "insert"));
    assert.equal((await app.stopShare()).status, 200);
    assert.equal(theShare().status, "stopped");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the expiry sweep, interrupted and repeated", () => {
  beforeEach(() => clock.set(T0 + 31 * MINUTE));

  it("two sweeps of the same share expire it once and record it once", async () => {
    const gate = store.pause(writing("safe_return_live_shares", "update"));
    const first = processExpiredLiveShares(store as any);
    await gate.reached;
    const second = await processExpiredLiveShares(store as any);
    gate.release();
    assert.deepEqual(second, { swept: true, ok: 1, noMatch: 0, unavailable: 0 });
    assert.deepEqual(await first, { swept: true, ok: 0, noMatch: 1, unavailable: 0 });
    assert.equal(events("live_share_expired").length, 1);
  });

  it("a share stopped between the sweep's read and its write stays stopped", async () => {
    const gate = store.pause((s) => writing("safe_return_live_shares", "update")(s) && s.patch?.status === "expired");
    const sweep = processExpiredLiveShares(store as any);
    await gate.reached;
    assert.equal((await app.stopShare()).status, 200);
    gate.release();
    assert.equal((await sweep).noMatch, 1);
    assert.equal(theShare().status, "stopped");
  });

  it("a sweep that could not write says so, refuses the view meanwhile, and the next tick finishes", async () => {
    store.fail(writing("safe_return_live_shares", "update"), { times: 1, error: OUTAGE });
    assert.equal((await processExpiredLiveShares(store as any)).unavailable, 1);
    assert.equal(theShare().status, "active");
    assertWithheld(await app.view());
    assert.equal((await processExpiredLiveShares(store as any)).ok, 1);
  });

  it("an unreadable sweep is not an empty one, and an unexpired share is left alone", async () => {
    withOtherSession(store, { expires_at: iso(T0 + 90 * MINUTE) });
    store.fail((s) => s.table === "safe_return_live_shares" && s.kind === "select");
    assert.equal((await processExpiredLiveShares(store as any)).reason, "read_failed");
    store.heal();
    assert.equal((await processExpiredLiveShares(store as any)).ok, 1);
    assert.equal(store.row("safe_return_live_shares", OTHER_SHARE).status, "active");
    assert.equal((await app.view(RECIPIENT, OTHER_SHARE)).status, 200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a notice that was already queued", () => {
  it("names the sharer by handle, carries no area, opens nothing after a stop, and lapses at the share's expiry", async () => {
    store.rows("safe_return_live_shares").length = 0;
    const started = await app.startShare();
    assert.equal(started.body.recipientNotified, true);
    const shareId = started.body.share.id as string;
    assert.equal((await app.stopShare(shareId)).status, 200);

    const listed = await app.notices();
    assert.equal(listed.status, 200, listed.text);
    assert.equal(listed.body.notifications.length, 1, "the stop does not recall it");
    const notice = listed.body.notifications[0];
    assert.equal(notice.title, "@qa_sharer shared their location");
    assert.equal(notice.actionUrl, `/safe-return/${shareId}`);
    assert.ok(!listed.text.includes("Synthetic City"));
    assertNothingPrivate(listed.text);
    assertWithheld(await app.view(RECIPIENT, shareId), "what the notice opens");

    assert.equal((await app.notices(STRANGER)).body.notifications.length, 0);
    clock.set(T0 + 30 * MINUTE);
    assert.equal((await app.notices()).body.notifications.length, 0);
  });
});

describe("what a stored notice says about the share", () => {
  const ENDED = "This location share has ended.", NEUTRAL = "Live location shared with you — open the app to view.";
  const OLD_TEXT = "Live location active — open the app to view.";
  const body = async () => {
    const r = await app.notices();
    assert.equal(r.status, 200, r.text);
    return r.body.notifications[0].body as string;
  };
  /** A started share with its notice. `text` puts back what an earlier server stored. */
  async function told(text?: string): Promise<string> {
    store.rows("safe_return_live_shares").length = 0;
    const started = await app.startShare();
    assert.equal(started.body.recipientNotified, true, started.text);
    if (text) store.rows("notifications")[0]!.body = text;
    return started.body.share.id as string;
  }

  it("the stored and pushed text is true before and after the end: it does not say that sharing is on", async () => {
    await told();
    assert.equal(store.rows("notifications")[0]!.body, NEUTRAL);
    assert.equal(await body(), NEUTRAL);
  });

  it("CONTROL: while the share is open, a notice of an earlier server keeps its text", async () => {
    await told(OLD_TEXT);
    assert.equal(await body(), OLD_TEXT);
  });

  for (const [name, end] of [
    ["stopped", (id: string) => app.stopShare(id)],
    ["ended by closing the session", () => app.confirm()],
    ["cancelled with the session", () => app.cancel()],
    ["withdrawn from the contact", async () => { theContact().can_receive_live_location = false; }],
    ["left without an end time", async (id: string) => { store.row("safe_return_live_shares", id).expires_at = null; }],
    ["deleted", async () => { store.rows("safe_return_live_shares").length = 0; }],
  ] as Array<[string, (id: string) => Promise<unknown>]>) it(`a share that was ${name}: its notice says that it ended, and still opens the same screen`, async () => {
    for (const text of [undefined, OLD_TEXT]) {
      await use(seed());
      const id = await told(text);
      await end(id);
      const r = await app.notices();
      assert.equal(r.body.notifications.length, 1, "the notice keeps its place in the list");
      assert.equal(r.body.notifications[0].body, ENDED);
      assert.equal(r.body.notifications[0].actionUrl, `/safe-return/${id}`);
      assert.ok(!/\bactive\b/i.test(r.body.notifications[0].title + r.body.notifications[0].body));
    }
  });

  it("whether it ended cannot be read: the notice says neither, and the list is still served", async () => {
    await told(OLD_TEXT);
    store.fail((s) => s.table === "safe_return_live_shares" && s.kind === "select");
    assert.equal(await body(), NEUTRAL);
  });
});

describe("the sender can recover stop controls on a different device", () => {
  const list = (as = SHARER, id = SESSION, query = "") =>
    app.request("GET", `/me/safe-return/sessions/${id}/live-shares${query}`, as);

  it("restores only the sender's session and returns the minimum display projection", async () => {
    withOtherSession(store);
    store.rows("safe_return_live_shares").push(share({id:OTHER_CONTACT,user_id:OTHER_TRAVELER}));
    await app.restart();
    const r = await list();
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "private, no-store");
    assert.deepEqual(r.body, {sessionId:SESSION,shares:[{
      id:SHARE, startedAt:iso(T0 - 5*MINUTE), expiresAt:iso(T0 + 30*MINUTE), recipientName:"Synthetic Contact",
    }], next:null, seen:r.body.seen});
    assert.deepEqual(Object.keys(r.body.seen).sort(), ["areaFreshness","areaObservedAt","areaStatus"]);
    assert.equal(r.body.seen.areaStatus, "known");
    assertNothingPrivate(r.text);
    for (const secret of [SHARER, RECIPIENT, OTHER_SESSION, CONTACT, AREA]) assert.ok(!r.text.includes(secret));
  });
  it("tells the sender when their contacts are shown no area, and when that could not be read", async () => {
    store.rows("user_location_state").length = 0;
    assert.equal((await list()).body.seen.areaStatus, "none_recorded");
    assert.equal((await app.view()).body.share.areaStatus, "none_recorded", "the same as the recipient reads");
    store.fail(readsArea);
    const unread = await list();
    assert.equal(unread.body.seen.areaStatus, "unavailable");
    assert.deepEqual(unread.body.shares.map((s: { id: string }) => s.id), [SHARE], "the stop button does not depend on it");
    store.heal();
    store.rows("safe_return_live_shares").length = 0;
    assert.equal((await list()).body.seen, undefined);
  });
  for (const as of [STRANGER,RECIPIENT,OTHER_TRAVELER]) {
    it(`even a recipient cannot list the owner's other shares (${as.slice(-4)})`, async () => {
      const r = await list(as);
      assert.equal(r.status,404);
      assert.equal(r.body.shares,undefined);
      assert.ok(!r.text.includes(SHARE));
      assertNothingPrivate(r.text);
    });
  }
  it("a lost start acknowledgement can be recovered and stopped once without reissuing start", async () => {
    store.rows("safe_return_live_shares").length = 0;
    store.fail(writing("safe_return_live_shares","insert"), {afterCommit:true,times:1}); store.fail((q) => q.table === "safe_return_live_shares" && q.filters.some((f) => f.col === "id"), {times:3}); // nor can the server read it back
    assertUnconfirmed(await app.startShare());
    await app.restart();
    const r = await list();
    assert.equal(r.body.shares.length,1);
    const id = r.body.shares[0].id;
    assert.equal((await app.stopShare(id)).status,200);
    await app.restart();
    assert.deepEqual((await list()).body.shares,[]);
    assert.equal(store.rows("safe_return_live_shares").length,1);
    assert.equal(events("live_share_stopped").length,1);
  });
  for (const committed of [true,false]) {
    it(`reconciles an interrupted stop after restart (committed=${committed})`, async () => {
      store.fail(writing("safe_return_live_shares","update"), {afterCommit:committed,times:1});
      assert.equal((await app.stopShare()).status,503);
      await app.restart();
      assert.deepEqual((await list()).body.shares.map((s:any)=>s.id),committed ? [] : [SHARE]);
      assert.equal((await app.view()).status,committed ? 404 : 200);
    });
  }
  it("keeps distinct stops across a page boundary, even after a first-page stop", async () => {
    const rows = store.rows("safe_return_live_shares");
    rows.length = 0;
    for (let i=23;i>0;i--) rows.push(share({id:`10000000-0000-4000-8000-${String(i).padStart(12,"0")}`}));
    const expected = rows.map(s=>s.id).sort();
    const a = await list();
    assert.deepEqual(a.body.shares.map((s:any)=>s.id),expected.slice(0,20));
    assert.equal(a.body.next,expected[19]);
    assert.equal((await app.stopShare(expected[1])).status,200);
    const b = await list(SHARER,SESSION,`?after=${a.body.next}`);
    assert.deepEqual(b.body.shares.map((s:any)=>s.id),expected.slice(20));
    assert.equal(b.body.next,null);
    assert.equal((await list(SHARER,SESSION,"?after=not-an-id")).status,400);
    assert.equal((await list(SHARER,SESSION,"?after=a&after=b")).status,400);
  });
  it("matches the existing hard cutoff, and does not list a share without an end time as active", async () => {
    theShare().expires_at=iso(T0);
    clock.set(T0-1);
    assert.equal((await list()).body.shares.length,1);
    clock.set(T0);
    assert.deepEqual((await list()).body.shares,[]);
    clock.set(T0+1);
    assert.deepEqual((await list()).body.shares,[],"the moment itself counts as ended");
    theShare().expires_at=iso(T0+MINUTE);
    assert.equal((await list()).body.shares[0].id,SHARE);
    // Nobody can open it any more, so it is no active share (owner, 27 December 2026).
    theShare().expires_at=null;
    assert.deepEqual((await list()).body.shares,[]);
  });
  it("a stop remains reachable after the start flag closes or a contact is deleted", async () => {
    store.rows("feature_flags").find(r=>r.flag==="safe_return_live_share_enabled")!.enabled=false;
    store.deleteContact(CONTACT);
    const r = await list();
    assert.equal(r.body.shares[0].recipientName,null);
    assert.equal((await app.stopShare(r.body.shares[0].id)).status,200);
  });
  it("does not expose a contact from another session or a reassigned one", async () => {
    withOtherSession(store);
    theShare().recipient_contact_id=OTHER_SESSION_CONTACT;
    assert.equal((await list()).body.shares[0].recipientName,null);
    theShare().recipient_contact_id=CONTACT;
    theContact().contact_user_id=OTHER_CONTACT_USER;
    assert.equal((await list()).body.shares[0].recipientName,null);
  });
  it("refuses a session that ends while reading the page", async () => {
    const hold=store.pause(s=>s.table==="safe_return_live_shares" && s.kind==="select");
    const pending=list();
    const first=await Promise.race([hold.reached.then(()=>null),pending]);
    assert.equal(first,null);
    assert.equal((await app.confirm()).status,200);
    hold.release();
    assert.equal((await pending).status,404);
    assert.equal((await list()).status,404);
  });
  for (const table of ["safe_return_sessions","safe_return_live_shares","safe_return_contacts"]) {
    it(`distinguishes unreadable ${table} from an empty list`, async () => {
      store.fail(s=>s.kind==="select" && s.touches.includes(table));
      const r=await list();
      assert.equal(r.status,503);
      assert.equal(r.body.shares,undefined);
      store.heal();
      assert.equal((await list()).body.shares.length,1);
    });
  }
});
