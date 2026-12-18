/** The read-only target check names every leftover that makes a database unsafe
 * for the current deletion worker. Each world is built inside one transaction
 * and rolled back, so nothing here survives. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HAVE_DB, exec, psql } from './localDb.js';

const script = readFileSync(new URL('../../../../../docs/qualification/claude-erasure-reconciliation/target-check.sql', import.meta.url), 'utf8');
const query = script.slice(script.indexOf('WITH retired AS'), script.indexOf('ROLLBACK;'));

describe('account deletion target check', { skip: !HAVE_DB }, () => {
  const check = (world: string) => JSON.parse(exec(`BEGIN;\n${world}\n${query}\nROLLBACK;`).at(-1)!);
  /** One receipt as each past writer left it. */
  const row = (status: string, columns: Record<string, string> = {}) => {
    const id = randomUUID(), all: Record<string, string> = { user_id: `'${id}'`, status: `'${status}'`, recovery_verified: 'true', ...columns };
    return `INSERT INTO auth.users(id,email) VALUES('${id}','${id}@synthetic.invalid');
      INSERT INTO profiles(id,handle,name) VALUES('${id}','synth_${id.slice(0, 8)}','SYNTHETIC') ON CONFLICT (id) DO NOTHING;
      INSERT INTO user_deletion_requests(${Object.keys(all)}) VALUES(${Object.values(all).map(value => value.replaceAll('$id', id))});`;
  };
  const claimed = (lease: string) => ({ execution_token: `'${randomUUID()}'`, execution_started_at: 'now()', execution_lease_expires_at: lease });

  it('runs as shipped, read-only, and finds a current schema clear', () => {
    const found = JSON.parse(exec(script).at(-1)!);
    assert.deepEqual([found.verdict, found.retired_objects, found.terminal_protocol_ready], ['clear', [], true]);
    assert.match(script, /^BEGIN TRANSACTION READ ONLY;$/m);
    assert.notEqual(psql(`BEGIN TRANSACTION READ ONLY; ${row('pending')} ROLLBACK;`).status, 0, 'a write inside it is refused');
  });
  it('blocks on any object of the retired scheduler proposals', () => {
    for (const [world, object] of [
      ['CREATE FUNCTION public.account_deletion_transition(text) RETURNS int LANGUAGE sql AS $$SELECT 1$$;', 'function account_deletion_transition'],
      ['CREATE FUNCTION public.account_deletion_auth_due(text,text) RETURNS int LANGUAGE sql AS $$SELECT 1$$;', 'function account_deletion_auth_due'],
      ['ALTER TABLE public.user_deletion_requests ADD COLUMN auth_check_after timestamptz;', 'column user_deletion_requests.auth_check_after'],
      ["CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text,name text); INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('4366','4366_account_deletion_synthetic');", 'ledger supabase_migrations.schema_migrations'],
    ] as const) {
      const found = check(world);
      assert.deepEqual([found.verdict, found.retired_objects], ['blocked', [object]]);
    }
  });
  it('counts the receipts each past writer left for a person', () => {
    const dispatched = { ...claimed("'infinity'"), execution_subject_id: "'$id'", failure_code: "'auth_delete_dispatched'" };
    const found = check([
      row('pending'), row('failed', { retry_count: '1', worker_version: "'2026-12-18.3'" }),
      row('completed', { user_id: 'NULL', failure_code: "'auth_delete_confirmed'", worker_version: "'2026-12-18.3+storage-unconfirmed'" }),
      row('executed'), row('failed', { retry_count: '1' }), row('failed', { recovery_verified: 'false' }),
      row('executing', claimed("'infinity'")), row('executing', claimed("now()+interval '1 hour'")), row('executing', dispatched),
    ].join('\n'));
    assert.equal(found.verdict, 'review_receipts');
    assert.deepEqual(found.receipts_needing_review, { completed_without_confirmed_identity_removal: 1, earlier_removals_unknown: 1, from_before_recovery: 1,
      claimed_and_never_reported_back: 1, claimed_under_a_retired_lease: 1, identity_deletion_dispatched: 1 });
    assert.deepEqual(found.worker_versions, { none: 7, '2026-12-18.3': 2 });
    assert.equal(found.dispatched_and_held_by_a_saved_collection, 0);
  });
  it('finds a dispatched deletion that a Saved collection refuses', () => {
    const found = check(`${row('executing', { ...claimed("'infinity'"), execution_subject_id: "'$id'", failure_code: "'auth_delete_dispatched'" })}
      INSERT INTO collections(owner_id,name,is_default) SELECT user_id,'Saved',true FROM user_deletion_requests WHERE status='executing';`);
    assert.equal(found.dispatched_and_held_by_a_saved_collection, 1);
  });
});
