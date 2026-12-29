#!/usr/bin/env node
// make-verifier.mjs --pr827 <migrations dir> --replays <crosswalk-out> : print verify-target.sql.
// The expected receipts come from the two trees; the expected triggers and function
// bodies come from the replays. Regenerate it whenever either tree changes; CI fails
// if the committed file is out of date.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { checksumOf } from '../../../scripts/src/apply-migrations.ts';
import { FOLLOWUPS, leftOut, readTrees } from './trees.mjs';
const opt = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
const IN = resolve(opt('replays'));
const { own827, ownRelease, read } = readTrees(resolve(opt('pr827')));
const lastRelease = ownRelease.at(-1).slice(0, 4);
// 4407 needs the commission tables of PR 827, so it and every later file can only follow both
// histories. They are a group of their own, and their facts come from the merged replay.
const followups = ownRelease.filter((f) => f >= FOLLOWUPS && !leftOut.includes(f));
const lastAlone = ownRelease.filter((f) => f < FOLLOWUPS).at(-1).slice(0, 4);
const group = (f) => (f >= FOLLOWUPS ? `release ${followups[0].slice(0, 4)}-${lastRelease}` : f < '4318' && !/^407[56]_/.test(f) ? 'release 4200-4317' : `release 4075, 4076, 4318-${lastAlone}`);
const expected = [...own827.map((f) => ['PR 827', f, checksumOf(read(f))]), ...ownRelease.map((f) => [group(f), f, checksumOf(read(f))])];

