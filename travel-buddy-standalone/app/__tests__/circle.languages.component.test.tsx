/**
 * The Circle in every language: what it shows, and that an age limit, the title of a meetup and the words of a call for
 * help do not depend on it — the server gets the same numbers, others get a title without invisible marks, and the help
 * texts name the trip or the event as a whole sentence.
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: async () => 'token' }));
const mockFollows = { mine: jest.fn(), followers: jest.fn() };
jest.mock('../../src/services/follows', () => ({
  ...jest.requireActual('../../src/services/follows'), getMyFollowing: () => mockFollows.mine(), getMyFollowers: () => mockFollows.followers(),
}));
const MEMBER = { userId: 'linh', handle: 'linh', displayName: 'Linh', avatarUrl: null, weeklyDays: {}, quickStatus: { status: 'free_now' } };
jest.mock('../../src/services/availability', () => ({
  ...jest.requireActual('../../src/services/availability'), getCircleAvailability: async () => ({ ok: true, data: { members: [MEMBER, { ...MEMBER, userId: 'bao' }] } }),
}));
jest.mock('../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../src/context/SessionContext'), useSession: () => ({ userId: 'me', isAuthed: true, configured: true }),
}));
// NOTE: intentionally exhaustive — nobody is blocked, and the real context reads the API.
jest.mock('../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the nav-bar collapse makes a shared value outside React, which jest has not.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — highlights are read from the API and drawn by a native player.
jest.mock('../../src/hooks/useHighlightRingState', () => ({ useHighlightRingState: () => null }));
jest.mock('../../src/components/HighlightViewer', () => ({ HighlightViewer: () => null }));
// NOTE: intentionally exhaustive — two panels with tests of their own, which read the API.
jest.mock('../../src/components/circle/MyCircleMembersPanel', () => ({ MyCircleMembersPanel: () => null }));
jest.mock('../../src/components/circle/JoinedCirclesPanel', () => ({ JoinedCirclesPanel: () => null }));
// NOTE: intentionally exhaustive — the grid belongs to another area; here it only asks for a meetup on a day.
jest.mock('../../src/components/AvailabilityGrid', () => ({
  AvailabilityGrid: ({ onPlanMeetup }: { onPlanMeetup: (day: string) => void }) => {
    const { Pressable } = jest.requireActual('react-native');
    return <Pressable testID="plan" onPress={() => onPlanMeetup('2026-08-01')} />;
  },
}));
const mockMeetup = jest.fn();
// NOTE: intentionally exhaustive — the sheet belongs to another area; what counts is the title it is given.
jest.mock('../../src/components/MeetupCreationSheet', () => ({ MeetupCreationSheet: (props: { initialTitle: string; initialDate: string }) => { mockMeetup(props.initialTitle, props.initialDate); return null; } }));

const person = (id: string, name: string | null) => ({ id, handle: id, name, avatarUrl: null, followsYou: true, youFollow: true });
const WORDS = {
  en: {
    following: 'Following 2', back: 'Follows you back', menu: 'More options for Linh', free: '2 free now', availability: 'Circle Availability', limit: 'Circle Age Limit',
    enable: 'Enable age restriction', min: 'e.g. 18', max: 'e.g. 35', save: 'Save', meetup: 'Meetup', trip: 'this trip', event: 'this event',
  },
  vi: {
    following: 'Đang theo dõi 2', back: 'Cũng theo dõi bạn', menu: 'Tùy chọn khác cho Linh', free: '2 người đang rảnh', availability: 'Lịch rảnh của vòng kết nối', limit: 'Giới hạn độ tuổi của vòng kết nối',
    enable: 'Bật giới hạn độ tuổi', min: 'VD: 18', max: 'VD: 35', save: 'Lưu', meetup: 'Buổi gặp mặt', trip: 'chuyến đi này', event: 'sự kiện này',
  },
  ar: {
    following: 'من أتابعهم 2', back: 'يتابعك أيضًا', menu: 'خيارات أخرى بشأن \u2068Linh\u2069', free: 'شخصان متاحان الآن', availability: 'التوفّر في الدائرة', limit: 'حد العمر في الدائرة',
    enable: 'تفعيل قيد العمر', min: 'مثال: 18', max: 'مثال: 35', save: 'حفظ', meetup: 'لقاء', trip: 'هذه الرحلة', event: 'هذه الفعالية',
  },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('the Circle in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    Circle: (require('../circle') as typeof import('../circle')).default,
    Alert: (require('react-native') as typeof import('react-native')).Alert,
    ...require('../../src/services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../src/services/__tests__/observedOwnerSessionFixture.ts'),
    ...require('../../src/services/discoveryViewerScope.ts') as typeof import('../../src/services/discoveryViewerScope.ts'),
    ...require('../../src/components/circle/needHelpCopy.ts') as typeof import('../../src/components/circle/needHelpCopy.ts'),
  }));
  const words = WORDS[locale];
  // English is what the others are measured against, so there is nothing to look for in it.
  const noEnglish = () => { if (locale !== 'en') expect(app().englishOnScreen('circle', 'ui')).toEqual([]); };
  const sent = jest.fn();
  const { fetch: realFetch } = globalThis; const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method) sent(init.method, new URL(url).pathname, JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ ageLimitEnabled: false, minAge: null, maxAge: null, label: null, updatedAt: null }) };
    }) as never;
    mockFollows.mine.mockResolvedValue({ ok: true, data: [person('linh', 'Linh'), person('bao', null)] });
    mockFollows.followers.mockResolvedValue({ ok: true, data: [] });
    app().setDiscoveryViewerFromSession('me');
    app().seedObservedOwnerSession('me', 'session');
  });
  afterEach(() => {
    app().disposeObservedOwnerSession();
    app().setDiscoveryViewerFromSession(null);
    globalThis.fetch = realFetch;
    if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  });

  it('speaks its language, and sends an age limit as English does', async () => {
    const { Circle, render, screen, fireEvent, waitFor } = app();
    await render(<Circle />);
    for (const text of [words.following, words.free]) expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getAllByText(words.back)).toHaveLength(2);
    expect(screen.getByLabelText(words.menu)).toBeTruthy();
    noEnglish();

    await fireEvent.press(screen.getByText(words.limit));
    await fireEvent.press((await screen.findByText(words.enable)).parent!.children[1] as never);
    await fireEvent.changeText(screen.getByPlaceholderText(words.min), locale === 'ar' ? '١٨' : '18'); // as an Arabic keyboard types it
    noEnglish();
    await fireEvent.press(screen.getByText(words.save));
    await waitFor(() => expect(sent.mock.calls).toEqual([['PUT', '/api/circle-age-settings', { ageLimitEnabled: true, minAge: 18, maxAge: null }]]));
  });

  it('reads "18+" as 18, and does not save an age that is no number as no limit', async () => {
    const { Circle, render, screen, fireEvent, waitFor, Alert } = app();
    const told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<Circle />);
    await fireEvent.press(await screen.findByText(words.limit));
    await fireEvent.press((await screen.findByText(words.enable)).parent!.children[1] as never);
    await fireEvent.changeText(screen.getByPlaceholderText(words.min), '18+');
    await fireEvent.changeText(screen.getByPlaceholderText(words.max), '35y');
    await fireEvent.press(screen.getByText(words.save));
    expect(sent).not.toHaveBeenCalled();
    expect(told.mock.calls[0]![1]).toMatch({ en: /^Max age: enter a number such as 20\.$/, vi: /^Tuổi tối đa: hãy nhập một số, ví dụ 20\.$/, ar: /الحد الأقصى للعمر.*: يُرجى إدخال رقم، مثل .*20/ }[locale]);
    await fireEvent.changeText(screen.getByPlaceholderText(words.max), '35');
    await fireEvent.press(screen.getByText(words.save));
    await waitFor(() => expect(sent.mock.calls).toEqual([['PUT', '/api/circle-age-settings', { ageLimitEnabled: true, minAge: 18, maxAge: 35 }]]));
  });

  it('gives a new meetup a title in the words of its maker, and the day that was chosen as it is stored', async () => {
    const { Circle, render, screen, fireEvent } = app();
    await render(<Circle />);
    await fireEvent.press(await screen.findByText(words.availability));
    await fireEvent.press(screen.getByTestId('plan'));
    expect(mockMeetup).toHaveBeenLastCalledWith(words.meetup, '2026-08-01');
  });

  it('names the trip or the event when an alert did not go through', () => {
    const { needHelpFailureCopy } = app();
    for (const reason of ['no_host', 'requester_is_host']) {
      expect(needHelpFailureCopy({ reason }, 'trip').body).toContain(words.trip);
      expect(needHelpFailureCopy({ reason }, 'event').body).toContain(words.event);
    }
  });
});
