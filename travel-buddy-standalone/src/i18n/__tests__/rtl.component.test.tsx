/**
 * The pieces that every screen is made of, in Arabic. The same pieces in English have tests of their own, so a piece that
 * starts to mirror there fails in those.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { inLanguage } from '../testing/inLanguage.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the real SessionContext starts auth work.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer' }) }));
// NOTE: intentionally exhaustive — these three navigate, sign URLs or decode media.
jest.mock('../../components/interaction/UserIdentityLink.tsx', () => ({ UserIdentityLink: ({ children }: { children: unknown }) => children }));
// NOTE: as above
jest.mock('../../components/ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null }));
// NOTE: as above
jest.mock('../../features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: () => null }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn() },
  useFocusEffect: (run: () => void) => { require('react').useEffect(run, []); }, // eslint-disable-line react-hooks/exhaustive-deps
}));
// NOTE: intentionally exhaustive — the library's own mock, with the one hook that it lacks.
jest.mock('react-native-reanimated', () => ({ ...require('react-native-reanimated/mock'), useReducedMotion: () => false }));

const flat = (style: unknown) => (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;

describe('in English', () => {
  inLanguage('en');
  const icons = require('../../components/icons/directional.tsx') as Record<string, unknown>;
  const lucide = require('lucide-react-native') as Record<string, unknown>;

  it('a direction icon is the lucide icon itself', () => {
    const names = Object.keys(icons).filter((name) => /^[A-Z][a-z]/.test(name));
    expect(names).toContain('ArrowLeft');
    for (const name of names) expect({ [name]: icons[name] === lucide[name] }).toEqual({ [name]: true });
  });
});

describe('in Arabic', () => {
  const { render, screen, fireEvent, act } = inLanguage('ar');
  const reactNative = require('react-native') as typeof import('react-native') & { unstable_TextAncestorContext: React.Context<boolean> };
  const { AppHeader } = require('../../components/ui/AppHeader.tsx') as typeof import('../../components/ui/AppHeader.tsx');
  const { SettingsRow } = require('../../components/settings/SettingsUI.tsx') as typeof import('../../components/settings/SettingsUI.tsx');
  const { StoryViewer } = require('../../components/StoryViewer.tsx') as typeof import('../../components/StoryViewer.tsx');
  const { MediaStampOverlay } = require('../../components/StampOverlayBadge.tsx') as typeof import('../../components/StampOverlayBadge.tsx');
  const { PulseLiveCarousel } = require('../../components/PulseLiveCarousel.tsx') as typeof import('../../components/PulseLiveCarousel.tsx');

  it('the arrow back points right, and the arrow of a settings row left', async () => {
    await render(<AppHeader variant="detail" title="Trip" onBack={() => {}} />);
    expect(screen.getByTestId('icon-ChevronRight')).toBeTruthy();
    await render(<SettingsRow title="Privacy" onPress={() => {}} />);
    expect(screen.getByTestId('icon-ChevronLeft')).toBeTruthy();
  });

  it('a stamp stays on the spot of the photo it was put on: "left" is the left in a box that runs left to right', async () => {
    const placed = { stampDefinitionId: 's', artworkUrl: 'https://x/a.png', label: 'Hanoi', x: 0.2, y: 0.5, scale: 0.3, rotation: 0, style: 'white' };
    await render(<reactNative.View testID="photo"><MediaStampOverlay raw={placed} /></reactNative.View>);
    const frame = () => (screen.getByTestId('photo').children[0] as ReturnType<typeof screen.getByTestId>);
    await fireEvent(frame(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 100 } } });
    expect(flat(frame().props.style).direction).toBe('ltr');
    const stamp = frame().children[0] as ReturnType<typeof frame>;
    expect(flat(stamp.props.style).left).toBe(200 * 0.2 - (200 * 0.3) / 2);
  });

  it('the name on the sign-in page stands in the middle: the space behind its last letter is taken off at the right', async () => {
    const { PortavaWordmark } = require('../../components/brand/PortavaLogo.tsx') as typeof import('../../components/brand/PortavaLogo.tsx');
    await render(<reactNative.View testID="logo"><PortavaWordmark size="lg" /></reactNative.View>);
    const box = screen.getByTestId('logo').children[0] as ReturnType<typeof screen.getByTestId>;
    expect(flat(box.props.style).direction).toBe('ltr');
    const name = flat(screen.getByText('RUMAZI').props.style);
    expect(name.marginRight).toBe(-(name.letterSpacing as number));
  });

  it('a tap on the left half of a story goes on, and one on the right half goes back', async () => {
    jest.useFakeTimers();
    const story = (id: string) => ({
      id, owner_id: 'owner', media_url: `https://x/${id}.jpg`, media_type: 'image/jpeg', caption: id, visibility: 'public', close_friends_only: false,
      trip_id: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', hide_viewer_list: false, created_at: '2026-09-29T00:00:00Z',
    });
    const feedUser = { userId: 'owner', handle: 'olive', name: 'Olive', avatarUrl: null, stories: ['one', 'two', 'three'].map(story), hasUnviewed: true };
    await render(<StoryViewer visible feedUser={feedUser as never} onClose={() => {}} />);
    const media = screen.getByTestId('story-media', { includeHiddenElements: true });
    await fireEvent(media, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } });
    const tap = (pageX: number) => fireEvent.press(media, { nativeEvent: { pageX, locationX: pageX } });
    await tap(40); expect(screen.getByText('two')).toBeTruthy();
    await tap(40); expect(screen.getByText('three')).toBeTruthy();
    await tap(360); expect(screen.getByText('two')).toBeTruthy();
    jest.useRealTimers();
  });

  it('a swipe to the right brings the next live event, and one to the left the one before', async () => {
    let release: (event: unknown, gesture: { dx: number }) => void = () => {};
    const create = jest.spyOn(reactNative.PanResponder, 'create').mockImplementation((config) => {
      release = config.onPanResponderRelease as never;
      return { panHandlers: {} } as never;
    });
    const now = Date.parse('2026-07-18T10:00:00Z');
    const events = ['First', 'Second', 'Third'].map((title) => ({ id: title, title, city: 'Hue', category: 'music', startAt: new Date(now - 60_000).toISOString() }));
    await render(<PulseLiveCarousel events={events as never} now={now} />);
    expect(screen.getByText('First')).toBeTruthy();
    await act(async () => release({}, { dx: 90 })); expect(screen.getByText('Second')).toBeTruthy();
    await act(async () => release({}, { dx: -90 })); expect(screen.getByText('First')).toBeTruthy();
    create.mockRestore();
  });

  it('text on an iPhone lines up where reading starts, unless it says otherwise', async () => {
    require('../readingAlignment.ts');
    const { Text, TextInput, unstable_TextAncestorContext: InsideText } = reactNative;
    await render(<>
      <Text testID="plain">a</Text><Text testID="centred" style={{ textAlign: 'center' }}>b</Text>
      <InsideText.Provider value><Text testID="inside">c</Text></InsideText.Provider>
      <TextInput testID="field" /><TextInput testID="captions" style={{ textAlign: 'left' }} />
    </>);
    const align = (id: string) => flat(screen.getByTestId(id).props.style).textAlign;
    // React Native reads "left" on a text as the side where reading starts; in a field it is the left.
    expect(['plain', 'centred', 'inside', 'field', 'captions'].map(align)).toEqual(['left', 'center', undefined, 'right', 'left']);
  });
});