const unescape = (s) => s.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\' })[c] ?? c);
const catalogOf = (arm, label) => new Map(readFileSync(join(IN, arm, `catalog-${label}.tsv`), 'utf8').split('\n').filter(Boolean).map((r) => { const [k, key, def] = r.split('\t'); return [`${k}\t${key}`, unescape(def)]; }));
const filesOf = (arm) => JSON.parse(readFileSync(join(IN, arm, 'files.json'), 'utf8'));
const base = catalogOf('release', 'base');
// The states a target can be in are: neither history, or each group of files in full.
// Several functions are replaced more than once inside the release history, so the body
// to expect depends on how far that history got. Every group's end is recorded here.
const ends = [['release 4200-4317', catalogOf('shared-ci', '1-release')], [group('4318'), catalogOf('release', '1-release')], ['PR 827', catalogOf('pr827', '1-pr827')]];
const WATCH = /\.(roam_calendar|roam_upcoming_panel|roam_consume_review|roam_coordinate|roam_trip_action|roam_issue_last_call|roam_inbox_delivery|roam_unscoped_delivery_step|rab_payout_balance|rab_dispatch_guard|rab_payout_credits|notification_insert_unless_duplicate|notification_require_guarded_writer|notification_require_retry_claim|resolve_notification_dispatch|claim_rent_buddy_payout_dispatch|reconcile_verified_booking_commission|rab_segment_statement|rab_require_settled_disputes|mention_notice_allowed|rab_studio_edit|approve_rent_buddy_shared_trip|trail_fare_instruction_internal|trail_fare_instruction_unfenced|trail_fare_capture_pending|trail_review_action_4097)\(/;
const bodyHash = (def) => { const m = /\nAS (\$[A-Za-z_]*\$)([\s\S]*)\1\n/.exec(def ?? ''); return m ? createHash('md5').update(m[2]).digest('hex') : ''; };
const joint = filesOf('merged').filter((f) => f.filename >= FOLLOWUPS);
if (joint.some((f) => f.status !== 'applied') || JSON.stringify(joint.map((f) => f.filename)) !== JSON.stringify(followups)) throw new Error('the merged replay must apply every file that follows both histories, in order');
const middle = catalogOf('merged', 'before-followups'), latest = catalogOf('merged', '6-release');
const functions = [];
for (const k of new Set([...ends.flatMap(([, c]) => [...c.keys()]), ...latest.keys()])) {
  const [kind, key] = k.split('\t');
  const replaced = bodyHash(middle.get(k)) !== bodyHash(latest.get(k));
  if (kind !== 'function' || !(base.has(k) || replaced || WATCH.test(key))) continue;
  const start = bodyHash(base.get(k));
  if (base.has(k) && !start) continue; // not written as a quoted body, so there is nothing to compare
  const [early, late, pr827] = ends.map(([, c]) => bodyHash(c.get(k)));
  const rows = [['0', '', start]];
  if (early !== start) rows.push(['1', ends[0][0], early]);
  if (late !== early) rows.push(['2', ends[1][0], late]);
  if (pr827 !== start) { if (rows.length > 1) throw new Error(`${key} is replaced by both histories; the verifier cannot say which body to expect`); rows.push(['1', ends[2][0], pr827]); }
  if (replaced) rows.push(['4', group(FOLLOWUPS), bodyHash(latest.get(k))]);
  if (rows.length > 1) functions.push(...rows.map((r) => [key.replace(/(\(|, )[a-z_0-9]+ /g, '$1'), ...r]));
}
// Triggers: every file that adds, replaces or removes one, so the last recorded file decides.
const triggers = [];
for (const c of [...base.keys()].filter((k) => k.startsWith('trigger\t'))) { const [s, t, ...n] = c.split('\t')[1].split('.'); triggers.push(['', `${s}.${t}`, n.join('.'), 'present']); }
const touched = new Set();
for (const f of [...filesOf('release'), ...filesOf('pr827'), ...joint]) for (const c of f.changes) if (c.kind === 'trigger') { const [s, t, ...n] = c.key.split('.'); touched.add(`${s}.${t}\t${n.join('.')}`); triggers.push([f.filename, `${s}.${t}`, n.join('.'), c.op === 'remove' ? 'absent' : 'present']); }
triggers.splice(0, triggers.length, ...triggers.filter((r) => touched.has(`${r[1]}\t${r[2]}`)));
// Everything else that the follow-up files add, change or remove, by the last file that did so.
// catalog.sql defines each fact for the replay and for the target alike. PostgreSQL 17 adds
// MAINTAIN to every grant of ALL, so that privilege is left out on both sides.
const catalogSource = /^WITH ([\s\S]*?\n\))\nSELECT kind, key,/m.exec(readFileSync(join(import.meta.dirname, 'catalog.sql'), 'utf8'))[1];
// The target joins hundreds of expected objects to the same catalog. Inlining
// facts can repeat catalog lookups per object until the read-only check times out.
// Keep the replay's standalone catalog query unchanged.
const facts = 'facts(kind, key, def) AS (';
if (!catalogSource.includes(facts)) throw new Error('Missing catalog facts CTE');
const CATALOG = catalogSource.replace(facts, 'facts(kind, key, def) AS MATERIALIZED (');
const CLIENTS = ['PUBLIC', 'anon', 'authenticated', 'service_role'];
const factHash = (k) => (latest.has(k) ? createHash('md5').update(k.startsWith('grant-') ? latest.get(k).replace(/,?MAINTAIN\*?/, '') : latest.get(k)).digest('hex') : '');
const lastFile = new Map();
// Nothing after 4406 touches the rights on these, so they are looked up in the release history.
const WATCH_RIGHTS = /^public\.(roam_coordinate|roam_trip_action)\(/;
for (const f of filesOf('release')) for (const { kind, key, op } of f.changes) if (WATCH_RIGHTS.test(key)) {
  if (kind === 'function' && op === 'add') for (const role of CLIENTS) lastFile.set(`grant-function\t${key} TO ${role}`, f.filename);
  if (kind === 'grant-function' && CLIENTS.some((role) => key.endsWith(` TO ${role}`))) lastFile.set(`${kind}\t${key}`, f.filename);
}
for (const f of joint) for (const { kind, key, op } of f.changes) {
  if (/^(table|view|sequence|column|constraint|index|policy|rls|enum)$/.test(kind) || (kind.startsWith('grant-') && CLIENTS.some((role) => key.endsWith(` TO ${role}`)))) lastFile.set(`${kind}\t${key}`, f.filename);
  // Nobody else may use what these files created, whatever the target grants by default.
  if (op === 'add' && /^(table|view|sequence|function)$/.test(kind)) for (const role of CLIENTS) lastFile.set(`grant-${kind === 'function' ? kind : 'relation'}\t${key} TO ${role}`, f.filename);
}
const objects = [...lastFile].map(([k, file]) => [file, ...k.split('\t'), factHash(k)]);
// What a file takes away where a database has it. No committed file makes these, so no replay can show them, and the
// list is written by hand. Once the file is recorded, the object has to be gone.
const RETIRED = [
  ['4468', 'constraint', 'public.rent_buddy_bookings.rb_accepted_slot_overlap'],
  ['4472', 'trigger', 'public.rent_buddy_reviews.rb_set_review_deadline'],
];
for (const [number, kind, key] of RETIRED) {
  const file = followups.find((f) => f.startsWith(`${number}_`));
  if (!file || latest.has(`${kind}\t${key}`)) throw new Error(`${key}: ${number} does not retire it here`);
  objects.push([file, kind, key, '']);
}
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const values = (rows) => rows.sort((a, b) => (a.join() < b.join() ? -1 : 1)).map((r) => `  (${r.map(q).join(',')})`).join(',\n');

process.stdout.write(`-- verify-target.sql: read-only check of one database against both histories.
-- GENERATED by make-verifier.mjs from ${own827.length} PR 827 files (to ${own827.at(-1).slice(0, 4)}) and ${ownRelease.length} release files (to ${lastRelease}).
--
--   psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f verify-target.sql
--
-- It opens a READ ONLY transaction, reads catalogs, receipts and row counts, and
-- rolls back. It prints no row contents. Run it as a role that can read the
-- ledger; a check this role may not make is a STOP, never assumed to pass.
--   STOP    do not apply anything until it is explained
--   REVIEW  a person must decide or confirm; see README.md
--   OK/INFO no action
-- psql exits 0 for OK or REVIEW, and 3 for STOP or an SQL error. Any other exit code
-- means the check did not run. The last line must start with RESULT.
-- "left out" means the planner recorded a file without running it, because
-- ORDER_OVERRIDES.json skips it, as decision D1 does with 4383.
\\set QUIET on
\\set ON_ERROR_STOP on
\\pset pager off
\\pset format unaligned
\\pset fieldsep ' | '
\\pset tuples_only on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
WITH expected(part, filename, sha256) AS (VALUES
${values(expected)}
), expected_trigger(filename, tbl, trg, state) AS (VALUES
${values(triggers)}
), expected_function(fn, seq, part, body_md5) AS (VALUES
${values(functions)}
), expected_object(filename, kind, key, md5) AS (VALUES
${values(objects)}
), ${CATALOG}, may_leave_out(filename) AS (VALUES
${values(leftOut.map((f) => [f]))}
), boundary(filename, tbl, priv) AS (VALUES
  ('4053_trail_audit_minimization.sql','public.discovery_admin_audit_events','SELECT'),
  ('4059_discovery_request_event_retention.sql','public.recommendations','SELECT'),
  ('4075_discovery_shadow_event_retention.sql','public.discovery_shadow_serves','SELECT'),
  ('4076_creator_booking_rate_publication.sql','public.creator_rule_versions','INSERT'),
  ('4054_discovery_ranking_debug_incidents.sql','public.ranking_debug_samples','SELECT')
), risk(label, tbl, cols, cond, before_file, verdict) AS (VALUES
  ('trail_open events that 4055 deletes','public.rank_events','event_type','event_type = ''trail_open''','4055_trail_open_consent.sql','REVIEW'),
  ('Trail audit rows whose detail 4053 reduces for good','public.discovery_admin_audit_events','subject_kind idempotency_key','subject_kind IN (''trail'',''trail_edge'') AND idempotency_key IS NOT NULL','4053_trail_audit_minimization.sql','REVIEW'),
  ('undismissed tag and mention notices that 4067 and 4071 re-check','public.notifications','event_type dismissed_at','dismissed_at IS NULL AND event_type IN (''trip.memory_tagged'',''pulse.user_tagged'',''telegraph.mention'')','4071_mention_notification_consent.sql','REVIEW'),
  ('unsent payouts older than 23 hours, which PR 827 code will not send after 4082','public.rent_buddy_monthly_payouts','state created_at','state IN (''planned'',''held'') AND created_at <= now() - interval ''23 hours''','4082_rent_buddy_payout_dispatch.sql','REVIEW'),
  ('unsent payouts that one branch''s server reads as possibly sent and the other as never sent','public.rent_buddy_monthly_payouts','state payout_ref failure_code first_dispatch_attempted_at','state IN (''planned'',''held'') AND payout_ref IS NULL AND coalesce(failure_code = ''no_answer_recorded'', false) <> (first_dispatch_attempted_at IS NOT NULL)','','STOP'),
  ('disputed payments recorded before 4344 can hold their evidence','public.rent_buddy_booking_payments','state','state IN (''disputed'',''reversed'')','4344_rab_payment_dispute_evidence.sql','REVIEW'),
  ('public reviews that 4213 hides','public.rent_buddy_reviews','is_public blind_until moderation_status','is_public AND (blind_until > now() OR moderation_status NOT IN (''approved'',''auto_approved''))','4213_rab_review_receipts.sql','REVIEW'),
  ('active bookings of one host that overlap, or last no time; 4200 refuses to apply while there are any','public.rent_buddy_bookings','status duration_h booking_date start_time buddy_id','status IN (''scheduled'',''confirmed'',''in_progress'') AND (duration_h <= 0 OR EXISTS (SELECT FROM public.rent_buddy_bookings o WHERE o.buddy_id = rent_buddy_bookings.buddy_id AND o.id <> rent_buddy_bookings.id AND o.status IN (''scheduled'',''confirmed'',''in_progress'') AND o.booking_date + coalesce(o.start_time, time ''00:00'') < rent_buddy_bookings.booking_date + coalesce(rent_buddy_bookings.start_time, time ''00:00'') + (CASE WHEN rent_buddy_bookings.start_time IS NULL THEN greatest(rent_buddy_bookings.duration_h, 24) ELSE rent_buddy_bookings.duration_h END) * interval ''1 hour'' AND rent_buddy_bookings.booking_date + coalesce(rent_buddy_bookings.start_time, time ''00:00'') < o.booking_date + coalesce(o.start_time, time ''00:00'') + (CASE WHEN o.start_time IS NULL THEN greatest(o.duration_h, 24) ELSE o.duration_h END) * interval ''1 hour''))','4200_rab_booking_terms_and_occupancy.sql','REVIEW'),
  ('repeated reviewer credits; 4380 refuses to apply while there are any','public.trust_events','event_type source_type source_id user_id','event_type = ''rent_buddy_positive_review'' AND source_type = ''review'' AND source_id IS NOT NULL AND EXISTS (SELECT FROM public.trust_events o WHERE o.id <> trust_events.id AND (o.user_id, o.event_type, o.source_type, o.source_id) = (trust_events.user_id, trust_events.event_type, trust_events.source_type, trust_events.source_id))','4380_rab_review_release_effects.sql','REVIEW'),
  ('copies of a stamp that a person may hold only once; 4381 refuses to apply while there are any','public.user_stamps','user_id stamp_definition_id is_revoked','NOT is_revoked AND EXISTS (SELECT FROM public.stamp_definitions d WHERE d.id = user_stamps.stamp_definition_id AND NOT coalesce(d.is_repeatable, false)) AND EXISTS (SELECT FROM public.user_stamps o WHERE o.id <> user_stamps.id AND NOT o.is_revoked AND (o.user_id, o.stamp_definition_id) = (user_stamps.user_id, user_stamps.stamp_definition_id))','4381_stamp_non_repeatable_once.sql','REVIEW'),
  ('refused Roam requests that also have an admission; 4384 refuses to apply while there are any','public.roam_trip_links','id outing_id booker receipt','receipt->>''outcome'' IN (''joining_closed'',''party_unavailable'',''full'',''waitlist'') AND EXISTS (SELECT FROM public.roam_parties p WHERE (p.outing_id, p.booker_id, p.request_id) = (roam_trip_links.outing_id, roam_trip_links.booker, roam_trip_links.id))','4384_roam_refused_review_retry.sql','REVIEW'),
  ('open Roam requests; 4330, 4343 and 4363 may withdraw their consent or delegation','public.roam_trip_links','receipt','receipt IS NULL','4363_roam_dispatch_withdrawal.sql','REVIEW'),
  ('Trail payments claimed for capture with no outcome on record; 4385 refuses to apply while there are any','public.trail_fare_instructions','id claimed_at','claimed_at IS NOT NULL AND EXISTS (SELECT FROM public.trail_fare_intent_links l WHERE l.instruction = trail_fare_instructions.id) AND NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = trail_fare_instructions.id AND (o.captured > 0 OR o.state = ''canceled''))','4385_trail_capture_withdrawal_fence.sql','REVIEW'),
  ('booked chargebacks; 4344 compares each with its payment and may change that payment''s state','public.payment_transactions','scope kind','scope = ''rab_payments'' AND kind = ''chargeback''','4344_rab_payment_dispute_evidence.sql','REVIEW'),
  ('refunds marked requested with no provider reference; check each with the provider before a server starts','public.rent_buddy_payment_refunds','state refund_ref','state = ''requested'' AND refund_ref IS NULL','','REVIEW'),
  ('disputed payments without evidence','public.rent_buddy_booking_payments','state disputes','state IN (''disputed'',''reversed'') AND disputes::text IN (''{}'',''[]'')','','STOP'),
  ('bookings carrying PR 827 rate, allocation or held-commission terms; a release-only server cannot charge or settle them','public.rent_buddy_bookings','ledger_allocation_version booking_rate_terms hold_booking_commission','ledger_allocation_version = 2 OR booking_rate_terms IS NOT NULL OR hold_booking_commission','','STOP'),
  ('pending host-trip requests; a release-only server approves them without the share checks','public.trip_join_requests','rent_buddy_host_id status','rent_buddy_host_id IS NOT NULL AND status = ''pending''','','STOP'),
  ('tour routes in PR 827''s store','public.rent_buddy_package_itineraries','package_id','true','','REVIEW'),
  ('tour photos that only PR 827''s server removes','public.rent_buddy_landmark_photos','id','true','','REVIEW'),
  ('debug samples that still name a viewer','public.ranking_debug_samples','viewer_id','viewer_id IS NOT NULL','','REVIEW')
), feature(flag) AS (VALUES ('discovery_daily_trend_history_enabled'),('discovery_trail_record_retention_enabled'),('ranking_debug_incident_capture_enabled'),
  ('discovery_trail_open_privacy_approved'),('discovery_place_dwell_privacy_approved'),('discovery_booking_referral_pilot'),('rab_cumulative_booking_allocation'),
  ('discovery_shadow_retention_enabled'),('creator_booking_rate_publication'),('rab_verified_booking_commission'),('discovery_confirmed_tour_use')
), service AS (SELECT oid FROM pg_roles WHERE rolname = 'service_role'),
ledger AS (SELECT filename, checksum, applied_by, applied_at FROM public.schema_migration_ledger),
receipt AS (
  SELECT e.part, e.filename, l.applied_by, l.applied_at,
    CASE WHEN l.filename IS NULL THEN 'pending' WHEN l.checksum = e.sha256 THEN 'proven'
      WHEN l.checksum = 'backfill' AND l.applied_by = 'backfill' AND EXISTS (SELECT FROM may_leave_out m WHERE m.filename = e.filename) THEN 'left out' WHEN l.checksum = 'backfill' THEN 'unproven' ELSE 'drifted' END AS state
  FROM expected e LEFT JOIN ledger l USING (filename)
), part AS (
  SELECT part, count(*) FILTER (WHERE state <> 'left out') AS files, count(*) FILTER (WHERE state = 'left out') AS left_out, count(*) FILTER (WHERE state = 'proven') AS proven, count(*) FILTER (WHERE state = 'pending') AS pending,
    min(applied_at) FILTER (WHERE state = 'proven') AS first_at, max(applied_at) FILTER (WHERE state = 'proven') AS last_at
  FROM receipt GROUP BY part
), function_state AS (
  SELECT f.fn, bool_or(p.pending <> p.files AND p.proven <> p.files) AS unclear,
    (array_agg(f.body_md5 ORDER BY f.seq DESC) FILTER (WHERE f.part = '' OR p.proven = p.files))[1] AS body_md5,
    (array_agg(CASE f.part WHEN '' THEN 'the shared history' ELSE f.part END ORDER BY f.seq DESC) FILTER (WHERE f.part = '' OR p.proven = p.files))[1] AS set_by
  FROM expected_function f LEFT JOIN part p USING (part) GROUP BY f.fn
), trigger_state AS (
  SELECT x.tbl, x.trg, coalesce((array_agg(x.state ORDER BY x.filename COLLATE "C" DESC) FILTER (WHERE x.filename = '' OR r.state = 'proven'))[1], 'absent') AS state,
    coalesce((array_agg(x.filename ORDER BY x.filename COLLATE "C" DESC) FILTER (WHERE r.state = 'proven'))[1], 'no recorded file') AS set_by
  FROM expected_trigger x LEFT JOIN receipt r USING (filename) GROUP BY x.tbl, x.trg
), shape AS (SELECT string_agg(CASE WHEN proven = files THEN 'all' WHEN pending = files THEN 'none' ELSE 'part' END, ',' ORDER BY part) AS s FROM part),
granted AS (
  SELECT b.*, has_table_privilege((SELECT oid FROM service), to_regclass(b.tbl)::oid, b.priv) AS has, r.state AS revoke_state, g.state AS grant_state
  FROM boundary b JOIN receipt r USING (filename) CROSS JOIN (SELECT state FROM receipt WHERE filename = '4383_restore_service_grants.sql') g
), counted AS (
  SELECT r.*, coalesce(b.state, '') AS before_state,
    CASE WHEN to_regclass(r.tbl) IS NULL OR EXISTS (SELECT FROM unnest(string_to_array(r.cols, ' ')) c WHERE NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = to_regclass(r.tbl) AND a.attname = c AND NOT a.attisdropped)) THEN 'absent'
      WHEN NOT has_table_privilege(to_regclass(r.tbl)::oid, 'SELECT') OR row_security_active(to_regclass(r.tbl)::oid) THEN 'hidden'
      ELSE (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %s WHERE %s', r.tbl, r.cond), false, true, '')))[1]::text END AS n
  FROM risk r LEFT JOIN receipt b ON b.filename = r.before_file
), probe AS (
  SELECT p.oid::regprocedure::text AS fn, CASE WHEN has_function_privilege(p.oid, 'EXECUTE') THEN (xpath('/row/c/text()', query_to_xml(format('SELECT %s() AS c', p.oid::regproc), false, true, '')))[1]::text ELSE 'hidden' END AS answer
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.oid IN (to_regprocedure('public.memory_item_source_ready()'), to_regprocedure('public.postcard_canonical_lifecycle_ready()'))
), report(seq, status, item, detail) AS (
  SELECT 1, 'INFO', 'target', format('%s, PostgreSQL %s, as %s', current_database(), current_setting('server_version'), current_user)
  UNION ALL SELECT 2, CASE WHEN current_setting('transaction_read_only') = 'on' THEN 'OK' ELSE 'STOP' END, 'transaction is read only', current_setting('transaction_read_only')
  UNION ALL SELECT 3, CASE WHEN row_security_active('public.schema_migration_ledger'::regclass) THEN 'STOP' ELSE 'OK' END, 'ledger is fully visible to this role', (SELECT count(*) FROM ledger)::text || ' receipts'
  UNION ALL SELECT 3, CASE WHEN row_security_active('public.feature_flags'::regclass) THEN 'STOP' ELSE 'OK' END, 'feature flags are fully visible to this role', (SELECT count(*) FROM public.feature_flags)::text || ' flags'
  UNION ALL SELECT 4, CASE WHEN proven + pending < files THEN 'STOP' WHEN proven > 0 AND pending > 0 THEN 'STOP' ELSE 'INFO' END, 'receipts: ' || part, format('%s of %s proven, %s pending%s%s', proven, files, pending, CASE WHEN left_out > 0 THEN format(', %s left out', left_out) ELSE '' END, CASE WHEN proven > 0 THEN format(', applied %s to %s', first_at, last_at) ELSE '' END) FROM part
  UNION ALL SELECT 5, CASE WHEN s LIKE '%part%' OR s NOT IN ('all,none,none,none','all,none,all,none','all,all,all,none','all,all,all,all','none,none,none,none','none,none,all,none','none,all,all,none') THEN 'STOP' ELSE 'INFO' END, 'history',
    CASE s WHEN 'none,none,none,none' THEN 'neither history applied' WHEN 'none,all,all,none' THEN 'release only, through ${lastAlone}' WHEN 'all,none,none,none' THEN 'PR 827 only'
      WHEN 'all,none,all,none' THEN 'release 4200-4317 and PR 827 applied, the rest pending (shared CI on 2026-12-18)' WHEN 'none,none,all,none' THEN 'release 4200-4317 only' WHEN 'all,all,all,none' THEN 'both applied through ${lastAlone}, the rest pending' WHEN 'all,all,all,all' THEN 'both complete' ELSE 'not a recognised state: ' || s END FROM shape
  UNION ALL SELECT 6, 'STOP', 'receipt ' || state, filename FROM receipt WHERE state IN ('drifted','unproven')
  UNION ALL SELECT 7, 'STOP', 'receipt for a file in neither tree', filename FROM ledger l WHERE filename COLLATE "C" >= '4044' AND NOT EXISTS (SELECT FROM expected e WHERE e.filename = l.filename)
  UNION ALL SELECT 8, CASE WHEN has IS NULL THEN 'STOP'
      WHEN tbl = 'public.ranking_debug_samples' THEN CASE WHEN has = (revoke_state = 'pending') THEN CASE WHEN has THEN 'OK' ELSE 'REVIEW' END ELSE 'STOP' END
      WHEN has IS DISTINCT FROM (revoke_state = 'pending') THEN 'STOP' ELSE 'OK' END,
    format('service_role %s on %s', priv, tbl),
    format('%s; %s is %s, 4383 is %s%s', CASE WHEN has IS NULL THEN 'unknown' WHEN has THEN 'granted' ELSE 'not granted' END, split_part(filename, '_', 1), revoke_state, grant_state,
      CASE WHEN has AND revoke_state = 'proven' AND tbl <> 'public.ranking_debug_samples' THEN '. Decision D1 keeps this limit: see proposal A' ELSE '' END) FROM granted
  UNION ALL SELECT 8, 'STOP', '4399 media access', 'post_media requires service updates and no direct client access'
    FROM receipt WHERE filename = '4399_client_database_access.sql' AND state = 'proven'
      AND (has_table_privilege(to_regrole('service_role')::oid, to_regclass('public.post_media')::oid, 'UPDATE') IS NOT TRUE
        OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated']) client_role
          WHERE has_any_column_privilege(to_regrole(client_role)::oid, to_regclass('public.post_media')::oid, 'SELECT,INSERT,UPDATE,REFERENCES') IS NOT FALSE
             OR has_table_privilege(to_regrole(client_role)::oid, to_regclass('public.post_media')::oid, 'DELETE,TRUNCATE,TRIGGER') IS NOT FALSE))
  UNION ALL SELECT 9, 'STOP', CASE WHEN x.state = 'absent' THEN 'trigger present, but the receipts say it should not be' WHEN t.oid IS NULL THEN 'trigger missing' ELSE 'trigger not enabled' END, format('%s on %s (%s)', x.trg, x.tbl, x.set_by)
    FROM trigger_state x LEFT JOIN pg_trigger t ON t.tgrelid = to_regclass(x.tbl) AND t.tgname = x.trg AND NOT t.tgisinternal
    WHERE CASE x.state WHEN 'present' THEN t.tgenabled IS DISTINCT FROM 'O' ELSE t.oid IS NOT NULL END
  UNION ALL SELECT 10, CASE WHEN f.unclear THEN 'REVIEW' ELSE 'STOP' END, CASE WHEN f.unclear THEN 'function body not checked: its history is only partly recorded' WHEN f.body_md5 = '' THEN 'function present, but the receipts say it should not be' WHEN p.oid IS NULL THEN 'function missing' ELSE 'function body is not the expected one' END, format('%s (expected from %s)', f.fn, f.set_by)
    FROM function_state f LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.fn)
    WHERE f.unclear OR CASE f.body_md5 WHEN '' THEN p.oid IS NOT NULL ELSE md5(p.prosrc) IS DISTINCT FROM f.body_md5 END
  UNION ALL SELECT 10, 'STOP', CASE WHEN o.md5 = '' THEN 'object present, but the receipts say it should not be' WHEN f.key IS NULL THEN 'object missing' ELSE 'object is not the expected one' END, format('%s %s (%s)', o.kind, o.key, o.filename)
    FROM expected_object o JOIN receipt r ON r.filename = o.filename AND r.state = 'proven' LEFT JOIN facts f ON f.kind = o.kind AND f.key = o.key
    WHERE CASE o.md5 WHEN '' THEN f.key IS NOT NULL ELSE md5(CASE WHEN o.kind LIKE 'grant-%' THEN regexp_replace(f.def, ',?MAINTAIN\\*?', '') ELSE f.def END) IS DISTINCT FROM o.md5 END
  -- Cross-version grant fingerprints omit MAINTAIN. Check effective service
  -- privileges separately, including grants inherited through another role.
  UNION ALL SELECT 10, 'STOP', 'stamp service permissions differ', 'public.passport_stamp_styles (4465)'
    FROM receipt r
    CROSS JOIN (SELECT to_regrole('service_role')::oid AS svc, to_regclass('public.passport_stamp_styles')::oid AS styles) p
    WHERE r.filename = '4465_passport_stamp_styles_service_permissions.sql' AND r.state = 'proven'
      AND (has_table_privilege(p.svc, p.styles, 'DELETE,TRUNCATE,TRIGGER,REFERENCES') IS NOT FALSE
        OR has_any_column_privilege(p.svc, p.styles, 'REFERENCES') IS NOT FALSE
        OR EXISTS (SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) privilege
                    WHERE has_table_privilege(p.svc, p.styles, privilege) IS NOT TRUE)
        OR CASE WHEN current_setting('server_version_num')::int >= 170000
                THEN has_table_privilege(p.svc, p.styles, 'MAINTAIN') IS NOT FALSE ELSE false END)
  UNION ALL SELECT 11, CASE WHEN n = 'absent' OR n = '0' THEN 'OK' WHEN n = 'hidden' THEN 'STOP' WHEN before_file <> '' AND before_state = 'proven' THEN 'INFO' ELSE verdict END, 'rows: ' || label, CASE n WHEN 'absent' THEN 'the table or column does not exist here' WHEN 'hidden' THEN 'this role cannot count them' ELSE n END FROM counted
  UNION ALL SELECT 12, CASE WHEN f.enabled THEN 'STOP' ELSE 'OK' END, 'PR 827 feature flag ' || feature.flag, CASE WHEN f.flag IS NULL THEN 'absent' WHEN f.enabled THEN 'ON; release-only servers do not support it' ELSE 'off' END FROM feature LEFT JOIN public.feature_flags f ON f.flag = feature.flag
  UNION ALL SELECT 13, CASE answer WHEN 'true' THEN 'OK' ELSE 'STOP' END, 'readiness ' || fn, CASE answer WHEN 'hidden' THEN 'this role cannot ask' ELSE coalesce(answer, 'no answer') END FROM probe
)
SELECT status, item, detail FROM report
UNION ALL SELECT 'RESULT', set_config('crosswalk.result', CASE WHEN bool_or(status = 'STOP') THEN 'STOP' WHEN bool_or(status = 'REVIEW') THEN 'REVIEW' ELSE 'OK' END, true), format('%s stop, %s review', count(*) FILTER (WHERE status = 'STOP'), count(*) FILTER (WHERE status = 'REVIEW')) FROM report;
SELECT current_setting('crosswalk.result') = 'STOP' AS stop \\gset
ROLLBACK;
\\if :stop
DO $stop$ BEGIN RAISE EXCEPTION 'verify-target: the result is STOP. Apply nothing until every STOP line above is explained.'; END $stop$;
\\endif
`);
