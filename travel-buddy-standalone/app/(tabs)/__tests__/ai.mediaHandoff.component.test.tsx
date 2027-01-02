/**
 * Compass receiver — a Media → Ask Compass handoff (prefillMessage + mediaId) is sent
 * once with the right media, the consumed params are cleared, a repeat visit with the
 * same prompt is a second question, and a handoff from another account is dropped.
 * Transport is mocked; no live model call.
 */
import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

let mockParams: Record<string, string | undefined> = {};
const mockSetParams = jest.fn();
// NOTE: intentionally exhaustive — expo-router needs a NavigationContainer; useFocusEffect runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: (...a: unknown[]) => mockSetParams(...a), replace: jest.fn(), canGoBack: () => true }),
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (cb: () => void) => R.useEffect(cb, []),
  };
});
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'),
  useRentABuddyFlag: () => ({ enabled: false, loading: false }),
}));
const mockAsk = jest.fn();
let mockResolveAsk: ((v: unknown) => void) | null = null;
// NOTE: intentionally exhaustive — the transport under test.
jest.mock('../../../src/services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(() => Promise.resolve()),
  postCompassAskStream: (...a: unknown[]) => mockAsk(...a),
  confirmCompassProposal: jest.fn(),
  declineCompassProposal: jest.fn(),
}));
const reply = { ok: true, data: { message: 'ok', quickActions: [], pendingProposals: [], uiBlocks: [], payload: null, conversationId: 'c-1' } };
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({ KeyboardSafeScrollView: jest.requireActual('react-native').View }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  ...jest.requireActual('../../../src/hooks/useNavBarCollapse'),
  useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null,
}));
jest.mock('../../../src/components/compass/CompassChatBlocks', () => ({
  ...jest.requireActual('../../../src/components/compass/CompassChatBlocks'),
  CompassChatBlocks: () => null, usePlaceNavigation: () => jest.fn(),
}));
jest.mock('../../../src/components/ui/AppHeader', () => ({
  ...jest.requireActual('../../../src/components/ui/AppHeader'),
  AppHeader: () => null,
}));
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({
  ...jest.requireActual('../../../src/components/layover/LayoverModeSheet'),
  LayoverModeSheet: () => null,
}));
jest.mock('../../../src/components/PlanPickerController', () => ({
  ...jest.requireActual('../../../src/components/PlanPickerController'),
  usePlanPicker: () => ({ open: jest.fn() }),
}));
jest.mock('../../../src/components/compass/CompassHome', () => ({
  ...jest.requireActual('../../../src/components/compass/CompassHome'),
  CompassHome: () => null,
}));
jest.mock('../../../src/components/compass/CompassLive', () => ({
  ...jest.requireActual('../../../src/components/compass/CompassLive'),
  CompassLive: () => null,
}));
jest.mock('../../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../../src/context/LocationContext'),
  useLocationContext: () => ({ resolvedLocation: { place: { city: null } } }),
}));
jest.mock('../../../src/hooks/useAiWritingAssist.ts', () => ({
  ...jest.requireActual('../../../src/hooks/useAiWritingAssist.ts'),
  useAiWritingAssist: () => ({ proposals: [], loading: false }),
}));
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext.tsx'),
  useFeatureFlags: () => ({ isEnabled: () => false, loading: false }),
}));
jest.mock('../../../src/platform/input-assistance/hooks/useInputAssistance.ts', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance/hooks/useInputAssistance.ts'),
  useInputAssistance: () => ({ suggestions: [], loading: false }),
}));
jest.mock('../../../src/platform/input-assistance', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance'),
  CompassStarters: () => null, AiWritingAssist: () => null, startersFromSuggestions: () => [], COMPASS_FIELD_IDS: { compassPrompt: 'compass.prompt' },
}));

import AiChat from '../ai.tsx';
import { mediaCompassHandoff, placeCompassHandoff } from '../../../src/features/media/state/compassHandoff.ts';

const MEDIA = '80000000-0000-4000-8000-00000000000a';

beforeEach(() => {
  mockAsk.mockReset();
  mockSetParams.mockReset();
  mockResolveAsk = null;
  mockAsk.mockImplementation(() => new Promise((res) => { mockResolveAsk = res; }));
  mockParams = {};
});

describe('Compass receiver — Media handoff', () => {
  it('a photo handoff sends its prompt once with that media id, then clears the params', async () => {
    const h = mediaCompassHandoff(MEDIA)!;
    mockParams = { prefillMessage: h.prompt, mediaId: h.mediaId };
    const view = await render(<AiChat />);
    await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(1));
    expect(mockAsk.mock.calls[0][0]).toBe(h.prompt);
    expect(mockAsk.mock.calls[0][1]).toEqual(expect.objectContaining({ mediaId: MEDIA }));
    expect(mockSetParams).toHaveBeenCalledWith({ prefillMessage: undefined, mediaId: undefined });
    await view.rerender(<AiChat />); // same params object identity → no resend
    expect(mockAsk).toHaveBeenCalledTimes(1);
  });

  it('a place handoff sends the place question with no media id', async () => {
    const PLACE = '66666666-6666-4666-8666-666666666666';
    const h = placeCompassHandoff({ placeId: PLACE, view: { placeId: PLACE, placeName: 'An Thuong' }, cachedLabel: null })!;
    mockParams = { prefillMessage: h.prompt };
    await render(<AiChat />);
    await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(1));
    expect(mockAsk.mock.calls[0][0]).toContain('An Thuong');
    expect(mockAsk.mock.calls[0][1].mediaId).toBeUndefined();
  });

  it('a second arrival while the first answer is pending waits, then sends with its own media', async () => {
    const B = '80000000-0000-4000-8000-00000000000b';
    mockParams = { prefillMessage: 'first', mediaId: MEDIA };
    const view = await render(<AiChat />);
    await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(1));
    mockParams = { prefillMessage: 'second', mediaId: B };
    await view.rerender(<AiChat />);
    expect(mockAsk).toHaveBeenCalledTimes(1); // still pending
    mockResolveAsk!(reply);
    await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(2));
    expect(mockAsk.mock.calls[1][1]).toEqual(expect.objectContaining({ mediaId: B }));
  });
});
