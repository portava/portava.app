/** A page that says "could not be loaded" lets one try again. These said it and left one with the way back only. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import CallingSettingsScreen from '../profile/edit/calling';
import YourReportsScreen from '../profile/edit/reports';
import TravelHistoryScreen from '../profile/travel-history';
import PendingPostsScreen from '../pending-posts';
import PostcardViewer from '../postcard/[id]';
import { getCallPreferences } from '../../src/services/callPreferences';
import { getMyModerationReports } from '../../src/services/moderation';
import { getMyPassportStamps } from '../../src/services/passportStamps';
import { AddToEventSheet } from '../../src/components/AddToEventSheet';
import { StampPickerSheet } from '../../src/components/StampPickerSheet';
import { TagPreviewSheet } from '../../src/components/TagPreviewSheet';
import { listMyEvents } from '../../src/services/events';
import { getHashtag } from '../../src/services/hashtag';
import { getStampOverlayOptions } from '../../src/services/postcards';
import { getPendingPosts, getPostById } from '../../src/services/posts';
import { listMyTrips } from '../../src/services/trips';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'p1' }),
  useFocusEffect: (run: () => void | (() => void)) => { require('react').useEffect(run, [run]); },
}));
// NOTE: only the requests are replaced; the pages and their texts are real.
jest.mock('../../src/services/callPreferences', () => ({ ...jest.requireActual('../../src/services/callPreferences'), getCallPreferences: jest.fn() }));
jest.mock('../../src/services/moderation', () => ({ ...jest.requireActual('../../src/services/moderation'), getMyModerationReports: jest.fn() }));
jest.mock('../../src/services/passportStamps', () => ({ ...jest.requireActual('../../src/services/passportStamps'), getMyPassportStamps: jest.fn() }));
jest.mock('../../src/services/posts', () => ({ ...jest.requireActual('../../src/services/posts'), getPendingPosts: jest.fn(), getPostById: jest.fn() }));
jest.mock('../../src/services/trips', () => ({ ...jest.requireActual('../../src/services/trips'), listMyTrips: jest.fn() }));

jest.mock('../../src/services/events', () => ({ ...jest.requireActual('../../src/services/events'), listMyEvents: jest.fn() }));
jest.mock('../../src/services/hashtag', () => ({ ...jest.requireActual('../../src/services/hashtag'), getHashtag: jest.fn() }));
jest.mock('../../src/services/postcards', () => ({ ...jest.requireActual('../../src/services/postcards'), getStampOverlayOptions: jest.fn() }));

const phone = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } };
const no = { ok: false, error: 'HTTP 404', message: 'Request failed (404)' };
const pages: [string, React.ComponentType, jest.Mock, () => void, RegExp][] = [
  ['Calling', CallingSettingsScreen, getCallPreferences as jest.Mock, () => (getCallPreferences as jest.Mock).mockResolvedValue(no), /calling settings/],
  ['Your Reports', YourReportsScreen, getMyModerationReports as jest.Mock, () => (getMyModerationReports as jest.Mock).mockResolvedValue(no), /reports could not be loaded/],
  ['Pending Posts', PendingPostsScreen, getPendingPosts as jest.Mock, () => (getPendingPosts as jest.Mock).mockResolvedValue(no), /pending posts could not be loaded/],
  ['a postcard', PostcardViewer, getPostById as jest.Mock, () => (getPostById as jest.Mock).mockResolvedValue({ ...no, errorKind: 'server' }), /Could not load this postcard/],
  ['Travel History', TravelHistoryScreen, listMyTrips as jest.Mock, () => {
    (listMyTrips as jest.Mock).mockRejectedValue(new Error('HTTP 404')); (getMyPassportStamps as jest.Mock).mockResolvedValue(no);
  }, /trips could not be loaded/],
  ['adding a place to an event', () => <AddToEventSheet visible place={{ id: 'x', name: 'Museum' } as never} onClose={jest.fn()} />, listMyEvents as jest.Mock,
    () => (listMyEvents as jest.Mock).mockResolvedValue(no), /events could not be loaded/],
  ['the stamps for a postcard', () => <StampPickerSheet visible onClose={jest.fn()} onSelect={jest.fn()} />, getStampOverlayOptions as jest.Mock,
    () => (getStampOverlayOptions as jest.Mock).mockResolvedValue(no), /stamps could not be loaded/],
  ['a hashtag', () => <TagPreviewSheet visible type="hashtag" id="lisbon" onClose={jest.fn()} onNavigate={jest.fn()} />, getHashtag as jest.Mock,
    () => (getHashtag as jest.Mock).mockResolvedValue(no), /hashtag could not be loaded/],
];

it('Travel History: the stamps alone can be asked for again too', async () => {
  (listMyTrips as jest.Mock).mockResolvedValue([]); (getMyPassportStamps as jest.Mock).mockReset().mockResolvedValue(no);
  await render(<SafeAreaProvider initialMetrics={phone}><TravelHistoryScreen /></SafeAreaProvider>);
  await waitFor(() => expect(screen.getByText(/stamps could not be loaded/)).toBeTruthy());
  await act(async () => { fireEvent.press(screen.getByText('Try again')); });
  await waitFor(() => expect(getMyPassportStamps).toHaveBeenCalledTimes(2));
});

it.each(pages)('%s: the button asks once more', async (_, Page, asked, refuse, said) => {
  asked.mockReset(); refuse();
  await render(<SafeAreaProvider initialMetrics={phone}><Page /></SafeAreaProvider>);
  await waitFor(() => expect(screen.getByText(said)).toBeTruthy());
  expect(screen.queryByText(/404/)).toBeNull();
  expect(screen.queryByText(/No upcoming events|No stamps|No completed trips/)).toBeNull(); // nobody knows that
  expect(asked).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.press(screen.getAllByText('Try again')[0]!); });
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText(said)).toBeTruthy());
});
