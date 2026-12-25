/**
 * liveShareRecipient.test.ts — how the trusted contact's live-share screen
 * reads GET /api/safe-return/live-share/:shareId (TRUST-F10), and what the
 * sharer is told when the contact could not be notified.
 *
 * The server keeps three answers apart (routes/safeReturn.ts): 404 = the share
 * is over (expired / stopped / not found), 403 = not shared with you, 503 =
 * could not be read, try again. A worried contact must never be told a share
 * "has ended" because a read failed.
 *
 * Run: node --import tsx/esm --test src/lib/__tests__/liveShareRecipient.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { areaAgeCopy, classifyRecipientResponse, liveShareNoticeCopy } from '../liveShareRecipient.ts'; import { speaking } from '../../i18n/testing/speaking.ts';

const share = {
  shareId: 's1', status: 'active', sharingUserName: 'Ana', approximateArea: 'Lisbon, Portugal',
  expiresAt: '2026-10-01T19:00:00Z', secondsRemaining: 1800,
};

describe('classifyRecipientResponse', () => {
  it('200 with a share is the share', () => {
    const r = classifyRecipientResponse(200, { ok: true, share });
    assert.equal(r.kind, 'ok');
    assert.equal(r.kind === 'ok' && r.share.approximateArea, 'Lisbon, Portugal');
  });
  it('404 is ended, and carries the server reason', () => {
    const r = classifyRecipientResponse(404, { error: 'not_found', message: 'Live share has expired' });
    assert.equal(r.kind, 'ended');
    assert.match(r.kind === 'ended' ? r.message : '', /expired/);
  });
  it('404 with newerShareUnknown is retryable, not ended; a named newer share wins', () => {
    const body = { error: 'not_found', message: 'We could not check whether a newer one is open. Please open the link again', newerShareUnknown: true };
    const r = classifyRecipientResponse(404, body);
    assert.equal(r.kind, 'error');
    assert.match(r.kind === 'error' ? r.message : '', /Try again\.$/);
    assert.equal(classifyRecipientResponse(404, { ...body, newerShareUnknown: 'yes' }).kind, 'ended');
    assert.equal(classifyRecipientResponse(404, { ...body, newerShareId: '99999999-0000-4000-8000-000000000001' }).kind, 'ended');
  });
  it('403 is forbidden, not ended', () => {
    assert.equal(classifyRecipientResponse(403, { error: 'forbidden', message: 'x' }).kind, 'forbidden');
  });
  it('feature_disabled (sent as a 404) is disabled, not ended', () => {
    assert.equal(classifyRecipientResponse(404, { error: 'feature_disabled', message: 'x' }).kind, 'disabled');
  });
  it('503, 500, a network failure and a 200 without a share are all retryable errors — never ended', () => {
    for (const [status, body] of [
      [503, { error: 'degraded_unavailable', message: 'This live share could not be loaded. Please try again.', retryable: true }],
      [500, {}],
      [null, null],
      [200, { ok: true }],
      [200, null],
    ] as const) {
      const r = classifyRecipientResponse(status, body);
      assert.equal(r.kind, 'error', `${status}`);
    }
  });
});

describe('liveShareNoticeCopy — what the sharer is told', () => {
  it('nothing when the contact was notified, or when an older server did not say', () => {
    assert.equal(liveShareNoticeCopy({ recipientNotified: true }, 'Ana'), null);
    assert.equal(liveShareNoticeCopy({}, 'Ana'), null);
  });
  it('a replay does not claim delivery or a new hour of sharing', () => {
    const copy = liveShareNoticeCopy({ recipientNotified: null }, 'Ana') ?? '';
    assert.match(copy, /existing share is active/);
    assert.match(copy, /couldn't confirm whether Ana was notified/);
    assert.doesNotMatch(copy, /hour/);
  });
  it('a replay whose notice is stored says so, and still does not claim a new hour', () => {
    const copy = liveShareNoticeCopy({ recipientNotified: true, replayed: true }, 'Ana') ?? '';
    assert.match(copy, /existing share is active and Ana was notified/);
    assert.doesNotMatch(copy, /hour|started/i);
    assert.equal(liveShareNoticeCopy({ recipientNotified: true, replayed: false }, 'Ana'), null);
  });
  it('a contact not on Portava is named as such', () => {
    assert.match(liveShareNoticeCopy({ recipientNotified: false, recipientNoticeReason: 'recipient_not_on_portava' }, 'Ana') ?? '', /Ana isn't on Portava/);
  });
  it('every other reason says only that they were not notified — never why (a block is not disclosed)', () => {
    for (const reason of ['blocked', 'suppressed', 'notice_failed', undefined]) {
      const copy = liveShareNoticeCopy({ recipientNotified: false, recipientNoticeReason: reason }, 'Ana') ?? '';
      assert.match(copy, /Ana wasn't notified/);
      assert.doesNotMatch(copy, /block/i);
    }
  });
  it('a contact without a name is told of in sentences of their own: Korean puts 님 behind a name', async () => {
    const answers = [{ recipientNotified: null }, { recipientNotified: true, replayed: true }, { recipientNotified: false, recipientNoticeReason: 'recipient_not_on_portava' }, { recipientNotified: false }];
    const said = (name: string | null) => answers.map((answer) => liveShareNoticeCopy(answer, name) ?? '');
    assert.deepEqual(said(null), said('Ana').map((copy) => copy.replace(/^Ana/, 'Your contact').replace(/Ana/, 'your contact')));
    await speaking('ko', () => {
      assert.ok(said('Ana').every((copy) => copy.includes('Ana님')));
      assert.ok(said(null).every((copy) => copy !== '' && !copy.includes('님')), said(null).join('\n'));
    });
  });
});

describe('areaAgeCopy', () => {
  const now = Date.parse('2026-10-01T18:00:00Z');
  const aged = (minutes: number | null, areaFreshness?: 'LIVE' | 'RECENT' | 'LAST_KNOWN' | 'OFFLINE') => areaAgeCopy({
    ...share, status: 'active', areaStatus: 'known', areaFreshness,
    areaObservedAt: minutes === null ? null : new Date(now - minutes * 60_000).toISOString(),
  }, now);
  it('a current area carries no label; an older one says how old, and when it is no longer live', () => {
    assert.equal(aged(5, 'LIVE'), null);
    assert.equal(aged(30, 'RECENT'), 'Seen here 30 min ago');
    assert.equal(aged(180, 'LAST_KNOWN'), 'Last seen here 3 hr ago · not a live location');
    assert.equal(aged(3 * 1440, 'LAST_KNOWN'), 'Last seen here 3 days ago · not a live location');
  });
  it('a local clock behind the observation cannot erase a stale classification', () => {
    assert.equal(aged(-120, 'LAST_KNOWN'), 'Last known area · not a live location');
    assert.equal(aged(30, 'OFFLINE'), 'Last known area · not a live location');
  });
  it('a card left open ages: the label follows the clock, not the class the server answered with', () => {
    assert.equal(aged(61, 'LIVE'), 'Last seen here 1 hr ago · not a live location');
  });
  it('a city the phone never confirmed is not a live location; an older server makes no claim', () => {
    assert.match(aged(null, 'OFFLINE') ?? '', /Not a live location/);
    assert.equal(aged(null), null);
  });
});
