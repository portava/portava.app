/**
 * "Use delayed posting by default" in the composers that would show a place at once.
 *
 * On, or not readable: the media sheet starts with "After I leave", and a Highlight, which cannot wait, goes out
 * without its place and says so. Only a tap on "now" sends a place at once. Off is what it was.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { HighlightComposer } from '../HighlightComposer.tsx';
import { MediaContributionScreen } from '../../features/media/screens/MediaContributionScreen.tsx';
import { fetchCompassPreferences } from '../../services/compass.ts';
import { createHighlight } from '../../services/highlights.ts';
import { createPost } from '../../services/posts.ts';

const mockOwner = { ownerId: 'me', sessionId: 'session', isCurrent: () => true, invalidate: jest.fn() };
let mockPick: ((asset: unknown) => void) | undefined, mockPlace: { onSelect: (place: unknown) => void } | undefined;
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me' }) }));
jest.mock('../../hooks/usePrivateSurfaceKey.ts', () => ({ ...jest.requireActual('../../hooks/usePrivateSurfaceKey.ts'), usePrivateSurfaceKey: () => 'me:session' }));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner }));
jest.mock('../../services/compass.ts', () => ({ ...jest.requireActual('../../services/compass.ts'), fetchCompassPreferences: jest.fn() }));
jest.mock('../../services/media.ts', () => ({ ...jest.requireActual('../../services/media.ts'), uploadMedia: jest.fn(async () => ({ ok: true, url: 'post-media/me/1.jpg', mediaType: 'image' })) }));
jest.mock('../../services/highlights.ts', () => ({ ...jest.requireActual('../../services/highlights.ts'), createHighlight: jest.fn(async () => ({ ok: true, data: { id: 'h1' } })) }));
jest.mock('../../services/posts.ts', () => ({ ...jest.requireActual('../../services/posts.ts'), createPost: jest.fn(async () => ({ ok: true, data: { id: 'p1', postStatus: 'published' } })) }));
jest.mock('../../services/places.ts', () => ({ ...jest.requireActual('../../services/places.ts'), getCanonicalPlace: jest.fn(async () => ({ id: 'place-1', name: 'Blue Cup', city: 'Lisbon', countryCode: 'PT', coordinates: { lat: 38.71, lng: -9.14 } })) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stubs. The picker, the filter editor and the place search are native or read the network.
jest.mock('../ui/MediaPickerButton.tsx', () => ({ MediaPickerButton: ({ composer }: any) => { mockPick = composer.onPickResult; return null; } }));
jest.mock('../../features/highlights/HighlightLifetimePicker.tsx', () => ({ HighlightLifetimePicker: () => null }));
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (p: any) => { mockPlace = p; return null; } }));

const read = fetchCompassPreferences as jest.Mock;
const answers = {
  on: { ok: true, data: { delayed_post_default: true } }, off: { ok: true, data: { delayed_post_default: false } }, unread: { ok: false, error: 'http_503' },
};
beforeEach(() => { jest.clearAllMocks(); });

describe('a Highlight', () => {
  async function compose() {
    await render(<HighlightComposer visible onClose={jest.fn()} />);
    await act(async () => mockPick!({ uri: 'file:///1.mov', type: 'video', mimeType: 'video/quicktime', duration: 5000, fileSize: 100 }));
    await act(async () => mockPlace!.onSelect({ source: 'gps', lat: 38.71, lng: -9.14, name: 'Blue Cup', city: 'Lisbon', country: 'Portugal' }));
  }
  const share = async () => {
    await fireEvent.press(screen.getByText('Share Highlight'));
    await waitFor(() => expect(createHighlight).toHaveBeenCalledTimes(1));
    return jest.mocked(createHighlight).mock.calls[0]![0];
  };

  it.each([['on', /cannot wait, so it is shared without the place/], ['unread', /could not be read, so this is shared without the place/]] as const)(
    'goes out without its place when the setting is %s, and says so', async (setting, words) => {
      read.mockResolvedValue(answers[setting]);
      await compose();
      expect(screen.getByText(words)).toBeTruthy();
      const sent = await share();
      expect([sent.locationName, sent.locationCity, sent.locationCountry, sent.showPlaceNow]).toEqual([null, null, null, undefined]);
    });

  it('shows the place when the person switches it on for this one', async () => {
    read.mockResolvedValue(answers.on);
    await compose();
    await fireEvent(screen.getByRole('switch', { name: 'Show the place now' }), 'valueChange', true);
    expect(await share()).toMatchObject({ locationName: 'Blue Cup', locationCity: 'Lisbon', showPlaceNow: true });
  });

  it('is what it was when the setting is off', async () => {
    read.mockResolvedValue(answers.off);
    await compose();
    expect(screen.queryByRole('switch', { name: 'Show the place now' })).toBeNull();
    expect(await share()).toMatchObject({ locationName: 'Blue Cup', locationCity: 'Lisbon' });
  });
});

describe('the media sheet of a place', () => {
  const pick = jest.fn(async () => ({ uri: 'file:///v.jpg', mimeType: 'image/jpeg', type: 'image' }));
  const chosen = (key: string) => screen.getByTestId(`media-contribution-precision-${key}`).props.accessibilityState.selected;
  async function open() {
    await render(<MediaContributionScreen placeId="place-1" pickMedia={pick} />);
    await screen.findByText('Add your view of Blue Cup');
    await fireEvent.press(screen.getByTestId('media-contribution-pick'));
  }
  const share = async () => {
    await fireEvent.press(screen.getByTestId('media-contribution-submit'));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    return jest.mocked(createPost).mock.calls[0]![0];
  };

  it.each(['on', 'unread'] as const)('starts with "After I leave" when the setting is %s', async (setting) => {
    read.mockResolvedValue(answers[setting]);
    await open();
    expect([chosen('after_i_leave'), chosen('venue')]).toEqual([true, false]);
    const sent = await share();
    expect([sent.locationPrivacyMode, sent.showPlaceNow]).toEqual(['delayed_until_exit', undefined]);
  });

  it('a tap on "Show the place" is a choice for this one', async () => {
    read.mockResolvedValue(answers.on);
    await open();
    await fireEvent.press(screen.getByTestId('media-contribution-precision-venue'));
    expect(await share()).toMatchObject({ locationPrivacyMode: 'none', showPlaceNow: true });
  });

  it('starts as it did when the setting is off, and does not call that a choice', async () => {
    read.mockResolvedValue(answers.off);
    await open();
    await waitFor(() => expect(chosen('venue')).toBe(true));
    const sent = await share();
    expect([sent.locationPrivacyMode, sent.showPlaceNow]).toEqual(['none', undefined]);
  });
});
