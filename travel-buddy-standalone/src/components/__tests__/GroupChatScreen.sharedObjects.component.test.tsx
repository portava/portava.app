/**
 * Trip and circle chat: a place, an event, a trip or a post that somebody shared
 * there opens. The direct chat drew these cards; the group chat printed "This
 * message can't be shown in this version of Portava." for a place and a post.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GroupChatScreen } from '../GroupChatScreen.tsx';
import { resolveShareProjections } from '../../features/telegraph/sharing/shareApi.ts';

const mockMessages: Record<string, unknown>[] = [];
// NOTE: intentionally exhaustive — a group thread with one message; the hook's transport has its own suite.
jest.mock('../../hooks/useGroupChat', () => ({
  useGroupChat: () => ({
    state: 'active', thread: { id: 'thread-1', title: null, memberAccess: 'member' },
    messages: mockMessages, sending: false, errorMessage: null, typingUserIds: [],
    reload: jest.fn(), send: jest.fn(), retrySend: jest.fn(), notifyTyping: jest.fn(), edit: jest.fn(),
    remove: jest.fn(), loadMore: jest.fn(),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the viewer is all the screen and the cards read.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/friends', () => ({
  ...jest.requireActual('../../services/friends'),
  getTripMembers: jest.fn().mockResolvedValue({ ok: false }),
  getCircleMembers: jest.fn().mockResolvedValue({ ok: false }),
}));
jest.mock('../../features/telegraph/sharing/shareApi.ts', () => ({
  ...jest.requireActual('../../features/telegraph/sharing/shareApi.ts'), resolveShareProjections: jest.fn(),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const UNSUPPORTED = /can’t be shown in this version/;
const push = jest.spyOn(router, 'push').mockImplementation(() => {});
/** The paths are those of `deepLinkFor` in the server's services/telegraph/shareables.ts. */
const PATHS = { PLACE: '/place', EVENT: '/event', TRIP: '/trip', POST: '/post', HIDDEN_GEM: '/gems' } as const;
type Kind = keyof typeof PATHS;
const link = (kind: Kind) => `${PATHS[kind]}/${ID}`;
const projection = (kind: Kind) => ({ objectType: kind, objectId: ID, title: `Shared ${kind}`, subtitle: null, imageUrl: null, deepLink: link(kind) });
const live = (card: string, kind: Kind) => ({ kind: card, state: 'live', objectType: kind, objectId: ID, status: 'active', projection: projection(kind), actions: [], deepLink: link(kind) });

async function chat(type: 'trip' | 'circle', message: Record<string, unknown>) {
  mockMessages.push({ id: 'msg', senderId: 'other', createdAt: '2026-01-05T15:00:00Z', deleted: false, ...message });
  await render(<GroupChatScreen type={type} id="group-1" />);
  await act(async () => {});
}
const discovery = (sourceType: string) => JSON.stringify({ sourceId: ID, sourceType, title: 'Old title', category: 'place', city: 'Lisbon' });

beforeEach(() => {
  mockMessages.length = 0; push.mockClear();
  jest.mocked(resolveShareProjections).mockReset().mockResolvedValue({ ok: false, error: 'offline' } as never);
});

describe.each(['trip', 'circle'] as const)('in a %s chat', type => {
  it.each([['place', 'PLACE'], ['hidden_gem', 'HIDDEN_GEM'], ['event', 'EVENT'], ['trip', 'TRIP']] as const)(
    'a card of a %s opens it', async (sourceType, kind) => {
      await chat(type, { msgType: 'system', subtype: 'discovery_card', body: discovery(sourceType), card: live('discovery_card', kind) });
      expect(screen.queryByText(UNSUPPORTED)).toBeNull();
      expect(screen.getByText(`Shared ${kind}`)).toBeTruthy();
      await fireEvent.press(screen.getByTestId('discovery-card-view'));
      expect(push.mock.calls).toEqual([[link(kind)]]);
    });

  it('a card of a post opens it', async () => {
    await chat(type, { msgType: 'system', subtype: 'post_card', body: JSON.stringify({ postId: ID }), card: live('post_card', 'POST') });
    expect(screen.queryByText(UNSUPPORTED)).toBeNull();
    await fireEvent.press(screen.getByTestId('post-card-view'));
    expect(push.mock.calls).toEqual([[link('POST')]]);
  });

  it.each(['PLACE', 'EVENT', 'TRIP', 'POST'] as const)('a shared %s reference opens it', async kind => {
    jest.mocked(resolveShareProjections).mockResolvedValue({ ok: true, data: { threadId: 'thread-1', unsupported: [], projections: [
      { objectType: kind, objectId: ID, messageId: 'msg', available: true, status: 'active', projection: projection(kind), actions: [], deepLink: link(kind) },
    ] } } as never);
    await chat(type, { msgType: 'portava_object', subtype: kind.toLowerCase(),
      body: JSON.stringify({ kind: 'PORTAVA_OBJECT', objectType: kind, objectId: ID, caption: null, shareProjectionVersion: '1' }) });
    await fireEvent.press(await screen.findByText(`Shared ${kind}`));
    expect(push.mock.calls).toEqual([[link(kind)]]);
  });

  it('a Compass card names the current event', async () => {
    await chat(type, { msgType: 'system', subtype: 'compass_card', body: JSON.stringify({ id: ID, cardType: 'event', title: 'Old title' }), card: live('compass_card', 'EVENT') });
    expect(screen.queryByText(UNSUPPORTED)).toBeNull();
    expect(screen.getByText('Shared EVENT')).toBeTruthy();
  });
});

it('an item that is gone says so and offers nothing to open', async () => {
  await chat('trip', { msgType: 'system', subtype: 'discovery_card', body: discovery('place'),
    card: { kind: 'discovery_card', state: 'unavailable', objectType: 'PLACE', objectId: ID, reason: 'deleted', deepLink: link('PLACE') } });
  expect(screen.getByTestId('discovery-card-revoked')).toBeTruthy();
  expect(screen.queryByTestId('discovery-card-view')).toBeNull();
});

it.each([['system', 'post_card'], ['system', 'discovery_card'], ['portava_object', null]])('a deleted message (%s, %s) is not a card, and says that it was deleted', async (msgType, subtype) => {
  await chat('trip', { msgType, subtype, deleted: true, body: '', card: subtype === 'post_card' ? live('post_card', 'POST') : subtype ? live(subtype, 'PLACE') : null });
  expect(screen.queryByTestId('post-card-view')).toBeNull(); expect(screen.queryByTestId('discovery-card-view')).toBeNull(); expect(screen.getByText('This message was deleted.')).toBeTruthy();
});

it('every one of these paths has a screen', () => {
  const app = path.resolve(__dirname, '../../../app');
  for (const base of Object.values(PATHS)) expect(fs.existsSync(path.join(app, base, '[id].tsx'))).toBe(true);
});
