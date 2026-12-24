/**
 * WP-08 / TEL-F07 — when Edit and Edit history are OFFERED.
 *
 * Affordance, not authorization (the server re-checks every edit). The rule
 * that matters most is the E2EE one: the server refuses an edit on an
 * encrypted thread because it would put plaintext on the server, and the menu
 * must not offer what the server will refuse.
 */
import { canEditMessage, canViewEditHistory, editErrorCopy, leaveFailedCopy } from '../messageActions/messageActionRules.ts'; import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const base = { body: 'meet at 7', deleted: false, msgType: 'text', subtype: null } as const;

describe('canEditMessage', () => {
  it('offers Edit on your own delivered plain-text message', () => {
    expect(canEditMessage({ ...base }, true, false)).toBe(true);
  });
  it('never on an end-to-end encrypted thread', () => {
    expect(canEditMessage({ ...base }, true, true)).toBe(false);
  });
  it('never on someone else’s message', () => {
    expect(canEditMessage({ ...base }, false, false)).toBe(false);
  });
  it('not on deleted, media, ciphertext, structured or still-sending messages', () => {
    expect(canEditMessage({ ...base, deleted: true }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, mediaUrl: 'post-media/x.jpg' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, ciphertext: 'AAAA' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, msgType: 'system' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, subtype: 'meetup' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, body: '{"v":1,"kind":"PLACE_CARD"}' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, deliveryStatus: 'sending' }, true, false)).toBe(false);
    expect(canEditMessage({ ...base, body: '   ' }, true, false)).toBe(false);
  });
});

describe('canViewEditHistory', () => {
  it('only for a visible message the server marked edited', () => {
    expect(canViewEditHistory({ editedAt: '2026-09-29T10:00:00Z', deleted: false })).toBe(true);
    expect(canViewEditHistory({ editedAt: null, deleted: false })).toBe(false);
    expect(canViewEditHistory({ editedAt: '2026-09-29T10:00:00Z', deleted: true })).toBe(false);
  });
});

describe('editErrorCopy', () => {
  it('names the E2EE refusal, and never says a failed edit was saved', () => {
    expect(editErrorCopy('e2ee_thread', undefined)).toMatch(/end-to-end encrypted/);
    expect(editErrorCopy('degraded_unavailable', undefined)).toMatch(/unchanged/);
    expect(editErrorCopy('something_new', undefined)).toMatch(/not saved/);
    expect(editErrorCopy('sign_in_unchecked', 'other words')).toMatch(/could not check your sign-in.*not saved.*unchanged/);
    const left = editErrorCopy('sign_in_unchecked', undefined); // the edit had left the phone: it may be stored
    expect(left).toMatch(/could not confirm/); expect(left).not.toMatch(/not saved|unchanged/);
  });
});

describe('leaveFailedCopy', () => {
  const told = (left: Parameters<typeof leaveFailedCopy>[0]) => leaveFailedCopy(left, 'Could not leave', 'You are still in this conversation.');
  const UNSURE = ['Not confirmed', 'We could not confirm it. Check your conversations before you try again.'];
  it.each([
    ['its answer was lost', { errorKind: 'network_unreachable', unconfirmed: true }, UNSURE],
    ['its answer could not be read', { errorKind: 'db_error', unconfirmed: true, message: 'JSON Parse error: Unexpected token' }, UNSURE],
    ['the sign-in ended after it had gone out', { errorKind: 'sign_in_unchecked' }, UNSURE],
    ['the sign-in could not be checked, so nothing went out', { errorKind: 'sign_in_unchecked', message: 'Nothing was changed.' }, ['Could not leave', 'Nothing was changed.']],
    ['the server refused', { errorKind: 'forbidden', message: 'The host cannot leave.' }, ['Could not leave', 'The host cannot leave.']],
    ['the login has ended', { errorKind: 'unauthenticated' }, ['Could not leave', 'You are still in this conversation. Please try again.']],
  ] as const)('claims that the person is still in the conversation only when that is known: %s', (_why, left, expected) => {
    expect(told(left)).toEqual(expected);
  });
});

describe.each([
  ['en', 'You cannot block this person'], ['vi', 'Bạn không thể chặn người này'], ['ar', 'لا يمكنك حظر هذا الشخص'],
] as const)('blockFailedCopy in %s', (locale, refusal) => {
  const app = inLanguage(locale, () => ({
    ...(require('../messageActions/messageActionRules.ts') as typeof import('../messageActions/messageActionRules.ts')),
    ...(require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts')),
  }));
  it('says that nothing changed, except when nobody knows whether the block was made', () => {
    const { blockFailedCopy, tr } = app();
    const unchanged = tr('telegraph.nothingChangedTheyCanStillMessagePlease');
    const unsure = tr('ui.blockNotConfirmedCheckBlockedAccounts'); // what services/blocks.ts returns
    expect([undefined, 'db_error', refusal, unsure].map(blockFailedCopy)).toEqual([unchanged, unchanged, `${refusal}. ${unchanged}`, unsure]);
  });
});
