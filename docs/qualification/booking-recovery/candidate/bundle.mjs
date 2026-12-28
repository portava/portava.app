// Assemble the existing proposals for isolated qualification. No DB connection,
// no writes to src/migrations and no exception to the shared release hold.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const load = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const fixture = name => load('../../../../artifacts/api-server/src/test/db/fixtures/' + name + '.sql');
const notices = name => load('../../rc-notification-cutover/roam-notices-' + name + '.sql');
const hash = body => createHash('sha256').update(body).digest('hex');
function inner(sql) {
  const body = sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  assert.doesNotMatch(body, /^(?:BEGIN|COMMIT|ROLLBACK);$/im);
  return body;
}
const pair = fixture('bookingPairedExpiryRehearsal');
const claim = pair.split('$claim$')[1];
// The installed function body ended with a single space before its closing delimiter.
const padded = claim.trimEnd() + ' ';
const old = padded.replace(/^ IF public\.trail_stop_pair\(x\.id\).*?\n/m, '');
assert.equal(createHash('md5').update(old).digest('hex'), '7da97d6ca787242a2b191eb82a2cb25c');
const install = pair.match(/DO \$install\$[\s\S]*?END \$install\$;/)[0];
const start = (expected) => [
  'BEGIN;', "SET LOCAL lock_timeout='3s';",
  'LOCK TABLE public.trail_mixed_recoveries, public.roam_core_jobs, public.rab_owner_operations IN ACCESS EXCLUSIVE MODE;',
  'DO $guard$ BEGIN',
  " IF current_database() !~ '^booking_owner_roam_notices_[0-9]+_[a-f0-9]{8}$' THEN RAISE EXCEPTION 'isolated clone required'; END IF;",
  " IF (SELECT enabled FROM public.feature_flags WHERE flag='shared_moments_enabled') IS DISTINCT FROM false THEN RAISE EXCEPTION 'pause Roam'; END IF;",
  " IF EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE lease IS NOT NULL AND due>clock_timestamp() AND status<>'completed') THEN RAISE EXCEPTION 'drain workers'; END IF;",
  " IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trail_mixed_register(uuid,uuid,uuid,jsonb)'::regprocedure) IS DISTINCT FROM 'e77fe54b599b5d71e1fd0915f5ecba1e'",
  " OR (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid='public.trail_mixed_claim(uuid,uuid)'::regprocedure) IS DISTINCT FROM '" + hash(expected) + "'",
  " THEN RAISE EXCEPTION 'unexpected paired owner'; END IF;",
  'END $guard$;'
].join('\n');

export const recovery = {
  // All notice triggers must exist before stopping a legacy pair at installation.
  forward: [start(old), pair.replace(install, ''), load('close-and-register.sql'),
    inner(fixture('bookingCoordinatorCycleProposal')), notices('draft'), install, 'COMMIT;'].join('\n'),
  reverse: [start(claim), load('drained.sql'), notices('rollback-fixture'),
    inner(fixture('bookingCoordinatorCycleRollbackProposal')),
    'CREATE OR REPLACE FUNCTION public.trail_mixed_claim(worker uuid,claim uuid) RETURNS jsonb',
    'LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $prior$' + old + '$prior$;',
    load('remove.sql'), 'COMMIT;'].join('\n')
};

// The two Finance layers implement the provider decision. Do not combine the
// obsolete one-payment-per-booking rehearsal with per-checkout accounting.
export const payments = ['bookingMaterialChange', 'bookingCaptureOutcome', 'rabDuplicateDecisions',
  'rabChangeFinance', 'bookingSupplementaryCapture', 'bookingMaterialChangeFinanceLink'].map(name => ({
    name, forward: fixture(name + 'Proposal'), reverse: fixture(name + 'RollbackProposal')
  }));

// Numbers reserved for booking work on the isolated candidate. Never write
// these over the frozen release or silently renumber an applied migration.
const paymentBatch = (layers) => [
  start(claim),
  ...layers.map(inner),
  'COMMIT;'
].join('\n');

export const candidate = [
  { name: '4435_trail_pair_recovery', ...recovery },
  { name: '4436_booking_checkout_recovery',
    forward: paymentBatch(payments.map(p => p.forward)),
    reverse: paymentBatch([...payments].reverse().map(p => p.reverse)) }
];
export const manifest = candidate.map(({ name, forward, reverse }) =>
  [name, hash(forward), hash(reverse)].join(',')).join('\n') + '\n';
