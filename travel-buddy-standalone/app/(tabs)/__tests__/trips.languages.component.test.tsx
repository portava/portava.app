/**
 * The Trips screen with both of its halves (Trips | Events) in Vietnamese and in Arabic. Every word on it is the
 * reader's; what goes to the server is what the English app sends: an invitation is answered by its revision, and the
 * filter of the Events half asks for the stored category "Food", not for the word on the chip.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

const mockAccept = jest.fn(); const mockListEvents = jest.fn();
const mockInvite = {
  tripId: 'trip-2', invitationRevision: 'a'.repeat(64), tripTitle: 'Hội An cuối tuần', coverUrl: null, visibility: 'public', memberCount: 3,
  inviter: { id: 'u2', name: 'Linh', handle: 'linh', avatarUrl: null },
  destinationCity: 'Hoi An', destinationCountry: 'Vietnam', startDate: '2030-07-01', endDate: '2030-07-03',
};
const mockTrip = {
  id: 'trip-1', title: 'Mùa hè', destinationCity: 'Da Nang', destinationCountry: 'Vietnam', startDate: '2030-06-07', endDate: '2030-06-12',
  timezone: 'Asia/Ho_Chi_Minh', status: 'planning', coverUrl: null,
};
const mockEvent = {
  id: 'event-1', title: 'Phở tour', category: 'Food', startsAt: '2030-06-07T10:00:00.000Z', endsAt: '2030-06-07T12:00:00.000Z', state: 'open', visibility: 'public',
  locationName: 'Han Market', city: 'Da Nang', coverUrl: null, goingCount: 3, maxAttendees: 12, waitlistCount: 0, myRsvp: null, isSaved: false,
};

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() }, useLocalSearchParams: () => ({}),
  useFocusEffect: (start: () => void | (() => void)) => { require('react').useEffect(() => start(), [start]); },
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
// NOTE: as above
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }) }));
// NOTE: as above
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ locationState: { coords: null, permissionStatus: 'denied' }, requestLocation: jest.fn() }) }));
// NOTE: as above
jest.mock('../../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }) }));
// NOTE: as above
jest.mock('../../../src/services/messagingOwnerRequest', () => ({ captureMessagingOwnerRequest: () => ({ ownerId: 'u1', sessionId: 's1', isCurrent: () => true }) }));
// NOTE: as above
jest.mock('../../../src/hooks/useBackend', () => ({
  useMyTrips: () => ({ data: [mockTrip], loading: false, error: null, reload: jest.fn() }),
  usePendingTripInvites: () => ({ invites: [mockInvite], error: null, reload: jest.fn(), isCurrent: () => true }),
}));
// NOTE: as above
jest.mock('../../../src/hooks/useMessaging', () => ({ useUnreadCounts: () => ({ meetups: 2 }) }));
// NOTE: as above
jest.mock('../../../src/hooks/useScreenTiming', () => ({ useScreenTiming: () => ({ markFirstContent: () => {}, epoch: 0 }) }));
// NOTE: as above
jest.mock('../../../src/services/compass', () => ({ postCompassFrontloadEvent: async () => undefined }));
// NOTE: as above
jest.mock('../../../src/services/trips', () => ({ acceptTripInvite: (...args: unknown[]) => mockAccept(...args), declineTripInvite: jest.fn() }));
jest.mock('../../../src/services/events', () => {
  const none = async () => ({ ok: true, data: { events: [], drafts: [], invites: [], complete: true } });
  return {
    listEvents: (...args: unknown[]) => mockListEvents(...args), listMyEvents: none, listFollowingEvents: none, listCircleEvents: none, getSavedEvents: none,
    getMyDrafts: none, getMyEventInvites: none, readEventBookmarks: async () => null, saveEvent: jest.fn(), unsaveEvent: jest.fn(), deleteDraft: jest.fn(),
  };
});
// Not part of this screen's own words, and they need native modules or the network.
// NOTE: as above
jest.mock('../../../src/components/NotificationBell', () => ({ NotificationBell: () => null }));
// NOTE: as above
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
// NOTE: as above
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null, withStorageParams: (url: string) => url }));

const WORDS = {
  vi: {
    trips: ['Lời mời vào chuyến đi', 'Linh đã mời bạn', 'Hoi An, Việt Nam', '3 thành viên · Công khai', 'ĐANG LÊN KẾ HOẠCH', 'Da Nang, Việt Nam'],
    accept: 'Chấp nhận', events: 'Sự kiện', filters: 'Bộ lọc', food: 'Ẩm thực', sections: ['Sắp tới', 'Ngày mai'], going: '3/12 người tham gia',
  },
  ar: {
    trips: ['دعوات الرحلات', 'دعوة من Linh', 'Hoi An, فيتنام', '3 أعضاء · عام', 'قيد التخطيط', 'Da Nang, فيتنام'],
    accept: 'قبول', events: 'الفعاليات', filters: 'عوامل التصفية', food: 'الطعام', sections: ['القادمة', 'غدًا'], going: 'المشاركون: 3 من 12',
  },
};

describe.each(['vi', 'ar'] as const)('the Trips screen in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    Trips: (require('../trips.tsx') as typeof import('../trips.tsx')).default,
    ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
  }));
  beforeEach(() => {
    mockAccept.mockReset().mockResolvedValue(undefined);
    let nth = 0; // every answer has an event of its own: the screen shows the same one in one section only
    mockListEvents.mockReset().mockImplementation(async () => ({ ok: true, data: { events: [{ ...mockEvent, id: `event-${(nth += 1)}` }], complete: true } }));
  });

  it('shows trips and invitations in this language and accepts an invitation by its revision', async () => {
    const { Trips, render, screen, fireEvent, withoutMarks, englishOnScreen } = app();
    await render(<Trips />);
    for (const text of words.trips) expect(screen.getAllByText(text, { normalizer: withoutMarks })).not.toHaveLength(0);
    expect(englishOnScreen('trips')).toEqual([]);
    await fireEvent.press(screen.getByText(words.accept));
    expect(mockAccept).toHaveBeenCalledWith('trip-2', mockInvite.invitationRevision, expect.any(Function));
  });

  it('filters events by the stored category although the chip has a word of this language', async () => {
    const { Trips, render, screen, fireEvent, withoutMarks, englishOnScreen } = app();
    await render(<Trips />);
    await fireEvent.press(screen.getByRole('tab', { name: words.events }));
    expect(await screen.findAllByText(words.going, { normalizer: withoutMarks })).not.toHaveLength(0);
    for (const title of words.sections) expect(screen.getByText(title)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(words.filters));
    expect(englishOnScreen('trips', 'events', 'time')).toEqual([]);
    mockListEvents.mockClear();
    await fireEvent.press(screen.getAllByText(words.food)[0]!); // the filter stands above the lists
    const asked = mockListEvents.mock.calls.map(([query]) => query.category);
    expect(asked).toContain('Food');
    expect(asked.filter((category) => category !== undefined && category !== 'Food')).toEqual([]);
  });
});
