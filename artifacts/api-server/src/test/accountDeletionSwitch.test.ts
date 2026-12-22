/** Permanent account deletion is off unless ACCOUNT_PERMANENT_DELETION_ENABLED is exactly `true`.
 * What happens to a real request is in db/accountDeletionInterruption.db.test.ts. */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeAccountDeletion } from '../services/accountDeletion/AccountDeletionService.js';
import { ACCOUNT_DELETION_SETTING, accountDeletionEnabled, DELETION_SWITCHED_OFF } from '../services/accountDeletion/deletionSwitch.js';
import { erasureHoldRefusal } from '../services/accountDeletion/erasureHolds.js';

const USER = 'dddddddd-0000-4000-8000-000000000001';
const REVIEWED = { actorId: 'aaaaaaaa-0000-4000-8000-000000000001', generation: 'bbbbbbbb-0000-4000-8000-000000000001', reason: 'Synthetic' };
/** Anything that is not exactly `true`. Undefined: not set. */
const OFF = [undefined, '', ' ', 'false', '0', '1', 'TRUE', 'True', 'yes', 'on', 'enabled', ' true', 'true ', 'true\n', '"true"', 'true # on', 'null', 'undefined'];

/** A database in which every question of the worker is answered yes. It notes every call. */
function willing() {
  const calls: string[] = [];
  const sc = new Proxy({}, { get(_, name) {
    if (name === 'then') return undefined;
    return (what: unknown) => { calls.push(`${String(name)} ${String(what)}`); return name === 'rpc' ? Promise.resolve({ data: true, error: null }) : assert.fail('nothing here is read'); };
  } });
  return { sc, calls };
}
const set = (value: string | undefined) => { if (value === undefined) delete process.env[ACCOUNT_DELETION_SETTING]; else process.env[ACCOUNT_DELETION_SETTING] = value; };

describe('the off switch of permanent account deletion', () => {
  afterEach(() => set(undefined));

  it('is off for everything but the one exact value', () => {
    for (const value of OFF) assert.equal(accountDeletionEnabled({ [ACCOUNT_DELETION_SETTING]: value }), false, JSON.stringify(value));
    assert.equal(accountDeletionEnabled({ [ACCOUNT_DELETION_SETTING]: 'true' }), true);
    for (const name of ['ACCOUNT_DELETION_ENABLED', 'ACCOUNT_PERMANENT_DELETION_ENABLE', 'account_deletion_enabled', 'ACCOUNT_DELETION_WORKER_ENABLED', 'account_deletion_worker_enabled']) assert.equal(accountDeletionEnabled({ [name]: 'true' }), false, name);
  });

  it('is off where the setting cannot be read', () => {
    assert.equal(accountDeletionEnabled(new Proxy({}, { get() { throw new Error('unreadable'); } })), false);
  });

  it('refuses before the first call to the database, whatever is asked for and whatever the database would answer', async () => {
    for (const value of OFF) for (const opts of [REVIEWED, { ...REVIEWED, contentOnly: true }, { contentOnly: true }, { ...REVIEWED, actorId: null }]) {
      set(value); const { sc, calls } = willing(), outcome = await executeAccountDeletion(sc, USER, opts as never), told = `${JSON.stringify(value)} ${JSON.stringify(opts)}`;
      assert.deepEqual([outcome.ok, outcome.steps, outcome.deletedCounts, outcome.tombstonedCounts, outcome.deletionRequestId], [false, [{ step: 'authorize_permanent_deletion', ok: false, error: DELETION_SWITCHED_OFF }], {}, {}, undefined], told);
      assert.deepEqual(calls, [], told);
    }
  });

  it('is asked again on every attempt', async () => {
    const attempt = async () => { const { sc, calls } = willing(); return [(await executeAccountDeletion(sc, USER, REVIEWED)).steps[0]!.error === DELETION_SWITCHED_OFF, calls[0]]; };
    set('true'); assert.deepEqual(await attempt(), [false, 'rpc account_deletion_terminal_ready'], 'on: the attempt goes to the database');
    set('false'); assert.deepEqual(await attempt(), [true, undefined]);
    set('true'); assert.deepEqual(await attempt(), [false, 'rpc account_deletion_terminal_ready']);
  });

  it('tells the administrator what it is, that nothing was erased, and who can change it', () => {
    const told = erasureHoldRefusal({ ok: false, steps: [{ step: 'authorize_permanent_deletion', error: DELETION_SWITCHED_OFF }] })!;
    for (const part of [/switched off on this server/, /cannot be turned on in the app/, new RegExp(ACCOUNT_DELETION_SETTING), /This attempt erased nothing/, /already started stays as it is/]) assert.match(told, part);
    assert.doesNotMatch(told, /can no longer be recovered/, 'it claimed nothing');
  });
});
