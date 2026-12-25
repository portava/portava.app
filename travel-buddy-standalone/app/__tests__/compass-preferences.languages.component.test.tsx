/**
 * Compass preferences in the other languages. Every word of ours is in the reader's language; what is saved is the same
 * code as in English; and a hashtag, a style of one's own and the names of the languages stay as they were written.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

const PREFS = {
  interests: ['food'], travel_styles: ['solo', 'surfer'], hidden_categories: ['nightlife'], muted_hashtags: ['pho_co'],
  safety_preference: 'standard', location_privacy_mode: 'city_only', visibility_sub_controls: {}, notification_preferences: {},
};
const mockSend = jest.fn(async (_patch: object) => true);
const mockRead: { prefs: object | null } = { prefs: null };
// NOTE: intentionally exhaustive; what is stored is the input here, and what a tap sends is the output.
jest.mock('../../src/hooks/compass/useCompassPreferences', () => ({
  useCompassPreferences: () => ({ prefs: mockRead.prefs, loading: false, saving: false, update: mockSend, reload: () => {}, refresh: () => {} }),
}));
const mockSense = jest.fn();
const mockPatch = jest.fn(async (_patch: object) => ({ ok: true }));
jest.mock('../../src/services/compass', () => ({
  ...jest.requireActual('../../src/services/compass'), fetchCompassSenseSettings: () => mockSense(), patchCompassPreferences: (patch: object) => mockPatch(patch),
}));
jest.mock('../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../src/services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));
jest.mock('../../src/context/SessionContext', () => ({ ...jest.requireActual('../../src/context/SessionContext'), useSession: () => ({ userId: 'me', configured: true, isAuthed: true }) }));
// NOTE: intentionally exhaustive; on, so that its section is read as well.
jest.mock('../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined }));
// NOTE: intentionally exhaustive; inset hooks have no native side under jest.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentionally exhaustive; the nudges panel has a test of its own.
jest.mock('../../src/features/live/SenseNudgesPanel', () => ({ SenseNudgesPanel: () => null }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn() }));

/** Without the invisible marks that keep a name in its own direction. */
const plain = (text: string) => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '');

beforeEach(() => { jest.clearAllMocks(); mockRead.prefs = PREFS; mockSense.mockResolvedValue({ ok: true, compassEnabled: true, data: { presenceLevel: 'active', categories: {} } }); });

const load = () => ({
  Page: (require('../compass-preferences') as typeof import('../compass-preferences')).default,
  ...require('../../src/components/compass/HideCardMenu.tsx') as typeof import('../../src/components/compass/HideCardMenu.tsx'),
  ...require('../../src/components/compass/HiddenChoiceToast.tsx') as typeof import('../../src/components/compass/HiddenChoiceToast.tsx'),
  ...require('../../src/i18n/index.ts') as typeof import('../../src/i18n/index.ts'),
});

