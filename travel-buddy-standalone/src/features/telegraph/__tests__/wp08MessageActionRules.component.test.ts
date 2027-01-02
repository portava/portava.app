/**
 * WP-08 / TEL-F07 — when Edit and Edit history are OFFERED.
 *
 * Affordance, not authorization (the server re-checks every edit). The rule
 * that matters most is the E2EE one: the server refuses an edit on an
 * encrypted thread because it would put plaintext on the server, and the menu
 * must not offer what the server will refuse.
 */
import { canEditMessage, canViewEditHistory, editErrorCopy, isOnItsWay, leaveFailedCopy, pictureWord, quotedPicture } from '../messageActions/messageActionRules.ts';
import type { Message } from '../../../services/messaging.ts';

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

describe('a picture or a video somebody sent has a menu too, so it can be reported', () => {
  it('is named where it has no words of its own', () => {
    expect(pictureWord({ msgType: 'media', mediaType: 'image', body: null })).toBe('Photo');
    expect(pictureWord({ msgType: 'media', mediaType: 'video', body: '' })).toBe('Video');
    expect(pictureWord({ msgType: 'media', mediaType: 'image', body: 'The lane at night' })).toBeNull();
    expect(pictureWord({ msgType: 'media', mediaType: 'image', body: null, deleted: true })).toBeNull();
    expect(pictureWord({ msgType: 'text', body: '' })).toBeNull();
  });

  it('and keeps that name in the quote of an answer to it, for which the server has no words to give', () => {
    const picture = { id: 'p1', msgType: 'media', mediaType: 'image', body: null } as Message;
    expect(quotedPicture({ replyToId: 'p1', replyToBody: '' }, [picture])).toBe('Photo');
    expect(quotedPicture({ replyToId: 'p1', replyToBody: null }, [picture])).toBe('Photo');
    expect(quotedPicture({ replyToId: 'p1', replyToBody: 'The lane at night' }, [picture])).toBeNull(); // its own words come first
    expect(quotedPicture({ replyToId: 'p1', replyToBody: null }, [{ ...picture, deleted: true }])).toBeNull(); // nothing is said of what was removed
    expect(quotedPicture({ replyToId: 'far', replyToBody: null }, [picture])).toBeNull(); // not read here: nothing is guessed
    expect(quotedPicture({ replyToId: null, replyToBody: null }, [picture])).toBeNull();
  });

  it('one of your own has it too, so that a wrong picture can be taken back, but not before the server has it', () => {
    expect(isOnItsWay({})).toBe(false);
    expect(isOnItsWay({ uploadState: null, deliveryStatus: 'sent' })).toBe(false);
    expect(isOnItsWay({ uploadState: 'uploading' })).toBe(true);
    expect(isOnItsWay({ uploadState: 'failed' })).toBe(true);
    expect(isOnItsWay({ deliveryStatus: 'sending' })).toBe(true);
    expect(isOnItsWay({ deliveryStatus: 'failed' })).toBe(true);
  });

  it('both conversations open the menu for a picture, and a group for a card, whoever sent it', () => {
    // Source-level: neither screen can be mounted under jest-expo (§41.7).
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const read = (path: string): string => readFileSync(join(__dirname, path), 'utf8');
    const opens = "<ReceivedActions createdAt={m.createdAt} onPress={(opener) => { actionTrigger.current = opener; setActionMsg(m); setActionMsgMine(mine); }} />";
    const direct = read('../../../../app/messages/[id].tsx'), group = read('../../../components/GroupChatScreen.tsx');
    const media = (source: string) => { const from = source.slice(source.search(/if \(m\.msgType === 'media' && m\.mediaUrl(?: && !m\.deleted)?\) \{/)); return from.slice(0, from.indexOf('</MessageEntrance>')); };
    expect(media(direct)).toContain(`{isOnItsWay(m) ? null : ${opens}}`);
    expect(group).toContain(`const menu = isOnItsWay(m) ? null : ${opens};`);
    expect(media(group)).toContain('{menu}</View>');
    // the circle card is itself a button, so its menu stands beside it and not in it
    expect(direct).toMatch(/<CircleStatusCardMessage[\s\S]{0,420}<\/Pressable>[^\n]*\{metadata\}<\/View>/);
    expect(group.split('{menu}</View>')).toHaveLength(4); // an object of the app, a card, a picture
  });
});
