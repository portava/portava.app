/**
 * A meetup in Vietnamese and in Arabic: the screen and the sheet that makes one speak the language, also in what is
 * read aloud, and an answer, a vote and a new meetup carry the same values as in English.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'm1' }),
  useFocusEffect: (cb: () => (() => void) | void) => { require('react').useEffect(() => cb(), []); },
}));
// NOTE: intentional stubs — none of these is under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null, NAV_BAR_FILLER_HEIGHT: 96 }));
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer-meetup', isAuthed: true }) }));
jest.mock('../../../src/components/PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
jest.mock('../../../src/components/RichText', () => ({ RichText: () => null }));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../../src/components/selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: as above
jest.mock('../../../src/services/friends.ts', () => ({
  getMyFriends: async () => ({ ok: true, data: { friends: [] } }), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn(),
}));
// NOTE: exhaustive for both screens — each case sets what the server answers.
jest.mock('../../../src/services/meetups', () => ({
  NO_ANSWER: 'no_answer', getMeetup: jest.fn(), rsvpMeetup: jest.fn(), voteTimeOption: jest.fn(), confirmTime: jest.fn(), cancelMeetup: jest.fn(),
  updateMeetup: jest.fn(), inviteToMeetup: jest.fn(), createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: async () => ({ ok: true, data: { invitees: [] } }),
}));

const MARKS = /[\u200e\u200f\u2066-\u2069]/g;
const option = (id: string, day: string, over: object) => ({
  id, proposedDate: day, proposedTime: null, timeBlock: null, label: null, confirmed: false, votes: { yes: 0, maybe: 0, no: 0, myVote: null }, ...over,
});
const MEETUP = {
  id: 'm1', creatorId: 'u2', title: 'Bún chả Hương Liên', status: 'active', locationName: null, description: null, startsAt: null, approximateDate: '2031-05-01',
  timeBlock: 'evening', isCreator: false, canManage: false, canCancel: false, myRsvp: null, counts: { going: 2, maybe: 0, declined: 1, pending: 1 },
  timeOptions: [option('o1', '2031-05-01', { proposedTime: '19:30' }), option('o2', '2031-05-02', { timeBlock: 'morning' })],
  goingAttendees: [], totalGoing: 2, ageLimitEnabled: true, minAge: 21, maxAge: null, ageLimitLabel: 'Ages 21+', tripId: null, circleOwnerId: null,
  creator: { id: 'u2', handle: null, displayName: null, avatarUrl: null },
};

const SAYS = {
  vi: {
    onScreen: [
      'ĐANG HOẠT ĐỘNG', '🔞 Từ 21 tuổi', 'Người tổ chức: ai đó', 'Thứ 5, 1 thg 5 · Tối (17–22 giờ)', 'Không tham gia',
      'Buổi gặp mặt này chỉ dành cho người từ 21 tuổi trở lên. Bạn phải đáp ứng yêu cầu này để xác nhận tham gia.',
    ],
    going: 'Sẽ tham gia', vote: 'Bỏ phiếu “có” cho Thứ 5, 1 thg 5, 19:30', evening: 'Tối', create: 'Tạo buổi gặp mặt', title: 'Cà phê sáng ở Hội An',
  },
  ar: {
    onScreen: [
      'نشط', '🔞 الأعمار 21 فأكثر', 'من تنظيم شخص ما', 'الخميس، 1 مايو · مساءً (17–22)', 'المعتذرون',
      'هذا اللقاء مخصص للأعمار 21 فأكثر. يجب استيفاء هذا الشرط لتأكيد الحضور.',
    ],
    going: 'سأحضر', vote: 'التصويت بـ«نعم» على الخميس، 1 مايو، 07:30 م', evening: 'مساءً', create: 'إنشاء لقاء', title: 'قهوة الصباح في هوي آن',
  },
};

describe.each(['vi', 'ar'] as const)('a meetup in %s', (locale) => {
  const says = SAYS[locale];
  const app = inLanguage(locale, () => ({
    MeetupScreen: (require('../[id].tsx') as typeof import('../[id].tsx')).default,
    ...require('../../../src/components/MeetupCreationSheet.tsx') as typeof import('../../../src/components/MeetupCreationSheet.tsx'),
  }));
  const server = () => require('../../../src/services/meetups') as Record<string, jest.Mock>;

  it('the screen says who it is for, when and in which state, and sends an answer and a vote as codes', async () => {
    const { MeetupScreen, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    server().getMeetup.mockResolvedValue({ ok: true, data: MEETUP });
    server().rsvpMeetup.mockResolvedValue({ ok: true, data: { status: 'going', meetupId: 'm1', counts: { ...MEETUP.counts, going: 3 } } });
    server().voteTimeOption.mockResolvedValue({ ok: true, data: { optionId: 'o1', votes: { yes: 1, maybe: 0, no: 0, myVote: 'yes' } } });
    await render(<MeetupScreen />);
    await screen.findAllByText(MEETUP.title);
    const bare = (text: string) => text.replace(MARKS, '');
    for (const text of says.onScreen) expect(screen.getAllByText(text, { normalizer: bare }).length).toBeGreaterThan(0);
    expect(englishOnScreen('meetups')).toEqual([]);

    await fireEvent.press(screen.getByLabelText(says.going));
    await waitFor(() => expect(server().rsvpMeetup.mock.calls).toEqual([['m1', 'going']]));
    await fireEvent.press(screen.getByLabelText(says.vote, { normalizer: bare }));
    await waitFor(() => expect(server().voteTimeOption.mock.calls).toEqual([['m1', 'o1', 'yes']]));
    expect(screen.getByLabelText(says.vote, { normalizer: bare }).props.accessibilityState).toMatchObject({ selected: true });
  });

  it('the sheet creates one with the typed title and the code of the time of day', async () => {
    const { MeetupCreationSheet, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    const onCreated = jest.fn();
    server().createMeetup.mockResolvedValue({ ok: true, data: { id: 'm2', title: says.title } });
    await render(<MeetupCreationSheet onDismiss={() => {}} onCreated={onCreated} />);
    expect(englishOnScreen('meetups')).toEqual([]);
    await fireEvent.changeText(screen.getAllByDisplayValue('')[0], says.title);
    await fireEvent.press(screen.getByText(says.evening));
    await fireEvent.press(screen.getByText(says.create));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(JSON.parse(JSON.stringify(server().createMeetup.mock.calls))).toEqual([[{ title: says.title, timeBlock: 'evening', visibility: 'invitees' }]]);
  });
});
