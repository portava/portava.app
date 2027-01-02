/**
 * The first page and the spoken side of Compass.
 *
 * One clock: "What do you feel like tonight?" stands above "Good evening" of the server's answer. The question went by the
 * phone, so a traveller on another clock was asked about today and greeted for the evening.
 *
 * Read out once: an answer grows word by word on the screen. A screen reader hears it when it is whole, and hears a
 * failure and what became of a proposal, which were silent. Two proposals in one answer have buttons with their own names.
 */
import React from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AiChat from '../ai.tsx';
import { confirmCompassProposal, postCompassAskStream } from '../../../src/services/compass.ts';
import { askedPart } from '../../../src/components/compass/CompassHero.tsx';

let mockHome: { onTimeOfDay?: (part?: string) => void } = {};
// NOTE: intentionally exhaustive — expo-router needs a NavigationContainer; useFocusEffect runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
    useLocalSearchParams: () => ({}), useFocusEffect: (cb: () => void) => R.useEffect(cb, []),
  };
});
jest.mock('../../../src/services/compass', () => ({
  ...jest.requireActual('../../../src/services/compass'), postCompassFrontloadEvent: async () => undefined,
  postCompassAskStream: jest.fn(), confirmCompassProposal: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the scroll wrapper is a native keyboard-aware view; a plain View stands in.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({ KeyboardSafeScrollView: jest.requireActual('react-native').View }));
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ ...jest.requireActual('../../../src/hooks/useNavBarCollapse'), useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
// NOTE: intentional stubs — the header, the layover sheet and the live session are not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
jest.mock('../../../src/components/compass/CompassLive', () => ({ CompassLive: () => null }));
// NOTE: intentional stub — Compass Home only hands on the part of the day it was greeted for.
jest.mock('../../../src/components/compass/CompassHome', () => ({ CompassHome: (props: { onTimeOfDay?: (part?: string) => void }) => { mockHome = props; return null; } }));
// NOTE: intentionally exhaustive — no plan picker, no city, no flag, no writing assistance.
jest.mock('../../../src/components/PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn() }) }));
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: null } } }) }));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false, loading: false }) }));
jest.mock('../../../src/hooks/useAiWritingAssist.ts', () => ({ useAiWritingAssist: () => ({ proposals: [], loading: false }) }));
// NOTE: intentionally exhaustive — every flag off, and no suggestions while typing.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, loading: false }) }));
jest.mock('../../../src/platform/input-assistance/hooks/useInputAssistance.ts', () => ({ useInputAssistance: () => ({ suggestions: [], loading: false }) }));

const answers = postCompassAskStream as jest.Mock, confirm = confirmCompassProposal as jest.Mock;
let said: string[] = [];
beforeEach(() => {
  mockHome = {}; said = []; answers.mockReset(); confirm.mockReset();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation((words) => { said.push(words); });
});
afterEach(() => { jest.restoreAllMocks(); });

const proposal = (proposalId: string, title: string, tripTitle: string | null) => ({ proposalId, tripId: 't', tripTitle, placeId: null, title, category: 'food', dayDate: null, status: 'pending_confirmation' });
const whole = (message: string, pendingProposals: unknown[] = []) => ({ ok: true, data: { message, quickActions: [], pendingProposals, uiBlocks: [], payload: null, conversationId: 'c' } });
async function ask() {
  await fireEvent.changeText(screen.getByPlaceholderText(/./), 'question');
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
}

it('asks about the part of the day that Compass greets for, whatever the phone says', async () => {
  await render(<AiChat />);
  await act(async () => { mockHome.onTimeOfDay!('evening'); });
  expect(screen.getByLabelText('What do you feel like tonight?')).toBeTruthy();
  await act(async () => { mockHome.onTimeOfDay!('morning'); });
  expect(screen.getByLabelText('What do you feel like today?')).toBeTruthy();
});

it('goes by the phone only until the answer is there, with the hours of the server', () => {
  expect([4, 5, 16, 17].map((hour) => askedPart(undefined, hour))).toEqual(['tonight?', 'today?', 'today?', 'tonight?']);
  expect([askedPart('night', 12), askedPart('afternoon', 23)]).toEqual(['tonight?', 'today?']);
});