describe.each(['vi', 'ar', 'ko', 'zh', 'es', 'pt', 'fr', 'ja', 'th'] as const)('the page in %s', (locale) => {
  const app = inLanguage(locale, load);

  it('has no English left, whether it could be read or not', async () => {
    const { Page, tr, render, screen, fireEvent, englishOnScreen } = app();
    const english = () => englishOnScreen('compassSettings', 'compass', 'settings', 'profile').filter((text) => text !== 'English'); // the language names itself
    await render(<Page />);
    await fireEvent.press(screen.getByRole('button', { name: tr('compassSettings.whereShown') }));
    await screen.findByText(tr('compassSettings.nudgeCategories'));
    expect(english()).toEqual([]);

    mockRead.prefs = { ...PREFS, hidden_categories: [], muted_hashtags: [] };
    mockSense.mockResolvedValue({ ok: false });
    await screen.unmount();
    await render(<Page />);
    await screen.findByTestId('sense-settings-failed');
    expect(english()).toEqual([]);

    mockRead.prefs = null;
    await screen.unmount();
    await render(<Page />);
    expect(english()).toEqual([]);
  });

  it('names the cheap price level, not a sum of money, and "verified only" as the card that asks for it first', async () => {
    const { Page, tr, codeLabel, render, screen } = app();
    await render(<Page />);
    for (const level of [tr('compassSettings.budgetLow'), tr('profile.midRange'), tr('profile.luxury')]) expect(screen.getAllByRole('button', { name: level }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: codeLabel('budget') })).toBeNull();
    expect(screen.getByLabelText(tr('compass.verifiedUsersOnly'))).toBeTruthy();
  });

  it('nor has the menu of a card, and what it says afterwards', async () => {
    const { HideCardMenu, HiddenChoiceToast, tr, codeText, titleThen, render, screen, fireEvent, englishOnScreen } = app();
    await render(<><HideCardMenu card={{ category: 'nightlife', topics: ['pho', 'pasta'] }} /><HiddenChoiceToast /></>);
    await fireEvent.press(screen.getByRole('button'));
    expect(englishOnScreen('compass')).toEqual([]);
    await fireEvent.press(screen.getByText(tr('compass.muteATopicMore')));
    expect(englishOnScreen('compass')).toEqual([]);
    mockPatch.mockResolvedValueOnce({ ok: false });
    await fireEvent.press(screen.getByText(/#pho/));
    await screen.findByText(tr('compass.couldNotMuteTopic', { topic: '#pho' }));
    expect(englishOnScreen('compass')).toEqual([]);
    await fireEvent.press(screen.getByRole('button'));
    await fireEvent.press(screen.getByText(tr('compass.hideThisCategory', { category: codeText('nightlife') })));
    await screen.findByRole('button', { name: titleThen(tr('common.undo'), tr('compass.choiceHidden', { category: codeText('nightlife') })) });
    expect(englishOnScreen('compass')).toEqual([]);
  });
});

const SAYS = { vi: { art: 'Nghệ thuật', nightlife: 'Cuộc sống về đêm' }, ar: { art: 'الفن', nightlife: 'الحياة الليلية' } };

describe.each(['vi', 'ar'] as const)('a tap in %s', (locale) => {
  const says = SAYS[locale];
  const app = inLanguage(locale, load);

  it('saves the code and not the word', async () => {
    const { Page, tr, render, screen, fireEvent } = app();
    await render(<Page />);
    const tap = (name: string) => { const chips = screen.getAllByRole('button', { name }); return fireEvent.press(chips[chips.length - 1]!); };
    await tap(says.art);
    await tap(says.nightlife); // the hidden category; the interest of that name stands above it
    await tap('Deutsch');
    await tap(tr('compassSettings.noClubs'));
    await tap(tr('compassSettings.safetyVerySafe'));
    await tap(tr('common.private'));
    await tap('pho co'); // hashtags and styles of one's own are nobody's to translate
    await tap('Surfer');
    expect(mockSend.mock.calls.map(([patch]) => patch)).toEqual([
      { list_changes: { interests: { add: ['art'] } } }, { list_changes: { hidden_categories: { remove: ['nightlife'] } } },
      { list_changes: { preferred_languages: { add: ['de'] } } }, { list_changes: { avoid_styles: { add: ['clubs'] } } },
      { safety_preference: 'very_safe' }, { location_privacy_mode: 'private' },
      { list_changes: { muted_hashtags: { remove: ['pho_co'] } } }, { list_changes: { travel_styles: { remove: ['surfer'] } } },
    ]);
  });

  it('hides a category by its code, and says its name', async () => {
    const { HideCardMenu, HiddenChoiceToast, tr, render, screen, fireEvent, waitFor } = app();
    await render(<><HideCardMenu card={{ category: 'Nightlife', topics: ['food', 'pasta'] }} /><HiddenChoiceToast /></>);
    await fireEvent.press(screen.getByRole('button'));
    await fireEvent.press(screen.getByText(tr('compass.muteATopicMore')));
    expect(screen.getByText(/#food/)).toBeTruthy(); // the hashtag, not the word for food
    await screen.unmount();

    await render(<><HideCardMenu card={{ category: 'Nightlife', topics: ['food'] }} /><HiddenChoiceToast /></>);
    await fireEvent.press(screen.getByRole('button'));
    await fireEvent.press(screen.getByText(plain(tr('compass.hideThisCategory', { category: says.nightlife })), { normalizer: plain }));
    await waitFor(() => expect(mockPatch.mock.calls).toEqual([[{ list_changes: { hidden_categories: { add: ['nightlife'] } } }]]));
    expect(screen.getByText(plain(tr('compass.choiceHidden', { category: says.nightlife })), { normalizer: plain })).toBeTruthy();
  });
});
