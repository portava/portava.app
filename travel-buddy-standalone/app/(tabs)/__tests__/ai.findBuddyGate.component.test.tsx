/**
 * Compass (AI Buddy) — the "Find Buddy" quick action is drawn only while Rent a Buddy is served.
 *
 * The model may answer with a `findBuddy` quick action; the chip routes to /(rent-a-buddy). With
 * `rent_buddy_enabled` OFF (production, 2026-10-22) that is the layout's COMING SOON gate, so the chip was a dead
 * end on every answer that carried it.
 *   A1  flag off → the answer's other chips, no "Find Buddy";
 *   A2  flag on → "Find Buddy" is drawn and opens /(rent-a-buddy).
 *
 * The answer arrives the way Layover's "Ask locals" hands one in: a `prefillMessage` route param is sent once.
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { registerSensingZoneSource } from '../../../src/services/sensing/sensingZoneHint.ts';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — supply the SDK boundary before the app imports the session hook.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
const mockRab = { enabled: false };
// NOTE: intentionally exhaustive — the flag is the input under test; the real hook fetches /api/feature-flags.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: mockRab.enabled, loading: false }),
}));

import SharedContextScreen from '../../../src/features/passport/SharedContextScreen.tsx';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

let mockPassportPlan: string | undefined;
const mockPush = jest.fn();
let mockPrefill: string | undefined = 'Who could show me around Da Nang?';
// NOTE: intentionally exhaustive — expo-router needs a NavigationContainer; useFocusEffect runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useRouter: () => ({ push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), setParams: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
    router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn() },
    useLocalSearchParams: () => ({ prefillMessage: mockPrefill, passportPlan: mockPassportPlan }),
    useFocusEffect: (cb: () => void) => R.useEffect(cb, []),
  };
});

// NOTE: intentionally exhaustive — the four calls the screen makes; the answer carries a findBuddy chip and one other.
jest.mock('../../../src/services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(() => Promise.resolve()),
  postCompassAskStream: jest.fn(() => Promise.resolve({
    ok: true,
    data: {
      message: 'A local buddy could show you the An Thuong food streets.',
      quickActions: [{ actionType: 'findBuddy', label: 'Find Buddy' }, { actionType: 'openMap', label: 'Open Map' }],
      pendingProposals: [], uiBlocks: [], payload: null, conversationId: 'c-1',
    },
  })),
  confirmCompassProposal: jest.fn(),
  declineCompassProposal: jest.fn(),
}));

// NOTE: intentionally exhaustive — the scroll wrapper is a native keyboard-aware view; a plain View stands in.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => {
  const { View } = jest.requireActual('react-native');
  return { KeyboardSafeScrollView: View };
});
// NOTE: intentionally exhaustive — the nav-bar collapse needs the tab bar's animated context.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — the chat blocks are empty in this answer.
jest.mock('../../../src/components/compass/CompassChatBlocks', () => ({ CompassChatBlocks: () => null, usePlaceNavigation: () => jest.fn() }));
// NOTE: intentional stub — AppHeader chrome is not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentional stub — the layover sheet is closed.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));
// NOTE: intentionally exhaustive — the plan picker is not opened here.
jest.mock('../../../src/components/PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn() }) }));
// NOTE: intentional stub — Compass Home and the live session read the API; not under test.
jest.mock('../../../src/components/compass/CompassHome', () => ({ CompassHome: () => null }));
// NOTE: intentional stub — Compass Home and the live session read the API; not under test.
jest.mock('../../../src/components/compass/CompassLive', () => ({ CompassLive: () => null }));
// NOTE: intentionally exhaustive — no city is resolved.
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: null } } }) }));
// NOTE: intentionally exhaustive — the AI prompt assist is opt-in and off here.
jest.mock('../../../src/hooks/useAiWritingAssist.ts', () => ({ useAiWritingAssist: () => ({ proposals: [], loading: false }) }));
// NOTE: intentionally exhaustive — no other flag is under test (AI writing off).
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, loading: false }) }));
// NOTE: intentionally exhaustive — the starters bar serves nothing here.
jest.mock('../../../src/platform/input-assistance/hooks/useInputAssistance.ts', () => ({ useInputAssistance: () => ({ suggestions: [], loading: false }) }));
// NOTE: intentionally exhaustive — the four members the screen imports from the input-assistance barrel.
jest.mock('../../../src/platform/input-assistance', () => ({
  CompassStarters: () => null,
  AiWritingAssist: () => null,
  startersFromSuggestions: () => [],
  COMPASS_FIELD_IDS: { compassPrompt: 'compass.prompt' },
}));

import AiChat from '../ai.tsx';
import { noteDiscoveryViewer, _resetDiscoveryViewerScopeForTests } from '../../../src/services/discoveryViewerScope.ts';

beforeEach(() => { _resetDiscoveryViewerScopeForTests(); jest.requireMock('../../../src/services/compass').postCompassAskStream.mockClear(); mockRab.enabled = false; mockPush.mockClear(); mockPrefill = 'Who could show me around Da Nang?'; });

describe('Compass — Find Buddy behind rent_buddy_enabled', () => {
  it('A1: flag off → the answer\'s other chips, no "Find Buddy"', async () => {
    await render(<AiChat />);
    expect(await screen.findByText('Open Map')).toBeTruthy();
    expect(screen.queryByText('Find Buddy')).toBeNull();
  });

  it('A2: flag on → "Find Buddy" is drawn and opens /(rent-a-buddy)', async () => {
    mockRab.enabled = true;
    await render(<AiChat />);
    await fireEvent.press(await screen.findByText('Find Buddy'));
    expect(mockPush).toHaveBeenCalledWith('/(rent-a-buddy)');
  });
});


describe('Compass composer', () => {
  it('shows the terminal reply, keeps the conversation on the next send and retries a broken stream in place', async () => {
    mockPrefill = undefined;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'http://test.local';
    process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'https://test.supabase.co';
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';
    const service = jest.requireActual('../../../src/services/compass') as typeof import('../../../src/services/compass');
    const { postCompassAskStream } = jest.requireMock('../../../src/services/compass');
    const originalImplementation = postCompassAskStream.getMockImplementation();
    postCompassAskStream.mockImplementation(service.postCompassAskStream);
    registerSensingZoneSource(() => 'u4pruy');
    const turns: Array<{ prompt: string; conversationId?: string; sensingZoneIds?: string[] }> = [];
    service._setTestAuthToken('test-token');
    service._setTestStreamFetch((async (url, init) => {
      expect(url).toBe('http://test.local/api/compass/ask');
      expect(init?.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer test-token' }));
      turns.push(JSON.parse(String(init?.body)));
      const answer = turns.length === 1 ? 'Start near the river.' : 'Return by tram.';
      const frame = turns.length === 2 ? 'data: {"delta":"unfinished"}\n\n' :
        `data: ${JSON.stringify({ done: true, conversationId: 'c-1', message: answer })}\r\n\r\n`;
      return {
        ok: true, headers: { get: () => 'text/event-stream' }, body: null,
        text: async () => frame,
      } as unknown as Response;
    }) as typeof fetch);
    try {
      await render(<AiChat />);
      const field = screen.getByPlaceholderText('Ask about a place or a plan…');
      await fireEvent.changeText(field, 'Where should I walk?');
      await fireEvent.press(screen.getByLabelText('Send message'));
      expect(await screen.findByText('Start near the river.')).toBeTruthy();
      await fireEvent.changeText(field, 'And how do I return?');
      await fireEvent.press(screen.getByLabelText('Include my approximate area in this Compass reply'));
      await fireEvent(field, 'submitEditing');
      await fireEvent.press(await screen.findByText('Retry'));
      expect(await screen.findByText('Return by tram.')).toBeTruthy();
      expect(screen.getAllByText('And how do I return?')).toHaveLength(1);
      expect(screen.queryByText('Retry')).toBeNull();
      expect(turns.map(({ sensingZoneIds }) => sensingZoneIds)).toEqual([undefined, ['u4pruy'], undefined]);
      expect(turns.map(({ prompt, conversationId }) => [prompt, conversationId])).toEqual([
        ['Where should I walk?', undefined], ['And how do I return?', 'c-1'], ['And how do I return?', 'c-1'],
      ]);
    } finally {
      registerSensingZoneSource(null);
      service._setTestAuthToken(null);
      service._setTestStreamFetch(undefined);
      postCompassAskStream.mockImplementation(originalImplementation);
    }
  });
});

describe('Compass repeated navigation and session ownership', () => {
  it('answers a second handoff on the mounted tab and permits a repeated question after consuming params', async () => {
    const { postCompassAskStream } = jest.requireMock('../../../src/services/compass');
    const view = await render(<AiChat />);
    expect(await screen.findByText('Open Map')).toBeTruthy();
    mockPrefill = undefined;
    await view.rerender(<AiChat />);
    mockPrefill = 'What about tomorrow?';
    await view.rerender(<AiChat />);
    await waitFor(() => expect(postCompassAskStream).toHaveBeenCalledTimes(2));
    mockPrefill = undefined;
    await view.rerender(<AiChat />);
    mockPrefill = 'What about tomorrow?';
    await view.rerender(<AiChat />);
    await waitFor(() => expect(postCompassAskStream).toHaveBeenCalledTimes(3));
    expect(postCompassAskStream.mock.calls.map((args: unknown[]) => args[0])).toEqual([
      'Who could show me around Da Nang?', 'What about tomorrow?', 'What about tomorrow?',
    ]);
  });

  it('queues the next navigation while a reply is pending', async () => {
    const { postCompassAskStream } = jest.requireMock('../../../src/services/compass');
    let finish!: (value: unknown) => void;
    postCompassAskStream.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = await render(<AiChat />);
    mockPrefill = 'A different video question';
    await view.rerender(<AiChat />);
    expect(postCompassAskStream).toHaveBeenCalledTimes(1);
    await act(() => finish({ ok: true, data: { message: 'First answer', conversationId: 'first', quickActions: [], pendingProposals: [] } }));
    await waitFor(() => expect(postCompassAskStream).toHaveBeenCalledTimes(2));
    expect(postCompassAskStream.mock.calls[1][1].conversationId).toBe('first');
  });

  it('clears the transcript and suppresses a prior account response without replaying its prompt', async () => {
    const { postCompassAskStream } = jest.requireMock('../../../src/services/compass');
    let finish!: (value: unknown) => void;
    postCompassAskStream.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<AiChat />);
    await act(() => noteDiscoveryViewer('u:second'));
    await act(() => finish({ ok: true, data: { message: 'Private previous answer', conversationId: 'old', quickActions: [], pendingProposals: [] } }));
    expect(screen.queryByText('Private previous answer')).toBeNull();
    expect(screen.queryByText('Who could show me around Da Nang?')).toBeNull();
    expect(postCompassAskStream).toHaveBeenCalledTimes(1);
  });
});

describe('Passport to Compass through the real screen, projection and question client', () => {
  const actor = '33333333-3333-4333-8333-333333333333';
  const subject = '11111111-1111-4111-8111-111111111111';
  const originalFetch = global.fetch;
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  const service = jest.requireActual('../../../src/services/compass') as typeof import('../../../src/services/compass');
  const { postCompassAskStream } = jest.requireMock('../../../src/services/compass');
  const originalAsk = postCompassAskStream.getMockImplementation();
  const token = jest.requireMock('../../../src/services/apiToken').freshToken;
  let allowed: boolean;
  let city: string;
  let fail: boolean;
  let reads: number;
  const asked: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    mockPrefill = undefined;
    mockPassportPlan = undefined;
    city = 'Lisbon';
    allowed = true;
    fail = false;
    reads = 0;
    asked.length = 0;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    setDiscoveryViewerFromSession(actor);
    seedObservedOwnerSession(actor, 'one');
    token.mockReset().mockResolvedValue(observedOwnerAccessToken(actor, 'one'));
    postCompassAskStream.mockImplementation(service.postCompassAskStream);
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/projection')) {
        reads++;
        return { ok: true, status: 200, json: async () => ({ projection: {
          userId: subject, identity: { userId: subject, name: 'Mai', handle: 'mai' }, viewerContext: 'following',
          capabilities: { actions: { can_make_plan: allowed } },
          sharedContext: { ownerId: subject, viewerId: actor, summaryLabel: 'Some overlap',
            facts: [{ key: 'both_in_city', label: 'Both in the same city', detail: city, magnitude: null }],
            compassHandoff: { eligible: true, city, overlapWindow: null, sharedIntents: [], reasons: [] } },
        } }) };
      }
      if (url !== 'https://api.test/api/compass/ask') throw new Error('Unexpected request');
      asked.push(JSON.parse(String(init.body)));
      if (fail) throw new Error('Interrupted');
      return { ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ message: 'Walk by the river.', conversationId: 'shared-only' }) };
    }) as unknown as typeof fetch;
    service._setTestStreamFetch(global.fetch);
  });

  afterEach(async () => {
    await cleanup();
    global.fetch = originalFetch;
    service._setTestStreamFetch(undefined);
    postCompassAskStream.mockImplementation(originalAsk);
    mockPassportPlan = undefined;
    disposeObservedOwnerSession();
    setDiscoveryViewerFromSession(null);
    if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  });

  async function choose() {
    const view = await render(<SharedContextScreen userId="@mai" otherName="Untrusted name" />);
    await fireEvent.press(await screen.findByText('See What You Could Do'));
    const route = mockPush.mock.calls[0][0];
    expect(route).toEqual({ pathname: '/(tabs)/ai', params: { passportPlan: expect.any(String) } });
    mockPassportPlan = route.params.passportPlan;
    await view.unmount();
  }

  it.each(['stream','buffered'])('checks again and sends the reviewed seed only once over %s', async mode => {
    await choose();
    if (mode === 'buffered') service._setTestStreamFetch(null);
    const ai = await render(<AiChat />);
    await screen.findByText('Walk by the river.');
    expect(reads).toBe(2);
    expect(asked).toHaveLength(1);
    expect(asked[0].prompt).toContain('Mai and I');
    expect(asked[0].prompt).toContain('Lisbon');
    expect(JSON.stringify(asked)).not.toMatch(/Untrusted|viewerId|ownerId|passportPlan|sessionId|11111111/);
    await ai.unmount();
    await render(<AiChat />);
    expect(asked).toHaveLength(1);
    expect(reads).toBe(2);
  });

  it.each(['withdrawal','changed city','new session'])('withholds the request after %s', async change => {
    await choose();
    if (change === 'withdrawal') allowed = false;
    if (change === 'changed city') city = 'Paris';
    if (change === 'new session') seedObservedOwnerSession(actor, 'replacement');
    const said = jest.mocked(AccessibilityInfo.announceForAccessibility).mockClear();
    await render(<AiChat />);
    const notice = await screen.findByText(/Open Passport again/);
    expect(said.mock.calls).toEqual([[notice.props.children]]); // and it is read out
    expect(asked).toHaveLength(0);
    expect(screen.queryByText(/Lisbon|Paris|Untrusted/)).toBeNull();
  });

  it.each(['stream','buffered'])('prevents a change of session during final %s token refresh', async mode => {
    await choose();
    if (mode === 'buffered') service._setTestStreamFetch(null);
    token.mockResolvedValueOnce(observedOwnerAccessToken(actor, 'one'))
      .mockResolvedValueOnce(observedOwnerAccessToken(actor, 'replacement'));
    await render(<AiChat />);
    await screen.findByText('Retry');
    expect(asked).toHaveLength(0);
  });

  it.each(['during', 'after'])('retires the Passport reply and conversation when unfollowed %s a request', async when => {
    await choose();
    const { bumpSocialVersion } = require('../../../src/hooks/useSocialVersion.ts');
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const fetcher = global.fetch;
    service._setTestStreamFetch(async (url, init) => {
      const response = await fetcher(url, init);
      if (when === 'during') await wait;
      return response;
    });
    await render(<AiChat />);
    await screen.findByText('Make a plan from Passport');
    if (when === 'after') await screen.findByText('Walk by the river.');
    await act(async () => { bumpSocialVersion(); });
    await act(async () => { finish(); });
    expect(screen.queryByText('Walk by the river.')).toBeNull();
    expect(screen.queryByText('Make a plan from Passport')).toBeNull();
    const field = screen.getByPlaceholderText('Ask about a place or a plan…');
    await fireEvent.changeText(field, 'Where can I have lunch?');
    await fireEvent.press(screen.getByLabelText('Send message'));
    await screen.findByText('Walk by the river.');
    expect(asked).toHaveLength(2);
    expect(asked[1].conversationId).toBeUndefined();
  });

  it('rechecks withdrawal before retrying a failed question', async () => {
    await choose();
    fail = true;
    await render(<AiChat />);
    const retry = await screen.findByText('Retry');
    allowed = false;
    fail = false;
    await fireEvent.press(retry);
    await screen.findByText(/Open Passport again/);
    expect(asked).toHaveLength(1);
    expect(reads).toBe(3);
    expect(screen.queryByText(/Lisbon/)).toBeNull();
  });
});
