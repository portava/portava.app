/**
 * A page that a link, a notice or a browser refresh opened first has nothing below it. "Back" must still lead
 * somewhere: `router.back()` alone does nothing there, and on a phone that leaves the person on a dead end.
 *
 * No read of these pages ever answers here, so each is left from the state in which it opens.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
let mockBelow = false;
jest.mock('expo-router', () => {
  const router = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), setParams: jest.fn(), canGoBack: () => mockBelow };
  return {
    ...jest.requireActual('expo-router'),
    router, useRouter: () => router,
    Stack: { Screen: () => null },
    useLocalSearchParams: () => mockParams,
    useNavigation: () => ({ addListener: () => () => {}, setOptions: () => {}, isFocused: () => true }),
    useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../src/context/SessionContext'),
  useSession: () => ({ userId: 'me', isAuthed: true, configured: true, loading: false, sessionRevision: 0 }),
}));
jest.mock('../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../src/context/LocationContext'),
  useLocationContext: () => ({ locationState: { permissionStatus: 'granted', place: {}, coords: null }, resolvedLocation: { place: null, coords: null }, requestLocation: jest.fn() }),
}));
jest.mock('../../src/services/meetups', () => ({
  ...jest.requireActual('../../src/services/meetups'), getMeetup: () => new Promise(() => {}),
}));
// NOTE: intentionally exhaustive — the maps need native modules.
jest.mock('../../src/components/RouteMinimapView', () => ({ RouteMinimapView: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../src/components/RouteFullMapModal', () => ({ RouteFullMapModal: () => null }));

import { router } from 'expo-router';

const ID = '11111111-1111-4111-8111-111111111111';
type Load = () => { default: React.ComponentType };
/** The page, its parameters, how its way back is found, and where it leads when nothing lies below. */
const PAGES: Array<[path: string, load: Load, params: Record<string, string>, back: string, home: string]> = [
  ['meetup/[id].tsx', () => require('../meetup/[id]'), { id: ID }, 'Back', '/'],
  ['meetups/index.tsx', () => require('../meetups/index'), {}, 'Back', '/'],
  ['media-perspective/[id].tsx', () => require('../media-perspective/[id]'), { id: ID }, 'Back','/(tabs)/media'],
  ['media-viewer/[id].tsx', () => require('../media-viewer/[id]'), {}, 'Close media viewer', '/(tabs)/media'],
  ['hashtag/[slug].tsx', () => require('../hashtag/[slug]'), { slug: 'lanterns' }, 'Back', '/(tabs)/discovery'],
  ['passport/country/[country].tsx', () => require('../passport/country/[country]'), { country: 'VN' }, 'Back', '/(tabs)/passport'],
  ['destination/[slug].tsx', () => require('../destination/[slug]'), { slug: 'hue' }, 'Back', '/(tabs)/discovery'],
  ['layover/[id].tsx', () => require('../layover/[id]'), { id: ID }, 'text:Go back', '/'],
  ['circle-presence.tsx', () => require('../circle-presence'), { contextType: 'trip', contextId: ID, contextLabel: 'Hue' }, 'Back', '/'],
  ['review/[entityType]/[entityId].tsx', () => require('../review/[entityType]/[entityId]'), { entityType: 'place', entityId: ID }, 'Back', '/'],
  ['pending-posts.tsx', () => require('../pending-posts'), {}, 'Back', '/(tabs)/passport'],
  ['featured.tsx', () => require('../featured'), {}, 'Back', '/'],
  ['notifications.tsx', () => require('../notifications'), {}, 'Close notifications', '/'],
  ['create-ai.tsx', () => require('../create-ai'), {}, 'Back', '/'],
  ['explore-portava.tsx', () => require('../explore-portava'), {}, 'Back', '/'],
  ['events/list.tsx', () => require('../events/list'), {}, 'Back', '/(tabs)/events'],
  ['telegraph/new.tsx', () => require('../telegraph/new'), {}, 'Back', '/(tabs)/messages'],
  ['saved.tsx', () => require('../saved'), {}, 'Back', '/(tabs)/passport'],
  ['saved-places.tsx', () => require('../saved-places'), {}, 'Back', '/(tabs)/passport'],
  ['trending.tsx', () => require('../trending'), {}, 'Back', '/(tabs)/discovery'],
  ['follow-requests.tsx', () => require('../follow-requests'), {}, 'Back', '/(tabs)/passport'],
  ['stamps.tsx', () => require('../stamps'), {}, 'Back', '/(tabs)/passport'],
  ['circle.tsx', () => require('../circle'), {}, 'Back', '/'],
  ['gems/index.tsx', () => require('../gems/index'), {}, 'Back', '/(tabs)/discovery'],
  ['compass-preferences.tsx', () => require('../compass-preferences'), {}, 'Back', '/'],
  ['highlights/[id].tsx', () => require('../highlights/[id]'), { id: ID }, 'Go back', '/'],
  ['(tabs)/messages.tsx', () => require('../(tabs)/messages'), {}, 'Back', '/'],
  ['meetups/invites.tsx', () => require('../meetups/invites'), {}, 'Back', '/meetups'],
  ['events/invites.tsx', () => require('../events/invites'), {}, 'Back', '/(tabs)/events'],
  ['trip/join-requests.tsx', () => require('../trip/join-requests'), {}, 'Back', '/(tabs)/trips'],
  ['trails/index.tsx', () => require('../trails/index'), {}, 'Back', '/(tabs)/discovery'],
  ['stories.tsx', () => require('../stories'), {}, 'Go back', '/(tabs)/passport'],
  ['followers.tsx', () => require('../followers'), {}, 'Back', '/(tabs)/passport'],
  ['blocked-users.tsx', () => require('../blocked-users'), {}, 'Back', '/settings'],
  ['settings/index.tsx', () => require('../settings/index'), {}, 'Back', '/(tabs)/passport'],
  ['trip/[id]/recap.tsx', () => require('../trip/[id]/recap'), { id: ID }, 'text:Go back and reopen Memories with your current account.', '/(tabs)/passport'],
];

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  globalThis.fetch = jest.fn(() => new Promise<never>(() => {}));
  (router.back as jest.Mock).mockClear();
  (router.replace as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); globalThis.fetch = realFetch; });

