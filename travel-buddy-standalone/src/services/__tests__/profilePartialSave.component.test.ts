/**
 * Partial-save warning tests — main app
 *
 * PATCH /api/me/profile can return 200 with `unsavedFields` + `warning` when
 * database schema drift forces the server to drop some requested fields.
 * updateMyProfile must surface this as a `partial_save` failure (ok:false,
 * message from `warning`, unsavedFields populated) so every save screen shows
 * the "some fields couldn't be saved" message instead of plain success.
 *
 * Run:
 *   cd travel-buddy-standalone
 *   npx jest src/services/__tests__/profilePartialSave.component.test.ts
 */
import assert from 'node:assert/strict';
import { _setTestAuthToken, updateMyProfile, subscribeOwnProfileChanges } from '../profile.ts';

const FAKE_TOKEN = 'fake-test-token-partial-save';

function mockFetch(status: number, body: unknown): typeof fetch {
  return async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as unknown as Response;
}

let savedFetch: typeof fetch;

beforeEach(() => {
  savedFetch = globalThis.fetch;
  _setTestAuthToken(FAKE_TOKEN);
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  _setTestAuthToken(null);
});

describe('updateMyProfile — partial save (schema drift)', () => {
  it('refreshes subscribers after full or partial persistence, but not a rejected save', async () => {
    const changed = jest.fn();
    const unsubscribe = subscribeOwnProfileChanges(changed);
    try {
      globalThis.fetch = mockFetch(200, { id: 'u1', avatarUrl: null });
      await updateMyProfile({ avatarUrl: '' });
      expect(changed).toHaveBeenCalledTimes(1);
      globalThis.fetch = mockFetch(200, { id: 'u1', displayName: 'Ada', unsavedFields: ['bio'] });
      await updateMyProfile({ displayName: 'Ada', bio: 'Hello' });
      expect(changed).toHaveBeenCalledTimes(2);
      globalThis.fetch = mockFetch(403, { error: 'forbidden' });
      await updateMyProfile({ displayName: 'Ada' });
      expect(changed).toHaveBeenCalledTimes(2);
    } finally { unsubscribe(); }
    globalThis.fetch = mockFetch(200, { id: 'u1', displayName: 'Ada' });
    await updateMyProfile({ displayName: 'Ada' });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('returns ok:false with partial_save when unsavedFields is non-empty', async () => {
    globalThis.fetch = mockFetch(200, {
      id: 'u1',
      displayName: 'Ada',
      unsavedFields: ['travelPace', 'budgetStyle'],
      warning: "Some fields could not be saved because the database is missing their columns (schema drift): travelPace, budgetStyle.",
    });

    const res = await updateMyProfile({ displayName: 'Ada', travelPace: 'slow' });
    assert.equal(res.ok, false);
    assert.equal(res.errorKind, 'partial_save');
    assert.deepEqual(res.unsavedFields, ['travelPace', 'budgetStyle']);
    assert.equal(res.message, 'Some fields could not be saved: travel pace, budget style.');
    // Data must still be returned so screens can refresh what DID save.
    assert.ok(res.data);
  });

  it('falls back to a generated message when the server omits warning', async () => {
    globalThis.fetch = mockFetch(200, {
      id: 'u1',
      unsavedFields: ['bio'],
    });

    const res = await updateMyProfile({ bio: 'hello' });
    assert.equal(res.ok, false);
    assert.equal(res.errorKind, 'partial_save');
    assert.match(res.message ?? '', /bio/);
  });

  it('returns plain success when unsavedFields is empty or absent', async () => {
    globalThis.fetch = mockFetch(200, { id: 'u1', displayName: 'Ada', unsavedFields: [] });
    const emptyRes = await updateMyProfile({ displayName: 'Ada' });
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.errorKind, undefined);

    globalThis.fetch = mockFetch(200, { id: 'u1', displayName: 'Ada' });
    const absentRes = await updateMyProfile({ displayName: 'Ada' });
    assert.equal(absentRes.ok, true);
  });
});