it('reads an answer out once, when it is whole', async () => {
  let readWhileItGrew: string[] | null = null;
  answers.mockImplementationOnce(async (_q, _o, handlers) => {
    handlers.onDelta('Start in');
    handlers.onDelta('Start in Yanaka');
    await Promise.resolve();
    readWhileItGrew = [...said];
    return whole('Start in Yanaka.');
  });
  await render(<AiChat />);
  await ask();
  expect(await screen.findByText('Start in Yanaka.')).toBeTruthy();
  expect(readWhileItGrew).toEqual([]);
  expect(said).toEqual(['AI Buddy: Start in Yanaka.']);
});

it('says that a reply failed, and the question can be asked again', async () => {
  answers.mockResolvedValueOnce({ ok: false, error: 'timeout' });
  await render(<AiChat />);
  await ask();
  expect(await screen.findByText('Compass took too long to reply. Try again.')).toBeTruthy();
  expect(said).toEqual(['Compass took too long to reply. Try again.']);
  expect(screen.getByText('question')).toBeTruthy();
});

it.each([
  ['a code of the server', { ok: false, error: 'server_error', data: { message: 'INTERNAL_ERROR: relation "compass_turns" does not exist' } }],
  ['an exception as text', { ok: false, error: 'network', data: { message: 'TypeError: Network request failed' } }],
  ['only an unknown code', { ok: false, error: 'ECONNRESET' }],
])('%s is neither shown nor said: the words of the app stand in for it', async (_, answer) => {
  answers.mockResolvedValueOnce(answer);
  await render(<AiChat />);
  await ask();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/^[A-Z][^_:"]+\.$/);
  expect(screen.getByText(said[0]!)).toBeTruthy();
  expect(screen.queryByText(/INTERNAL_ERROR|TypeError|compass_turns|ECONNRESET/)).toBeNull();
});

it('a request that throws is not shown or said with its raw error either', async () => {
  answers.mockRejectedValueOnce(new Error('TypeError: undefined is not a function'));
  await render(<AiChat />);
  await ask();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(said).toHaveLength(1);
  expect(said[0]).not.toMatch(/TypeError|undefined is not/);
  expect(screen.queryByText(/TypeError|undefined is not/)).toBeNull();
});

it('in a browser, empties the place that is read out before the next try, so that a second failure is heard too', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const words = 'Compass took too long to reply. Try again.';
  let betweenTries: number | null = null;
  answers.mockResolvedValueOnce({ ok: false, error: 'timeout' }).mockImplementationOnce(async () => {
    betweenTries = screen.queryAllByText(words).length;
    return { ok: false, error: 'timeout' };
  });
  await render(<AiChat />);
  await ask();
  expect(await screen.findAllByText(words)).toHaveLength(2); // the card, and the place that is read out
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findAllByText(words)).toHaveLength(2);
  expect(answers).toHaveBeenCalledTimes(2);
  expect(betweenTries).toBe(0); // unchanged words are no news to a screen reader
});

it('names what each proposal would do, and says what was done', async () => {
  answers.mockResolvedValueOnce(whole('You decide.', [proposal('p1', 'Lunch at Hantei', 'Tokyo in winter'), proposal('p2', 'Yanaka Ginza', null)]));
  confirm.mockResolvedValueOnce({ ok: true });
  await render(<AiChat />);
  await ask();
  await screen.findByText('You decide.');
  expect(screen.getByRole('button', { name: 'Decline: do not add Lunch at Hantei' })).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled(); // nothing is written before somebody confirms it
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm: add Yanaka Ginza to your trip' }));
  expect(confirm.mock.calls).toEqual([['p2', 'c']]);
  expect(await screen.findByText('Added "Yanaka Ginza" to your trip.')).toBeTruthy();
  expect(said.at(-1)).toBe('Added "Yanaka Ginza" to your trip.');
  expect(screen.getByRole('button', { name: 'Confirm: add Lunch at Hantei to Tokyo in winter' })).toBeTruthy();
});