const leave = (back: string) => fireEvent.press(back.startsWith('text:')
  ? screen.getByText(back.slice(5)) : screen.getAllByLabelText(back)[0]);

it.each(PAGES)('%s can be left when nothing lies below it, and goes back when something does', async (_path, load, params, back, home) => {
  mockParams = params;
  mockBelow = false;
  const Page = load().default;
  await render(<Page />);
  await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
  await leave(back);
  expect(router.replace).toHaveBeenCalledWith(home);
  expect(router.back).not.toHaveBeenCalled();
  mockBelow = true;
  await leave(back);
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(router.replace).toHaveBeenCalledTimes(1);
});

it.each<[string, Load]>([
  ['plan/[id].tsx', () => require('../plan/[id]')],
  ['profile/[handle].tsx', () => require('../profile/[handle]')],
])('%s, a page that only forwards, does not stay empty when its link names nothing', async (_path, load) => {
  mockParams = {};
  mockBelow = false;
  const Page = load().default;
  await render(<Page />);
  expect(router.replace).toHaveBeenCalledWith('/');
  expect(router.back).not.toHaveBeenCalled();
});

// The ways back in states that are not drawn above (after a cancel, an ended layover or route, a sent review,
// the map, the two composers and the tools of a conversation).
it.each([
  ...PAGES.map(([path]) => `app/${path}`), 'app/plan/[id].tsx', 'app/profile/[handle].tsx', 'app/route/[id].tsx',
  'app/map/index.tsx', 'app/gems/submit.tsx', 'app/events/create/index.tsx', 'src/features/telegraph/management/ConversationTools.tsx',
])('%s has no way back that needs a page below it', (file) => {
  const lines = readFileSync(join(__dirname, '../..', file), 'utf8').split('\n');
  const bare = lines.map((line, i) => `${i + 1}: ${line.trim()}`)
    .filter((line) => /\brouter\.back\b/.test(line) && !/router\.canGoBack\(\) \? router\.back\(\) : router\.replace\(/.test(line));
  expect(bare).toEqual([]);
});
