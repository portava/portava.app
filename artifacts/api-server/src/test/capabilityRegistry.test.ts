/**
 * The capability registry — every entry is a REAL capability, not a comment.
 *
 * THE TRAP THIS CLOSES
 * ====================
 * This repository has several producers with no consumer: a readiness that is
 * computed and reported to nobody. A registry entry that declares a schema
 * requirement nobody checks on the failing path would be that mistake in a
 * new place — and it would LOOK like the fix. So every entry must satisfy,
 * mechanically:
 *
 *   1. its flag is seeded by a migration (else the gate is a wall, see
 *      flagPhantomReads.test.ts);
 *   2. every required object is declared by a migration in the tree (a typo
 *      in the registry would make the probe refuse forever);
 *   3. it names at least one consumer, and each consumer file exists, names
 *      the flag, and reaches lib/capability (directly or through a wrapper);
 *   4. the consumer is on the path that would otherwise fail silently — for
 *      Media, `recordMediaAssetDetailed` consults the guard BEFORE building
 *      its payload, which mediaCanonicalStore.test.ts proves by counting
 *      zero upserts under `refused_schema`.
 *
 * And the media wrapper must stay a rename over the generic contract, not a
 * second implementation: its column list IS the registry's, byte for byte.
 *
 * Run: node --import tsx/esm --test src/test/capabilityRegistry.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, MEDIA_CANONICAL, MEDIA_CANONICAL_ASSET_COLUMNS, capabilityFor } from "../lib/capability/registry.js";
import { CANONICAL_ASSET_SCHEMA_COLUMNS } from "../lib/media/mediaSchemaCapability.js";
import { CANONICAL_ASSET_COLUMNS_ADDED_BY_2250 } from "../lib/mediaAssets.js";
import { reachesSharedFunctionGuard, scanFlagReads } from "../lib/capability/prerequisitesCore.js";
import { buildCanonicalSchema, hasColumn, stripSqlComments } from "../scripts/lib/canonicalSchema.js";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(PKG_ROOT, "src");
const MIGRATIONS = join(SRC, "migrations");
const BASELINE = join(PKG_ROOT, "baseline", "20260819_baseline_structure.sql");

function seededFlags(): Set<string> {
  const out = new Set<string>();
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql"))) {
    const sql = stripSqlComments(readFileSync(join(MIGRATIONS, f), "utf8"));
    for (const m of sql.matchAll(/INSERT\s+INTO\s+(?:public\.)?feature_flags[\s\S]*?;/gi)) {
      for (const row of m[0].matchAll(/\(\s*'([A-Za-z0-9_]+)'\s*,/g)) out.add(row[1]!);
    }
  }
  return out;
}

describe("capability registry — every entry is consumed, seeded and declared", () => {
  const entries = Object.values(CAPABILITIES);

  it("has a subject (vacuity)", () => {
    assert.ok(entries.length >= 1);
    // The registry entry is the writers' probe plus the one column only postcard completion reads.
    assert.deepEqual(capabilityFor("media_canonical_enabled"), {
      ...MEDIA_CANONICAL,
      requires: { ...MEDIA_CANONICAL.requires, tables: { ...MEDIA_CANONICAL.requires.tables, post_media: { columns: ["deleted_at"] } } },
    });
    assert.deepEqual(Object.keys(MEDIA_CANONICAL.requires.tables), ["media_assets"], "the writers' own probe stays narrow");
    assert.equal(capabilityFor("no_such_flag"), null);
  });

  it("keys equal flags, and every entry has providedBy, a note, and a non-empty requirement", () => {
    for (const [key, def] of Object.entries(CAPABILITIES)) {
      assert.equal(key, def.flag);
      assert.ok(def.providedBy.length > 0, `${key}: providedBy names the migration to apply`);
      assert.ok(def.note.length > 20, `${key}: the refusal note must say what refusing protects`);
      assert.ok(Object.keys(def.requires.tables).length + (def.requires.functions?.length ?? 0) > 0, `${key}: requires nothing — not a capability`);
    }
  });

  it("every flag is seeded by a migration", () => {
    const seeded = seededFlags();
    assert.ok(seeded.size > 150, `only ${seeded.size} seeded flags found — the scan has no subject`);
    for (const def of entries) assert.ok(seeded.has(def.flag), `${def.flag} is not seeded by any migration`);
  });

  it("every required table and column is declared by the repo's canonical schema", () => {
    const canon = buildCanonicalSchema(BASELINE, [join(PKG_ROOT, "migrations"), MIGRATIONS]);
    assert.ok(canon.columns.size > 300);
    for (const def of entries) {
      for (const [table, req] of Object.entries(def.requires.tables)) {
        assert.ok(canon.columns.has(table), `${def.flag}: ${table} is declared by no migration`);
        for (const c of req.columns) assert.ok(hasColumn(canon, table, c), `${def.flag}: ${table}.${c} is declared by no migration`);
      }
    }
  });

  it("every entry names a consumer that exists, names the flag, and reaches lib/capability", () => {
    const scan = scanFlagReads(SRC);
    const readConsumer = (rel: string) => { try { return readFileSync(join(SRC, rel), "utf8"); } catch { return null; } };
    for (const def of entries) {
      assert.ok(def.consumers.length > 0, `${def.flag}: a capability with no consumer guards nothing`);
      for (const rel of def.consumers) {
        const p = join(SRC, rel);
        assert.ok(existsSync(p), `${def.flag}: consumer ${rel} does not exist`);
        const src = readFileSync(p, "utf8");
        assert.ok(src.includes(def.flag) || reachesSharedFunctionGuard(def, rel, scan, readConsumer), `${def.flag}: consumer ${rel} never names the flag`);
        assert.ok(
          /capability\/|SchemaCapability/.test(src) || reachesSharedFunctionGuard(def, rel, scan, readConsumer),
          `${def.flag}: consumer ${rel} does not import lib/capability or a *SchemaCapability wrapper`,
        );
      }
    }
  });
});

describe("media: the wrapper is a rename over the contract, and the consumer is wired before the payload", () => {
  it("the three column lists are one list", () => {
    assert.deepEqual([...CANONICAL_ASSET_SCHEMA_COLUMNS], [...MEDIA_CANONICAL_ASSET_COLUMNS]);
    assert.deepEqual([...MEDIA_CANONICAL.requires.tables.media_assets!.columns], [...MEDIA_CANONICAL_ASSET_COLUMNS]);
    for (const c of CANONICAL_ASSET_COLUMNS_ADDED_BY_2250) {
      assert.ok((MEDIA_CANONICAL_ASSET_COLUMNS as readonly string[]).includes(c), `writer column ${c} is not in the requirement`);
    }
  });

  it("lib/mediaAssets.ts consults the guard before building its payload (source order)", () => {
    const src = readFileSync(join(SRC, "lib", "mediaAssets.ts"), "utf8");
    const guard = src.indexOf("await probeCanonicalAssetSchema(sc)");
    const payload = src.indexOf("captured_at: input.capturedAt");
    assert.ok(guard > 0 && payload > 0);
    assert.ok(guard < payload, "the probe must run before the 2250 columns are placed in the row");
    assert.ok(src.includes('"refused_schema"'), "the refusal is a legible outcome, not a null");
  });

  it("the wrapper carries no probe of its own — it delegates to schemaCapability", () => {
    const src = readFileSync(join(SRC, "lib", "media", "mediaSchemaCapability.ts"), "utf8");
    assert.ok(src.includes('from "../capability/schemaCapability.js"'));
    assert.ok(!src.includes('.from("media_assets")'), "a second probe implementation would drift from the first");
  });
});

import { createHash } from "node:crypto";
import { migrationContracts } from "../lib/capability/v2MigrationContracts.js";
import { withV2SchemaCapability } from "../lib/capability/v2SchemaCapability.js";
import { BOOKING_COLUMNS } from "../services/payments/bookingPayments/supabaseStore.js";

describe("v2 migration checks on the service client", () => {
  const base = "https://target.invalid";
  const url = base + "/rest/v1/";
  const ledger = migrationContracts.map(([filename, checksum]) => ({ filename, checksum }));
  it("binds each reviewed operation to the actual migration bytes", () => {
    for (const [file, digest, objects] of migrationContracts) {
      assert.ok(objects.length);
      assert.equal(createHash("sha256").update(readFileSync(join(MIGRATIONS, file))).digest("hex"), digest, file);
    }
    const calls = JSON.parse(readFileSync(join(SRC, "test/fixtures/unappliedSchemaReads.json"), "utf8"));
    const guarded = new Set(migrationContracts.flatMap(([, , operations]) => operations));
    for (const entry of calls) if (entry.why.startsWith("The service client checks")) {
      for (const name of entry.names) {
        const [kind, key] = name.split(" ");
        assert.ok(guarded.has(kind === "function" ? key + "()" : key), name);
      }
    }
  });
  // The server never calls rab_set_public_rating, so no request asks for the receipt of 4472. The list of what the switch needs is where it is named.
  it("names the answer and the review release among what Rent a Buddy needs", () => {
    const { providedBy, requires } = capabilityFor("rent_buddy_enabled")!;
    for (const file of ["4467_rab_one_change_decision.sql", "4472_rab_review_one_release_rule.sql", "4492_rab_booking_change_amounts.sql"]) assert.ok(providedBy.includes(file), file);
    assert.ok(requires.functions?.includes("rab_set_public_rating"));
  });
  // A file that looks for PGRST202 has another way without the function. It never gets there when its request is stopped here, unless it knows that answer too.
  it("does not stop a request that the server can do without its migration", async () => {
    const guarded = new Set(migrationContracts.flatMap(([, , operations]) => operations));
    const calls = JSON.parse(readFileSync(join(SRC, "test/fixtures/unappliedSchemaReads.json"), "utf8")) as { file: string; verdict: string; names: string[] }[];
    const text = (file: string) => readFileSync(join(PKG_ROOT, file), "utf8");
    const functions = calls.filter((entry) => entry.verdict === "fail-soft" && text(entry.file).includes('"PGRST202"')).flatMap((entry) => entry.names.filter((name) => name.startsWith("function ")).map((name) => [entry.file, name.slice(9)] as const));
    assert.ok(functions.some(([file, name]) => file === "src/routes/meetups.ts" && name === "confirm_meetup_time") && functions.some(([, name]) => name === "count_event_share_link_use"));
    assert.deepEqual(functions.filter(([file, name]) => guarded.has(`${name}()`) && !text(file).includes("SCHEMA_MISSING")), []);
    // 4470 and 4471 may come after the server: meetup times, event links, invitations and proposals go on without them.
    const send = withV2SchemaCapability(base, async (input) => String(input).includes("schema_migration_ledger")
      ? Response.json(ledger.filter((row) => row.filename < "4468")) : Response.json({}));
    for (const path of ["rpc/confirm_meetup_time", "rpc/count_event_share_link_use", "rpc/seat_approved_guest", "rpc/queue_approved_guest", "rpc/leave_event"]) assert.equal((await send(url + path, { method: "POST", body: "{}" })).status, 200, path);
    for (const type of ["INVITE_PARTICIPANT", "ACCEPT_INVITE", "DECLINE_INVITE", "REMOVE_PARTICIPANT", "VOTE_ON_PROPOSAL", "ACCEPT_PROPOSAL"])
      assert.equal((await send(url + "rpc/trip_kernel_execute", { method: "POST", body: JSON.stringify({ p_command: { type } }) })).status, 200, type);
  });
  const reviewedRequests: [string, string[]][] = [
    ['4200', ['rent_buddy_bookings?select=' + BOOKING_COLUMNS.replace(/\s/g, '')]],
    ['4263', ['event_menu_private_hides?select=event&viewer=eq.x&event=in.(a,b)']],
    ['4302', ['compass_served_recommendations?select=first_visible_at,revoked_at']],
    ['4345', ['compass_served_recommendations?select=first_visible_at,revoked_at']],
    ['4202', ['rent_buddy_bookings?select=rab_accepted_version','rent_buddy_bookings?select=rab_quote_retired',
      'rent_buddy_bookings?select=rab_quote_version','rent_buddy_bookings?select=rab_starts_at']],
    ['4297', ['rank_events?select=item_id,first_visible_at','rpc/discovery_save_community_place']],
    ['4086', ['rpc/sync_discovery_osm_bookmark']],
    ['4355', ['rpc/discovery_save_community_place']],
    ['4337', ['rpc/event_manage_rsvp']],
    ['4356', ['rpc/event_manage_rsvp']],
    ['4357', ['rpc/event_manage_rsvp']],
    ['4358', ['rpc/event_manage_rsvp','rpc/event_remove_cohost']],
    ['4359', ['rpc/event_claim_offer_withdrawal_pushes']],
    ['4360', ['rpc/publish_safe_return_starts','rpc/start_reviewed_safe_return']],
    ['4361', ['rpc/start_reviewed_safe_return']],
    ['4362', ['notification_dispatch_pending?select=notification_id,notice:notifications!inner(*)','rpc/notification_dispatch_start','rpc/notification_insert_unless_duplicate']],
    ['4402', ['rpc/account_deletion_rules_ready','identity_copies_unconfirmed?select=reference']],
    ['4403', ['rpc/account_deletion_checks_ready','rpc/account_trail_payment_open','rpc/forget_settled_identity_requests','rpc/open_account_deletion_receipts','rpc/close_account_deletion_receipt',
      'identity_redaction_requests?select=phase','account_deletion_files_unconfirmed?select=path','account_deletion_receipt_checks?select=deletion_request_id']],
    ['4391', ['rpc/roam_my_withdrawals']],
    ['4395', ['rpc/trail_fare_credit_refused','rpc/trail_fare_due_credits','rpc/trail_fare_late_credit','rpc/trail_claim_fare_capture','rpc/trail_claim_funded_fare','rpc/trail_fare_due_releases','rpc/trail_fare_payment_window',
      'rpc/trail_fare_operator_cancel','rpc/trail_fare_operator_close','rpc/trail_fare_operator_correct','rpc/trail_fare_operator_find','rpc/trail_fare_operator_replaced','rpc/trail_fare_operator_return','rpc/trail_fare_operator_returns','rpc/trail_fare_return_owed','rpc/trail_fare_payer_told','rpc/trail_fare_pending_payers','rpc/trail_fare_unreleased']],
    ['4405', ['rpc/rab_open_booking_chat']],
    ['4406', ['rpc/rab_claim_ending_notices','rab_ending_notices?id=eq.x','rab_internal_holds?select=booking_id']],
    ['4410', ['rpc/publish_story','rpc/cancel_story_publication','story_publication_receipts?select=id']],
    ['4390', ['rpc/roam_issue_last_call']],
    ['4389', ['rpc/roam_calendar']],
    ['4388', ['rpc/roam_upcoming_panel']],
    ['4387', ['rpc/notification_insert_unless_duplicate','push_retry_queue?select=claim_nonce']],
    ['4392', ['rpc/rab_finance_operator','rpc/rab_reconcile_refund','rent_buddy_payment_refunds?select=first_sent_at']],
    ['4393', ['rpc/rab_buddy_debt','rpc/rab_close_failed_refund','rpc/rab_commit_payment','rpc/rab_payout_balance','rpc/rab_payout_credits','rpc/rab_refund_covered','rpc/rab_settle_dispute',
      'rpc/rab_standing_chargeback','rab_finance_decisions?select=id','rpc/rab_write_off_debt','rpc/rab_write_off_fare_loss','rent_buddy_booking_payments?select=loss_adjustment_minor','rent_buddy_payment_refunds?select=not_repeated_by']],
    ['4394', ['rpc/rab_reconcile_payout', 'rent_buddy_monthly_payouts?select=id,carried_payment_ids']],
    ['4412', ['rpc/rab_attach_booking_addons']],
    ['4414', ['rpc/auth_sessions_ended','notification_devices?select=auth_session_at,auth_session_id']],
    ['4419', ['rpc/account_booking_records_ready']],
    ['4420', ['rpc/account_table_rulings_ready','rpc/apply_account_table_ruling']],
    ['4421', ['rpc/account_table_doors_ready']],
    ['4440', ['rpc/trip_apply_departure']],
    ['4441', ['rpc/claim_trip_departure_notice','rpc/finish_trip_departure_notice']],
    ['4452', ['rpc/safe_return_start_live_share']],
    ['4455', ['rpc/release_interrupted_account_deletion']],
    ['4460', ['rpc/trail_departure_facts']],
    ['4462', ['notification_devices?select=layover_return_reminders_capable','notification_devices?select=push_token,layover_return_reminders_capable']],
    ['4467', ['rpc/rab_decide_booking_change','rpc/rab_raise_booking_change']],
    ['4469', ['rpc/friend_request_decide']],
    ['4472', ['rpc/rab_set_public_rating']],
    ['4492', ['rpc/rab_decide_booking_change','rpc/rab_raise_booking_change']],
    ['4461', ['rpc/assign_event_menu_community','event_menu_community_assignments?select=command_id']],
    ['4413', ['safe_return_pending_alerts?select=session_id,missed_at,audience,attempt','safe_return_pending_alerts?session_id=eq.x']],
    ['4364', ['rpc/event_claim_offer_withdrawal_pushes']],
    ['4367', ['rpc/compass_commit_memory']],
    ['4376', ['rpc/account_deletion_terminal_ready','rpc/remove_account_media_asset']],
    ['4377', ['rpc/memory_public_feed_scoped']],
    ['4378', ['rpc/account_deletion_terminal_ready','rpc/erase_account_post','rpc/erase_account_post_comments','rpc/prepare_account_auth_deletion']],
    ['4379', ['rpc/accept_generated_visual']],
    ['4386', ['rpc/rab_payout_balance','rpc/rab_payout_credits',
      'rent_buddy_monthly_payouts?select=gross_minor', 'rent_buddy_monthly_payouts?select=adjustment_minor',
      'rent_buddy_monthly_payouts?select=minimum_minor', 'rent_buddy_monthly_payouts?select=resolution']],
  ];
  for (const [prefix, paths] of reviewedRequests) {
    it(`checks the ${prefix} dependency before sending integrated requests`, async () => {
      // Two rows for one file prove nothing, also when one of them, or each, has the right checksum.
      for (const mode of ['missing', 'wrong', 'unknown', 'duplicate', 'right then wrong', 'wrong then right', 'verified']) {
        const sent: string[] = [];
        let reads = 0;
        const guarded = withV2SchemaCapability(base, async input => {
          const path = input instanceof Request ? input.url : String(input);
          if (path.includes('schema_migration_ledger')) {
            reads++;
            if (mode === 'unknown') throw Error('Synthetic ledger unavailable');
            return Response.json(ledger.flatMap(row => {
              const wrong = {...row, checksum: 'mismatch'};
              if (!row.filename.startsWith(prefix + '_') || mode === 'verified') return [row];
              return mode === 'missing' ? [] : mode === 'duplicate' ? [row, row]
                : mode === 'right then wrong' ? [row, wrong] : mode === 'wrong then right' ? [wrong, row] : [wrong];
            }));
          }
          sent.push(path);
          return Response.json([]);
        });
        // Use the service client's URL + init form so the requests actually
        // overlap even when the ledger immediately rejects. A Request body
        // clone may finish after that failure, starting a legitimate retry.
        const replies = await Promise.all(paths.map(path => guarded(url + path,
          path.startsWith('rpc/') ? {method:'POST', body:'{}'} : {})));
        for (const [i,response] of replies.entries()) {
          assert.equal(response.status, mode === 'verified' ? 200 : 503, `${mode} ${paths[i]}`);
        }
        assert.deepEqual(sent, mode === 'verified' ? paths.map(path => url + path) : [], mode);
        assert.equal(reads, 1);
        // A schema problem must not disable unrelated legacy reads or updates.
        for (const path of ['rank_events?select=served_at', 'rent_buddy_bookings?select=booking_date', 'notifications?select=read_at'])
          assert.equal((await guarded(url + path)).status, 200);
        assert.equal(reads, 1);
      }
    });
  }
  it("checks appointment and late rescue columns against their own receipts before sending booking inserts", async () => {
    const quote = ["rab_expected_generation", "rab_expected_quote", "rab_open_digest", "rab_party_fence",
      "rab_proof_expires", "rab_provider_version", "rab_source_version", "rab_terms_digest", "rab_zone"];
    const rescue = ["rab_rescue_of", "rab_rescue_revision"];
    for (const missing of ["4202_", "4207_", "none"]) {
      const sent: unknown[] = [];
      const guarded = withV2SchemaCapability(base, async (input, init) => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.filter(row => !row.filename.startsWith(missing)));
        sent.push(JSON.parse(String(init?.body)));
        return Response.json([]);
      });
      const insert = (row: object) => guarded(url + "rent_buddy_bookings", { method: "POST", body: JSON.stringify(row) });
      const ordinary = { status: "requested" };
      assert.equal((await insert(ordinary)).status, 200);
      const expected: object[] = [ordinary];
      for (const column of [...quote, ...rescue]) {
        const row = { [column]: null };
        const blocked = missing === (quote.includes(column) ? "4202_" : "4207_");
        assert.equal((await insert(row)).status, blocked ? 503 : 200, missing + column);
        if (!blocked) expected.push(row);
      }
      const both = { rab_quote_version: 1, rab_rescue_revision: 1 };
      assert.equal((await insert(both)).status, missing === "none" ? 200 : 503);
      if (missing === "none") expected.push(both);
      assert.deepEqual(sent, expected);
    }
  });
  it("checks admission on Going while preserving removals under the same management authority", async () => {
    for (const missing of ['4337_', '4356_', '4357_', '4358_']) {
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.filter(row => !row.filename.startsWith(missing)));
        return Response.json({});
      });
      for (const [action, status] of [['remove', null], ['status', 'cant_go'], ['status', 'going'], ['other', null]]) {
        const request = new Request(url + 'rpc/event_manage_rsvp', {
          method: 'POST', body: JSON.stringify({p_action: action, p_status: status}),
        });
        const allowed = missing !== '4358_' && (action === 'remove' || status === 'cant_go');
        assert.equal((await guarded(request)).status, allowed ? 200 : 503);
      }
    }
  });
  it("requires the exact post entity migration before reading or saving links", async () => {
    for (const method of ["GET","POST"]) for (const mode of ["missing", "wrong", "unreadable", "verified"]) {
      let sent = 0;
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger")) {
          if (mode === "unreadable") throw new Error("ledger unavailable");
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4375_") && mode !== "verified"
            ? mode === "missing" ? [] : [{ ...row, checksum: mode }] : [row]));
        }
        sent++;
        return Response.json("written");
      });
      const response = await guarded(url + "post_entity_mentions", { method, body: method === "POST" ? "[]" : undefined });
      assert.equal(response.status, mode === "verified" ? 200 : 503);
      assert.equal(sent, mode === "verified" ? 1 : 0);
    }
  });
  it("holds the push retry claim and the in-app notice behind 4387, and leaves enqueueing open", async () => {
    for (const mode of ["missing", "wrong", "verified"]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4387_") && mode !== "verified"
            ? mode === "missing" ? [] : [{ ...row, checksum: mode }] : [row]));
        sent.push(String(input));
        return Response.json([]);
      });
      const call = async (path: string, method: string, body: unknown) => (await guarded(url + path, { method, body: JSON.stringify(body) })).status;
      const expected = mode === "verified" ? 200 : 503;
      // The bodies PushRetryQueue.processQueue and insertInAppNotice send.
      assert.equal(await call("push_retry_queue?status=eq.queued&select=*", "PATCH", { status: "processing", claim_nonce: "n" }), expected);
      assert.equal(await call("rpc/notification_insert_unless_duplicate", "POST", { p_row: {}, p_fence: [] }), expected);
      assert.equal(sent.length, mode === "verified" ? 2 : 0, "a refused write never reaches the database");
      assert.equal(await call("push_retry_queue", "POST", { status: "queued", attempt_count: 1 }), 200);
    }
  });
  it("requires the exact Telegraph receipt before writing a request introduction", async () => {
    for (const mode of ["missing", "wrong", "unreadable", "verified"]) {
      let sent = 0;
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger")) {
          if (mode === "unreadable") throw new Error("ledger unavailable");
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4352_") && mode !== "verified"
            ? mode === "missing" ? [] : [{ ...row, checksum: mode }] : [row]));
        }
        sent++;
        return Response.json("written");
      });
      const response = await guarded(url + "rpc/telegraph_request_introduction", { method: "POST", body: "{}" });
      assert.equal(response.status, mode === "verified" ? 200 : 503);
      assert.equal(sent, mode === "verified" ? 1 : 0);
    }
  });
  it("requires verified filing status while keeping consent and offer inspection available", async () => {
    for (const mode of ["missing", "old", "current"]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4351_") && mode !== "current"
            ? mode === "missing" ? [] : [{ ...row, checksum: mode }] : [row]));
        sent.push(String(input));
        return Response.json({});
      });
      for (const op of ["status", "file", undefined]) {
        const request = new Request(url + "rpc/roam_recovery_action", { method: "POST", body: JSON.stringify({ op }) });
        assert.equal((await guarded(request)).status, mode === "current" ? 200 : 503);
      }
      assert.equal(sent.length, mode === "current" ? 3 : 0);
      for (const op of ["inspect", "consent", "revoke_grant", "release", "open"])
        assert.equal((await guarded(url + "rpc/roam_recovery_action", {method:"POST", body:JSON.stringify({op})})).status, 200);
    }
  });
  it("holds every Buddy answer behind its write-deadline owner without stranding a release or a fence", async () => {
    for (const [prefix, answers] of [
      ["4372_", [["rab_answer_open_request", "accept"], ["rab_answer_open_request", "decline"], ["rab_suggest_booking_changes"]]],
      ["4373_", [["rab_quote_action", "accept"], ["rab_quote_action", "withdraw"], ["rab_quote_action", "confirm"], ["rab_quote_action"],
        ["rab_owner_action", "execute"], ["rab_plan_accept"], ["rab_plan_confirm"], ["rab_plan_confirm_selection"]]],
      ["4374_", [["rab_owner_action", "execute"], ["rab_plan_accept"], ["rab_plan_confirm"], ["rab_plan_confirm_selection"], ["rab_accept_team_role"],
        ["rab_answer_open_request", "accept"], ["rab_answer_open_request", "decline"]]],
    ] as [string, [string, string?][]][]) for (const mode of ["missing", "old", "current"]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix) && mode !== "current"
            ? mode === "missing" ? [] : [{ ...row, checksum: mode }] : [row]));
        sent.push(input instanceof Request ? input.url : String(input));
        return Response.json({});
      });
      const post = (name: string, p_action?: string) =>
        guarded(new Request(url + "rpc/" + name, { method: "POST", body: JSON.stringify({ p_action }) }));
      for (const [name, action] of answers)
        assert.equal((await post(name, action)).status, mode === "current" ? 200 : 503, `${prefix} ${mode} ${name} ${action}`);
      assert.equal(sent.length, mode === "current" ? answers.length : 0, "a refused answer never reaches the database");
      for (const [name, action] of [["rab_quote_action", "release"], ["rab_owner_action", "read"], ["rab_owner_action", "fence"], ["rab_replay_quote_action", "accept"]] as const)
        assert.equal((await post(name, action)).status, 200, `${name} ${action}`);
    }
  });
  it("holds delivery behind the inbox receipt migration without blocking Roam admission", async () => {
    for (const mode of ["missing", "mismatch", "current"]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4350_") && mode !== "current"
            ? mode === "missing" ? [] : [{ ...row, checksum: "old" }] : [row]));
        sent.push(String(input));
        return Response.json({});
      });
      const rpc = (name: string, op: string) =>
        guarded(url + "rpc/" + name, { method: "POST", body: JSON.stringify({ op }) });
      for (const op of ["claim_app_inbox", "accepted", "suppressed"])
        assert.equal((await rpc("roam_delivery_step", op)).status, mode === "current" ? 200 : 503);
      for (const op of ["lookup", "settle"])
        assert.equal((await rpc("roam_inbox_delivery", op)).status, mode === "current" ? 200 : 503);
      assert.equal(sent.length, mode === "current" ? 5 : 0);
      assert.equal((await rpc("roam_admission_command", "withdraw")).status, 200);
    }
  });
  it("does not execute any unverified call, including embeds, computed fields and batch writes", async () => {
    let probes = 0;
    const guarded = withV2SchemaCapability(base, async (input, init) => {
      assert.equal(new URL(String(input)).pathname, "/rest/v1/schema_migration_ledger");
      assert.equal(init?.body, undefined);
      assert.equal(new Headers(init?.headers).get("prefer"), null);
      probes++;
      return Response.json(ledger.map(row => ({ ...row, checksum: "backfill" })));
    });
    const operations = [
      guarded(url + "trip_opportunity_place_reviews?select=place_id,opening_hours"),
      guarded(url + "rpc/event_menu_kernel_add", { method: "POST", body: "{}" }),
      guarded(url + "rab_appointment_notices?select=id"),
      guarded(url + "rent_buddy_reviews?select=*,policy:rab_review_policies(version)"),
      guarded(url + "hidden_gems?roam_gem_place_key=in.(a)"),
      guarded(url + "rent_buddy_bookings", { method: "POST", headers: { prefer: "return=minimal" },
        body: JSON.stringify([{}, { reviewed_total_minor: 500 }]) }),
    ];
    for (const res of await Promise.all(operations)) assert.equal(res.status, 503);
    assert.equal(probes, 1);
  });
  it("asks for 4440 before the kernel ends a traveler's own place, and for no other plain command", async () => {
    for (const mode of ["missing", "wrong", "present"]) {
      const guarded = withV2SchemaCapability(base, async (input) => String(input instanceof Request ? input.url : input).includes("schema_migration_ledger")
        ? Response.json(ledger.flatMap((row) => row.filename.startsWith("4440_") && mode !== "present" ? mode === "missing" ? [] : [{ ...row, checksum: "old" }] : [row]))
        : Response.json({}));
      const kernel = async (type: string) => (await guarded(new Request(url + "rpc/trip_kernel_execute", { method: "POST", body: JSON.stringify({ p_command: { type, payload: {} } }) }))).status;
      assert.deepEqual([await kernel("LEAVE_TRIP"), await kernel("UPDATE_TRIP"), await kernel("REMOVE_PARTICIPANT")], [mode === "present" ? 200 : 503, 200, 200], mode);
    }
  });
  it("guards invitation decisions and return history while leaving unrelated requests alone", async () => {
    for (const prefix of ["4325_","4326_","4327_","4328_","4329_"]) {
      for (const mode of ["missing","wrong","present"]) {
        const sent:string[]=[];
        let probes=0;
        const guarded=withV2SchemaCapability(base,async input=>{
          const path=input instanceof Request ? input.url : String(input);
          if(path.includes("schema_migration_ledger")) {
            probes++;
            return Response.json(ledger.flatMap(row=>row.filename.startsWith(prefix) && mode!=="present"
              ? mode==="missing" ? [] : [{...row,checksum:"old"}] : [row]));
          }
          sent.push(path);
          return Response.json({});
        });
        const kernel=(type:string)=>new Request(url+"rpc/trip_kernel_execute",{
          method:"POST",body:JSON.stringify({p_command:{type,payload:{}}}),
        });
        for (const input of [kernel("ADD_PLAN"),kernel("UPDATE_TRIP"),url+"message_thread_members?select=left_at,visible_from_at"])
          assert.equal((await guarded(input)).status,200);
        assert.equal(probes,0);
        sent.length=0;
        const required=mode==="present"?200:503;
        for(const name of ["trip_invitation_response_once","trip_open_return_invite","trip_legacy_invitation_response"])
          assert.equal((await guarded(url+"rpc/"+name,{method:"POST",body:"{}"})).status,required,prefix+name);
        if (required===503) assert.deepEqual(sent,[]);
        for(const type of ["INVITE_PARTICIPANT","ADD_PARTICIPANT","ACCEPT_INVITE","DECLINE_INVITE","REMOVE_PARTICIPANT"])
          assert.equal((await guarded(kernel(type))).status,required,prefix+type);
        assert.equal((await guarded(url+"rpc/trip_kernel_execute",{method:"POST",body:"{"})).status,required);
        const expected=prefix==="4329_"?required:200;
        const member=url+"message_thread_members";
        for(const input of [member+"?select=user_id,trip_return_from_at",member+"?or=(left_at.is.null,trip_access_ended_at.not.is.null)",
          new Request(member,{method:"PATCH",body:JSON.stringify({trip_access_ended_at:null})}),
          url+"message_threads?select=members:message_thread_members(user_id,trip_return_from_at)"])
          assert.equal((await guarded(input)).status,expected,prefix+mode);
        assert.equal(probes,1);
        if (expected===503) assert.deepEqual(sent,[]);
      }
    }
  });
  it("isolates Compass withdrawal, postcard retries, group presence and rejoined share history by their own migration receipts",async()=>{
    const checks=[
      {prefix:"4329_",requests:[["GET","message_thread_members?select=user_id,joined_at,left_at,trip_return_from_at,visible_from_sequence,visible_until_sequence"]]},
      {prefix:"4345_",requests:[["POST","rpc/compass_note_visible"]]},
      {prefix:"4338_",requests:[["POST","rpc/create_postcard_once"]]},
      {prefix:"4339_",requests:[["POST","rpc/admit_group_call"],["POST","rpc/end_empty_group_call"],
        ["GET","call_participants?select=join_id_required"],["GET","call_participants?select=status,join_id"],
        ["PATCH","call_participants?join_id=is.null"],["PATCH","call_participants?join_id=eq.123"]]},
    ] as const;
    for (const {prefix} of checks) for (const mode of ["missing","mismatch","unreadable","present"]) {
      const sent:string[]=[];
      const guarded=withV2SchemaCapability(base,async input=>{
        const path=input instanceof Request?input.url:String(input);
        if (path.includes("schema_migration_ledger")) {
          if (mode==="unreadable") return new Response(null,{status:503});
          return Response.json(ledger.flatMap(row=>row.filename.startsWith(prefix) && mode!=="present"
            ? mode==="missing"?[]:[{...row,checksum:"wrong"}]:[row]));
        }
        sent.push(path);
        return Response.json({});
      });
      for(const group of checks) for(const [method,path] of group.requests) {
        const blocked=mode==="unreadable" || (mode!=="present" && prefix===group.prefix);
        const before=sent.length;
        const result=await guarded(new Request(url+path,{method,...(method==="GET"?{}:{body:"{}"})}));
        assert.equal(result.status,blocked?503:200,prefix+mode+path);
        assert.equal(sent.length-before,blocked?0:1);
      }
      for(const path of ["posts?select=id","message_thread_members?select=user_id,left_at","call_participants?select=role,status"])
        assert.equal((await guarded(url+path)).status,200);
    }
  });
  it("checks the optional reader and its group, catalog and Trail owners before reading private options", async () => {
    for (const prefix of ["4265_", "4267_", "4268_", "4269_", "4275_", "4277_", "4288_", "4340_", "4278_", "4296_", "4308_", "4342_"]) {
      for (const mode of ["missing","mismatch","present"]) {
        const forwarded:string[]=[];
        const guarded=withV2SchemaCapability(base,async input=>{
          if (String(input).includes("schema_migration_ledger")) return Response.json(ledger.flatMap(row=>
            row.filename.startsWith(prefix) && mode!=="present"
              ? mode==="missing" ? [] : [{...row,checksum:"wrong"}] : [row]));
          forwarded.push(String(input));
          return Response.json({});
        });
        const status=mode==="present"?200:503;
        const rpc=(name:string)=>guarded(url+"rpc/"+name,{method:"POST",body:"{}"});
        assert.equal((await rpc("reviewed_trail_option_bookings")).status,status,prefix+mode);
        assert.equal(forwarded.length,status===200?1:0);
        const linkedOnly=["4278_","4296_","4308_","4342_"].includes(prefix);
        assert.equal((await rpc("reviewed_trail_options")).status,linkedOnly?200:status,prefix+mode);
        if(prefix==="4340_" || prefix==="4342_") {
          assert.equal((await rpc("ready_whole_trail")).status,200);
          assert.equal((await rpc("trip_group_review_action")).status,200);
        }
      }
    }
  });
  it("sends neither request of 4340 while the ledger cannot be read, and both once it can", async () => {
    const unreadable: Record<string, () => Response> = {
      "an error answer": () => new Response(null, { status: 503 }),
      "no answer": () => { throw new TypeError("fetch failed"); },
      "something that is not a list": () => Response.json({}),
    };
    for (const name of ["reviewed_trail_options", "reviewed_trail_option_bookings"]) for (const [how, answer] of Object.entries(unreadable)) {
      let readable = false;
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async (input) => {
        if (String(input).includes("schema_migration_ledger")) return readable ? Response.json(ledger) : answer();
        sent.push(new URL(String(input)).pathname);
        return Response.json({});
      });
      const ask = () => guarded(`${url}rpc/${name}`, { method: "POST", body: "{}" });
      const refused = await ask();
      const payload: unknown = await refused.json();
      assert.ok(payload !== null && typeof payload === "object" && "code" in payload);
      assert.deepEqual([refused.status, payload.code, sent], [503, "SCHEMA_UNKNOWN", []], `${name}: ${how}`);
      readable = true;
      assert.equal((await ask()).status, 200, `${name}: ${how}, and then the ledger`);
      assert.deepEqual(sent, [`/rest/v1/rpc/${name}`]);
    }
  });
  it("gates disputed fare reads and recording independently of group review withdrawal",async()=>{
    for(const mode of ["missing","mismatch","present"]) {
      const guarded=withV2SchemaCapability(base,async input=>{
        if(String(input).includes("schema_migration_ledger")) return Response.json(ledger.flatMap(row=>
          row.filename.startsWith("4320_") && mode!=="present"
            ? mode==="missing"?[]:[{...row,checksum:"wrong"}]:[row]));
        return Response.json({});
      });
      const rpc=(name:string)=>guarded(url+"rpc/"+name,{method:"POST",body:"{}"});
      for(const op of ["trail_fare_instruction","trail_record_fare_dispute"]) {
        assert.equal((await rpc(op)).status,mode==="present"?200:503);
      }
      assert.equal((await rpc("trip_group_review_action")).status,200);
    }
  });
  it("requires checked event evidence for both shadow readers and opt-ins while retaining ordinary reviews and withdrawal",async()=>{
    for(const prefix of ["4336_","4341_"]) for (const mode of ["missing","mismatch","present"]) {
      const sent:string[]=[];
      const guarded=withV2SchemaCapability(base,async input=>{
        const path=input instanceof Request?input.url:String(input);
        if(path.includes("schema_migration_ledger")) return Response.json(ledger.flatMap(row=>
          row.filename.startsWith(prefix) && mode!=="present" ? mode==="missing"?[]:[{...row,checksum:"changed"}] : [row]));
        sent.push(path);
        return Response.json({});
      });
      const status=mode==="present"?200:503;
      const rpc=(name:string,body:object)=>guarded(new Request(url+"rpc/"+name,{method:"POST",body:JSON.stringify(body)}));
      for(const name of ["read_discovery_menu_shadow","read_event_menu_shadow","event_menu_qualified_signals"])
        assert.equal((await rpc(name,{})).status,status);
      for(const name of ["publish_event_menu","publish_menu_creator_review"])
        assert.equal((await rpc(name,{p_kind:name==="publish_event_menu"?"source":"event",p:{evidence_source:"qualified_actions"}})).status,status);
      assert.equal(sent.length,status===200?5:0);
      assert.equal((await rpc("publish_event_menu",{p_kind:"withdraw",p:{}})).status,200);
      assert.equal((await rpc("publish_event_menu",{p_kind:"source",p:{trend_bp:0,exposures:0,successes:0}})).status,200);
      assert.equal((await rpc("publish_menu_creator_review",{p_kind:"trail",p:{reviewed_creator:"owner"}})).status,200);
    }
  });

  it("requires the current audience checks for event lists and every attributed mutation", async () => {
    for (const mode of ["missing", "mismatch", "present"]) {
      let forwarded = 0;
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger")) return Response.json(ledger.flatMap(row =>
          row.filename.startsWith("4336_") && mode !== "present" ?
            mode === "missing" ? [] : [{ ...row, checksum: "outdated" }] : [row]));
        forwarded++;
        return Response.json({});
      });
      for (const method of ["legacy_list", "legacy_action", "owned_save", "kernel_add", "legacy_add"]) {
        const response = await guarded(url + "rpc/event_menu_" + method, { method: "POST", body: "{}" });
        assert.equal(response.status, mode === "present" ? 200 : 503, mode + method);
      }
      assert.equal(forwarded, mode === "present" ? 5 : 0);
      assert.equal((await guarded(url + "events?select=id")).status, 200);
    }
  });

  for (const prefix of ["4309_", "4323_", "4330_"]) {
    it("keeps Roam effects closed without the " + prefix.slice(0, 4) + " receipt, including stale checksums", async () => {
      for (const mismatch of [false, true]) {
        const sent: string[] = [];
        const guarded = withV2SchemaCapability(base, async input => {
          const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
          if (path.endsWith("/schema_migration_ledger")) {
            return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix)
              ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
          }
          sent.push(path);
          return Response.json({});
        });
        const rpc = (name:string, op?:string) => guarded(url+"rpc/"+name,{method:"POST",body:JSON.stringify({op})});
        for (const op of ["delegate","reserve","execute"])
          assert.equal((await rpc("roam_coordinate",op)).status,503,op);
        for (const name of ["roam_core_enqueue","roam_core_claim","trail_enqueue_mixed","trail_mixed_claim","trail_mixed_effect_permit"])
          assert.equal((await rpc(name)).status,503,name);
        if (prefix==="4330_") {
          for (const op of ["propose", "consent", "submit"])
            assert.equal((await rpc("roam_trip_action", op)).status, 503, op);
          assert.equal((await rpc("roam_trip_action")).status, 503);
        }
        if (prefix==="4309_") assert.equal((await rpc("roam_core_finish_outcome")).status,503);
        assert.deepEqual(sent,[]);
        for (const op of ["undelegate","fence"])
          assert.equal((await rpc("roam_coordinate",op)).status,200,op);
        if (prefix==="4330_") {
          for (const op of ["read","revoke"]) {
            const request = new Request(url+"rpc/roam_trip_action", {method:"POST", body:JSON.stringify({op})});
            assert.equal((await guarded(request)).status,200,op);
          }
          assert.equal((await guarded(url+"rpc/roam_admission_command",{method:"POST",body:JSON.stringify({p_command:{action:"withdraw"}})})).status,200);
        }
        assert.equal((await rpc("trail_mixed_status")).status,200);
      }
    });
  }
  it("preserves a withdrawal request body and rejects ambiguous or overridden operations on an old schema", async () => {
    const sent: string[] = [];
    const guarded = withV2SchemaCapability(base, async input => {
      if (!(input instanceof Request)) return Response.json(ledger.filter(row => !row.filename.startsWith("4323_")));
      sent.push(await input.text());
      return Response.json({});
    });
    const make = (body: string) => new Request(url + "rpc/roam_coordinate", { method: "POST", body });
    const withdrawal = JSON.stringify({ op: "undelegate" });
    assert.equal((await guarded(make(withdrawal), { body: JSON.stringify({ op: "execute" }) })).status, 503);
    for (const payload of ["", "{", "null", "{}", '[{"op":"fence"}]', '{"op":"reserve"}']) {
      assert.equal((await guarded(make(payload))).status, 503);
    }
    assert.equal((await guarded(make(withdrawal))).status, 200);
    assert.deepEqual(sent, [withdrawal]);
  });
  it("reads the bounded ledger through the newest required migration and preserves the earlier owner checks", async () => {
    let probes = 0;
    const guarded = withV2SchemaCapability(base, async input => {
      const request = new URL(String(input));
      if (request.pathname.endsWith("/schema_migration_ledger")) {
        probes++;
        const range = /^\(filename\.gte\.(\d+),filename\.lt\.(\d+)\)$/.exec(request.searchParams.get("and") ?? "");
        assert.ok(range);
        const maximum = Number(request.searchParams.get("limit"));
        assert.ok(maximum >= Number(range[2])-Number(range[1]) && maximum <= 1000);
        return Response.json(ledger.filter(row=>row.filename >= range[1]! && row.filename < range[2]!).slice(0,maximum));
      }
      return Response.json({});
    });
    assert.equal((await guarded(url+"rpc/roam_coordinate",{method:"POST",body:'{"op":"execute"}'})).status,200);
    assert.equal(probes,1);
    const missing = withV2SchemaCapability(base, async () => Response.json(ledger.filter(row=>!row.filename.startsWith("4245_"))));
    assert.equal((await missing(url+"rpc/roam_coordinate",{method:"POST",body:'{"op":"undelegate"}'})).status,503);
  });
  for (const [prefix, paths] of [
    ["4354_", ["trail_claim_fare_capture", "trail_claim_funded_fare", "trail_service_evidence"]],
    ["4369_", ["trail_enqueue_mixed", "trail_mixed_claim", "trail_mixed_register", "trail_mixed_status"]],
  ] as const) {
    it("requires the " + prefix.slice(0, 4) + " replacement contract while keeping withdrawal available", async () => {
      for (const mismatch of [false, true]) {
        const sent: string[] = [];
        const guarded = withV2SchemaCapability(base, async input => {
          if (String(input).includes("schema_migration_ledger"))
            return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix)
              ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
          sent.push(String(input));
          return Response.json({});
        });
        const rpc = (name: string) => guarded(url + "rpc/" + name, { method: "POST", body: "{}" });
        for (const name of paths)
          assert.equal((await rpc(name)).status, 503, name);
        assert.deepEqual(sent, []);
        assert.equal((await guarded(url + "rpc/roam_admission_command", {
          method: "POST", body: JSON.stringify({ p_command: { action: "withdraw" } }),
        })).status, 200);
      }
    });
  }
  for (const prefix of ["4385_", "4395_"]) it(`refuses to open, hold or capture a Trail payment without ${prefix.slice(0, 4)}, before anything is sent, and keeps every way out`, async () => {
    for (const mismatch of [false, true]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix)
            ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
        sent.push(input instanceof Request ? input.url : String(input));
        return Response.json({});
      });
      const rpc = async (name: string, payload: unknown, whole = false) => {
        const init = { method: "POST", body: typeof payload === "string" ? payload : JSON.stringify(payload) };
        return (await (whole ? guarded(new Request(url + "rpc/" + name, init)) : guarded(url + "rpc/" + name, init))).status;
      };
      for (const whole of [false, true]) {
        for (const p of [{ instruction: "i", purpose: "hold" }, { instruction: "i" }, { instruction: null }, [], null]) {
          assert.equal(await rpc("trail_claim_funded_fare", { p }, whole), 503, JSON.stringify(p));
          assert.equal(await rpc("trail_claim_fare_capture", { p }, whole), 503, JSON.stringify(p));
        }
        for (const malformed of ["", "{", "null", "{}"]) assert.equal(await rpc("trail_claim_funded_fare", malformed, whole), 503, malformed);
      }
      assert.deepEqual(sent, []);
      for (const whole of [false, true]) assert.equal(await rpc("trail_claim_funded_fare", { p: { version: "v", quote: "q" } }, whole), 200, "a reservation of limits names no payment");
      for (const op of ["history", "page", "budget", "authorize", "withdraw", "request_cancel", "request_void"]) assert.equal(await rpc("trail_fare_instruction", { op }), 200, op);
      for (const op of ["read", "withdraw", "withdraw_payment", "decline_payment"]) assert.equal(await rpc("trail_review_action", { op }), 200, op);
      for (const name of ["trail_link_fare_intent", "trail_record_fare_release", "trail_fare_credit"]) assert.equal(await rpc(name, {}), 200, name);
    }
  });
  for (const prefix of ["4331_", "4332_", "4353_", "4368_"]) {
    it("requires the " + prefix.slice(0, 4) + " admission proof contract for the corresponding recovery paths", async () => {
      for (const mismatch of [false,true]) {
        const writes:string[]=[];
        const guarded=withV2SchemaCapability(base,async input=>{
          if(String(input).includes("schema_migration_ledger"))
            return Response.json(ledger.flatMap(row=>row.filename.startsWith(prefix)
              ? mismatch ? [{...row,checksum:"old"}] : [] : [row]));
          writes.push(String(input));
          return Response.json({});
        });
        const rpc=(name:string,op?:string)=>guarded(url+"rpc/"+name,{method:"POST",body:JSON.stringify({op})});
        for(const name of ["trail_mixed_register","trail_enqueue_mixed","trail_mixed_claim","trail_mixed_effect_permit","trail_mixed_status","trail_departure_facts"])
          assert.equal((await rpc(name)).status,503,name);
        assert.deepEqual(writes,[]);
        if (prefix === "4353_" || prefix === "4368_") {
          for (const op of ["reserve", "execute"]) assert.equal((await rpc("roam_coordinate",op)).status,503,op);
          assert.equal((await rpc("roam_trip_action","submit")).status,503);
          assert.deepEqual(writes,[]);
          for (const op of ["read","consent","revoke"]) assert.equal((await rpc("roam_trip_action",op)).status,200,op);
        }
        for(const name of ["roam_core_enqueue","roam_core_claim","roam_core_finish","roam_core_finish_outcome"])
          assert.equal((await rpc(name)).status,prefix==="4331_"?503:200,name);
        for(const op of ["undelegate","fence","reconcile"])
          assert.equal((await rpc("roam_coordinate",op)).status,200,op);
        assert.equal((await guarded(url+"rpc/roam_admission_command",{method:"POST",body:JSON.stringify({p_command:{action:"withdraw"}})})).status,200);
      }
    });
  }
  it("requires current roster protection for admission, discovery and dispatch while preserving withdrawal", async () => {
    for (const mismatch of [false, true]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4343_")
            ? mismatch ? [{...row, checksum:"old"}] : [] : [row]));
        sent.push(String(input));
        return Response.json({});
      });
      const rpc = (name: string, payload: unknown = {}) =>
        guarded(url+"rpc/"+name, {method:"POST", body:JSON.stringify(payload)});
      for (const name of ["roam_activity_page","roam_activity_snapshot","roam_admission_command","roam_compass_outings","roam_coordinate","roam_core_claim","roam_core_enqueue","roam_group_upload","roam_open_activity","roam_people_peers","roam_trip_action","roam_trip_panel","roam_viewer_trips","roam_watch_trip_choice","roam_watch_trips","trail_departure_facts","trail_enqueue_mixed","trail_mixed_claim","trail_mixed_effect_permit","trail_mixed_register"]) {
        assert.equal((await rpc(name)).status,503,name);
      }
      for (const op of ["reserve","execute","delegate","review"])
        assert.equal((await rpc("roam_coordinate",{op})).status,503);
      for (const op of ["read","consent","submit"])
        assert.equal((await rpc("roam_trip_action",{op})).status,503);
      for (const action of ["approve","offer","accept_move","checkin","take_offer"])
        assert.equal((await rpc("roam_admission_command",{op:"withdraw",p_command:{action}})).status,503);
      assert.deepEqual(sent,[]);
      for (const op of ["fence","undelegate","reconcile"])
        assert.equal((await rpc("roam_coordinate",{op})).status,200);
      assert.equal((await rpc("roam_trip_action",{op:"revoke"})).status,200);
      assert.equal((await rpc("roam_watch_trip_choice",{op:"clear"})).status,200);
      for (const action of ["withdraw","end","pause","unpublish","revoke_cohost"])
        assert.equal((await rpc("roam_admission_command",{p_command:{action}})).status,200);
      assert.equal((await rpc("roam_core_finish_outcome")).status,200);
    }
  });
  it("requires the title history check for new reviews and approvals without blocking withdrawals", async () => {
    for (const mismatch of [false,true]) {
      const forwarded: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4349_")
            ? mismatch ? [{...row,checksum:"old"}] : [] : [row]));
        forwarded.push(String(input));
        return Response.json({});
      });
      const rpc=(name:string,body:string)=>guarded(url+"rpc/"+name,{method:"POST",body});
      const review=(op:string)=>rpc("trail_review_action",JSON.stringify({op}));
      assert.equal((await rpc("open_trail_itinerary","{}")).status,503);
      for (const op of ["allocate","share","approve","approve_attendance","approve_payment","other"])
        assert.equal((await review(op)).status,503,op);
      assert.equal((await rpc("trail_review_action","{")).status,503);
      assert.deepEqual(forwarded,[]);
      for (const op of ["read","withdraw","withdraw_payment","withdraw_attendance","decline_payment","decline_attendance"])
        assert.equal((await review(op)).status,200,op);
      assert.equal((await rpc("trail_reconcile_fare_credit","{}")).status,200);
      assert.equal(forwarded.length,7);
    }
  });
  it("requires the dispatch and host checks to acquire seats while preserving stop and receipt recovery", async () => {
    for (const prefix of ["4333_", "4348_", "4353_", "4368_"]) for (const mismatch of [false,true]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix)
            ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
        sent.push(String(input));
        return Response.json({});
      });
      const rpc = (name: string, body: unknown) =>
        guarded(url+"rpc/"+name, {method:"POST",body:JSON.stringify(body)});
      const endpoint="roam_admission_command";
      for (const action of ["approve","offer","take_offer","unknown",null]) {
        assert.equal((await rpc(endpoint,{op:"withdraw",p_command:{action}})).status,503,prefix);
      }
      assert.equal((await rpc("trail_mixed_effect_permit",{})).status,503,prefix);
      assert.deepEqual(sent,[]);
      for (const action of ["withdraw","end","pause","unpublish","revoke_cohost","checkin","request"]) {
        const request=new Request(url+"rpc/"+endpoint,{method:"POST",body:JSON.stringify({p_command:{action}})});
        assert.equal((await guarded(request)).status,200,action);
        assert.equal(request.bodyUsed,false);
      }
      assert.equal((await rpc("roam_coordinate",{op:"reconcile"})).status,200);
      assert.equal((await rpc("roam_coordinate",{op:"fence"})).status,200);
    }
  });
  it("requires the withdrawal revision for new dispatches and permits stopping or reconciling older work", async () => {
    for (const mismatch of [false, true]) {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        if (String(input).includes("schema_migration_ledger"))
          return Response.json(ledger.flatMap(row => row.filename.startsWith("4363_")
            ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
        sent.push(String(input));
        return Response.json({});
      });
      const rpc = (name: string, op?: string) =>
        guarded(url + "rpc/" + name, { method: "POST", body: JSON.stringify({ op }) });
      for (const op of ["reserve", "execute", "proposal", "delegate", "unknown"])
        assert.equal((await rpc("roam_coordinate", op)).status, 503, op);
      for (const op of ["consent", "submit"])
        assert.equal((await rpc("roam_trip_action", op)).status, 503, op);
      for (const name of ["roam_core_enqueue", "roam_core_claim", "trail_enqueue_mixed", "trail_mixed_register",
        "trail_mixed_claim", "trail_mixed_effect_permit", "roam_replace_trip_draft"])
        assert.equal((await rpc(name, "revoke")).status, 503, name);
      assert.deepEqual(sent, []);
      for (const op of ["fence", "undelegate", "reconcile"])
        assert.equal((await rpc("roam_coordinate", op)).status, 200, op);
      for (const op of ["read", "revoke"])
        assert.equal((await rpc("roam_trip_action", op)).status, 200, op);
      assert.equal((await rpc("roam_core_finish_outcome")).status, 200);
    }
  });
  it("requires current draft, dispatch, consent and roster contracts to change travelers", async () => {
    for (const prefix of ["4309_", "4323_", "4330_", "4333_", "4334_", "4343_", "4346_", "4363_"]) {
      for (const mismatch of [false, true]) {
        const sent: string[] = [];
        const guarded = withV2SchemaCapability(base, async input => {
          if (String(input).includes("schema_migration_ledger"))
            return Response.json(ledger.flatMap(row => row.filename.startsWith(prefix)
              ? mismatch ? [{ ...row, checksum: "old" }] : [] : [row]));
          sent.push(String(input));
          return Response.json({});
        });
        const rpc = (name: string, op?: string) =>
          guarded(url + "rpc/" + name, { method: "POST", body: JSON.stringify({ op }) });
        assert.equal((await rpc("roam_replace_trip_draft", "revoke")).status, 503, prefix);
        assert.deepEqual(sent, []);
        if (prefix === "4346_") {
          for (const op of ["read", "propose", "revoke"])
            assert.equal((await rpc("roam_trip_action", op)).status, 200);
          assert.equal((await rpc("roam_coordinate", "undelegate")).status, 200);
        }
      }
    }
    const ready = withV2SchemaCapability(base, async input =>
      Response.json(String(input).includes("schema_migration_ledger") ? ledger : {}));
    assert.equal((await ready(url + "rpc/roam_replace_trip_draft", { method: "POST" })).status, 200);
  });
  for (const prefix of ["4333_", "4334_"]) {
    it("requires the " + prefix.slice(0, 4) + " mixed worker contract before new effects", async () => {
      for (const mismatch of [false,true]) {
        const writes:string[]=[];
        const guarded=withV2SchemaCapability(base,async input=>{
          if(String(input).includes("schema_migration_ledger"))
            return Response.json(ledger.flatMap(row=>row.filename.startsWith(prefix)
              ? mismatch ? [{...row,checksum:"old"}] : [] : [row]));
          writes.push(String(input));
          return Response.json({});
        });
        const rpc=(name:string,op?:string)=>guarded(url+"rpc/"+name,{method:"POST",body:JSON.stringify({op})});
        for(const name of ["trail_mixed_register","trail_enqueue_mixed","trail_mixed_claim","trail_mixed_effect_permit"])
          assert.equal((await rpc(name)).status,503,name);
        for (const op of ["reserve","execute",undefined])
          assert.equal((await rpc("roam_coordinate",op)).status,503,op);
        assert.equal((await rpc("roam_trip_action","submit")).status,503);
        assert.deepEqual(writes,[]);
        for(const op of ["review","proposal","delegate","undelegate","fence","reconcile"])
          assert.equal((await rpc("roam_coordinate",op)).status,200,op);
        for(const op of ["read","consent","propose","revoke"])
          assert.equal((await rpc("roam_trip_action",op)).status,200,op);
        assert.equal((await rpc("trail_mixed_status")).status,200);
        assert.equal((await guarded(url+"rpc/roam_admission_command",{method:"POST",body:JSON.stringify({p_command:{action:"withdraw"}})})).status,200);
      }
    });
  }
  it("distinguishes an absent bookmark owner from an untrusted receipt before allowing older writes", async () => {
    const file = "4086_sync_discovery_osm_bookmark.sql";
    for (const mode of ["absent", "wrong", "duplicate", "unreadable", "malformed", "partial"] as const) {
      const guarded = withV2SchemaCapability(base, async input => {
        const request = new URL(String(input));
        assert.ok(request.pathname.endsWith("/schema_migration_ledger"), "no writer may run");
        const range = request.searchParams.get("and") ?? "";
        assert.match(range, /filename\.gte\.4086/);
        if (mode === "unreadable") throw Error("offline");
        const rows = ledger.filter(row => row.filename !== file);
        if (mode === "malformed") return Response.json([...rows, null]);
        if (mode === "partial") return Response.json(rows, { status: 206 });
        if (mode === "duplicate") rows.push(...ledger.filter(row => row.filename === file));
        if (mode !== "absent") rows.push({filename: file, checksum: "wrong"});
        return Response.json(rows);
      });
      const result = await guarded(url + "rpc/sync_discovery_osm_bookmark", {method:"POST", body:"{}"});
      assert.equal(result.status, 503, mode);
      assert.deepEqual(await result.json(), mode === "absent"
        ? { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." }
        : { code: "SCHEMA_UNKNOWN", message: "Database readiness unavailable." }, mode);
    }
  });

  it("requires the replacement migration before registration, dispatch or departure", async () => {
    const requests:string[]=[];
    const guarded=withV2SchemaCapability(base,async input=>{
      if(String(input).includes("schema_migration_ledger"))
        return Response.json(ledger.filter(row=>!row.filename.startsWith("4318_")));
      requests.push(String(input));
      return Response.json({});
    });
    for(const call of ["trail_mixed_register","trail_enqueue_mixed","trail_mixed_claim","trail_mixed_effect_permit","trail_departure_facts"])
      assert.equal((await guarded(url+"rpc/"+call,{method:"POST",body:"{}"})).status,503,call);
    assert.deepEqual(requests,[]);
    assert.equal((await guarded(url+"rpc/trail_mixed_status")).status,200);
  });
  it("records no trail fare dispute until both 4320 and 4347 are in place, and leaves fare reads to 4320", async () => {
    const ledger = migrationContracts.map(([filename, checksum]) => ({ filename, checksum }));
    const sent = async (fn: string, rows: typeof ledger) => {
      const calls: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        const path = String(input instanceof Request ? input.url : input);
        if (path.includes("schema_migration_ledger")) return Response.json(rows);
        calls.push(path); return Response.json(null);
      });
      const result = await guarded(base + "/rest/v1/rpc/" + fn, { method: "POST", body: "{}" });
      return [result.status, calls.length];
    };
    const without = (n: string) => ledger.filter(row => !row.filename.startsWith(n));
    const stale = ledger.map(row => row.filename.startsWith("4347_") ? { ...row, checksum: "0".repeat(64) } : row);
    for (const rows of [without("4320_"), without("4347_"), stale]) assert.deepEqual(await sent("trail_record_fare_dispute", rows), [503, 0]);
    for (const rows of [without("4347_"), stale]) for (const fn of ["trail_unposted_fare_losses", "trail_post_fare_chargeback"]) assert.deepEqual(await sent(fn, rows), [503, 0]);
    assert.deepEqual(await sent("trail_fare_instruction", without("4347_")), [200, 1], "fare history, budgets and refunds do not wait for 4347");
    for (const fn of ["trail_record_fare_dispute", "trail_unposted_fare_losses", "trail_post_fare_chargeback"]) assert.deepEqual(await sent(fn, ledger), [200, 1]);
  });

  it("avoids repeated failed probes on automatic reads and preserves real service backoff", async () => {
    let probes = 0;
    let requests = 0;
    const path = url + "trip_opportunity_place_reviews?select=opening_hours";
    const guarded = withV2SchemaCapability(base, async input => {
      if (String(input).includes("schema_migration_ledger")) {
        if (++probes === 1) throw Error("offline");
        return Response.json(ledger);
      }
      requests++;
      return Response.json({ code: "UPSTREAM" }, { status: 503, headers: { "Retry-After": "9" } });
    });
    for (const attempt of [0, 1, 2, 3]) {
      const res = await guarded(path, attempt ? { headers: { "X-Retry-Count": String(attempt) } } : {});
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), "0");
      assert.deepEqual(await res.json(), { code: "SCHEMA_UNKNOWN", message: "Database readiness unavailable." });
    }
    assert.equal(probes, 1);
    assert.equal(requests, 0);
    const fresh = await guarded(path);
    assert.equal(probes, 2);
    assert.equal(requests, 1);
    assert.equal(fresh.status, 503);
    assert.equal(fresh.headers.get("retry-after"), "9");
    assert.deepEqual(await fresh.json(), { code: "UPSTREAM" });
    const missing = await withV2SchemaCapability(base, async () => Response.json([]))(path);
    assert.equal(missing.status, 503);
    assert.equal(missing.headers.get("retry-after"), "0");
    assert.deepEqual(await missing.json(), { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." });
  });
  it("keeps legacy traffic independent, retries transient failures and isolates project clients", async () => {
    let reads = 0;
    const calls: string[] = [];
    const guarded = withV2SchemaCapability(base, async input => {
      if (String(input).includes("schema_migration_ledger")) {
        if (++reads === 1) throw Error("offline");
        return Response.json(ledger);
      }
      calls.push(String(input));
      return Response.json({});
    });
    const legacy = url + "rent_buddy_bookings?select=id";
    const command = url + "rpc/trail_review_action";
    await guarded(legacy);
    assert.equal(reads, 0);
    assert.equal((await guarded(command)).status, 503);
    assert.equal((await guarded(command)).status, 200);
    assert.deepEqual(calls, [legacy, command]);
    const other = withV2SchemaCapability(base, async () => Response.json([]));
    assert.equal((await other(command)).status, 503);
  });
});

import { MEMORY_CANDIDATE_ORIGIN, PASSPORT_MEMORY_SOURCES } from "../lib/capability/registry.js";
import { probeSchemaReadiness } from "../lib/capability/schemaCapability.js";
import { loadPassportMemoryPeople } from "../services/passport/PassportMemoryPeople.js";

describe("Memory source capability refusal", () => {
  it("requires an explicit true from the existing read-only origin probe", async () => {
    for (const [response, expected] of [
      [{ data: true, error: null }, "ready"],
      [{ data: false, error: null }, "missing"],
      [{ data: null, error: { code: "PGRST202" } }, "missing"],
      [{ data: null, error: { code: "42883" } }, "missing"],
      [{ data: null, error: { code: "42501" } }, "unknown"],
      [{ data: "true", error: null }, "unknown"],
      [{ data: true }, "unknown"], [undefined, "unknown"],
    ] as const) {
      const calls: string[] = [];
      const sc = { rpc: async (name: string) => { calls.push(name); return response; } };
      assert.equal((await probeSchemaReadiness(sc, MEMORY_CANDIDATE_ORIGIN, { force: true })).state, expected);
      assert.deepEqual(calls, ["memory_candidate_origin_ready"]);
    }
    const sc = { rpc: async () => { throw new Error("offline"); } };
    assert.equal((await probeSchemaReadiness(sc, MEMORY_CANDIDATE_ORIGIN)).state, "unknown");
  });
  it("declares only an audited stable SQL boolean function as an executable probe", () => {
    for (const def of Object.values(CAPABILITIES)) {
      const name = def.requires.readOnlyBooleanProbe?.name;
      if (!name) continue;
      assert.ok(def.requires.functions?.includes(name));
      const sql = def.providedBy.map(file => readFileSync(join(MIGRATIONS, file), "utf8")).join("\n");
      assert.match(sql, new RegExp(`FUNCTION public\\.${name}\\(\\)\\s+RETURNS boolean LANGUAGE sql STABLE`));
    }
  });
  it("missing or unreadable Passport storage remains unavailable before private reads or commands", async () => {
    for (const error of [{ code: "42P01" }, { code: "42703" }, { code: "42501" }]) {
      const tables: string[] = [];
      const sc = { from(table: string) { tables.push(table); return { select() { return { eq() { return { maybeSingle: async () => ({ data: null, error }) }; } }; } }; }, rpc: async () => { throw new Error("Commands are not probes"); } };
      const result = await loadPassportMemoryPeople(sc as never, "owner", ["scrapbook"]);
      assert.deepEqual([...result], [["scrapbook", { state: "unavailable" }]]);
      assert.deepEqual(tables, ["passport_memory_sources"]);
    }
    const sc = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }), rpc: async () => { throw new Error("Never invoke the writer as a probe"); } };
    assert.equal((await probeSchemaReadiness(sc, PASSPORT_MEMORY_SOURCES)).state, "ready");
  });
});

describe("Story publication when the 4410 receipt cannot be verified", () => {
  for (const code of ["SCHEMA_UNKNOWN", "SCHEMA_MISSING"]) {
    it(`returns a retryable result without taking the old insert path on ${code}`, async () => {
      const { answerPublication, cancelStoryPublication } = await import("../services/stories/storyPublication.js");
      const service = { rpc: async () => ({ data: null, error: { code } }) };
      const upload = { bucket: "post-media", path: "owner/upload" };
      for (const operation of [null, "operation"]) {
        let status = 0;
        let body: unknown;
        const res = {
          status(value: number) { status = value; return this; },
          json(value: unknown) { body = value; },
        };
        assert.equal(await answerPublication(res as never, service, "owner", operation, upload, {}, "id"), true);
        assert.equal(status, 503);
        assert.equal((body as { error: string }).error, "degraded_unavailable");
      }
      assert.deepEqual(await cancelStoryPublication(service, "owner", "operation", upload), { outcome: "unavailable" });
    });
  }
});

describe("Story publication when readiness passed but the RPC is absent", () => {
  for (const code of ["PGRST202", "42883"]) {
    it(`allows the legacy insert only without an operation ID on ${code}`, async () => {
      const { answerPublication, cancelStoryPublication } = await import("../services/stories/storyPublication.js");
      const service = { rpc: async () => ({ data: null, error: { code } }) };
      const upload = { bucket: "post-media", path: "owner/upload" };
      let status = 0;
      const res = { status(value: number) { status = value; return this; }, json() {} };
      assert.equal(await answerPublication(res as never, service, "owner", null, upload, {}, "id"), false);
      assert.equal(status, 0);
      assert.equal(await answerPublication(res as never, service, "owner", "operation", upload, {}, "id"), true);
      assert.equal(status, 503);
      assert.deepEqual(await cancelStoryPublication(service, "owner", "operation", upload), { outcome: "unavailable" });
    });
  }
});
