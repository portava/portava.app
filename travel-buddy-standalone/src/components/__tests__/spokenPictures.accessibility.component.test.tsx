/**
 * A picture or a drawing with a name is spoken by VoiceOver only when it is `accessible`. A badge, a stamp and the still
 * of a video are drawn by themselves and in cards that are one button. There, on Android, `accessible` would make a
 * second stop of them, and TalkBack finds a name without it. So they are `accessible` on iOS only.
 */
import React from 'react';
import { Platform } from 'react-native';
import { render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — the shared picture stub leaves out `accessible`, which is what is asked here.
jest.mock('expo-image', () => { const { View } = jest.requireActual('react-native'); return { Image: (props: object) => <View {...props} /> }; });

import { OfficialBadge } from '../OfficialBadge.tsx';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { VideoThumbnail } from '../ui/VideoThumbnail.tsx';
import { UniversalStampArtwork } from '../stamps/UniversalStampArtwork.tsx';
import { PortavaShareIcon } from '../icons/PortavaShareIcon.tsx';

const system = Platform.OS;
afterEach(() => { Platform.OS = system; });

const stamp = { id: 's', label: 'Porto', kind: 'city', earnedAt: '2031-01-01T00:00:00Z' } as const;
it.each([
  ['Rumazi Official', <OfficialBadge key="a" />],
  ['Verified traveler', <VerifiedStamp key="b" />],
  ['Cover video', <VideoThumbnail key="c" posterUri={null} accessibilityLabel="Cover video" />],
  [/^Porto — /, <UniversalStampArtwork key="d" stamp={stamp} activeArtworkUrl="https://example.com/a.png" size={40} />],
])('%s: an element of its own on iOS, and none on Android', async (name, picture) => {
  for (const [os, own] of [['ios', true], ['android', false]] as const) {
    Platform.OS = os;
    const view = await render(picture);
    expect(screen.getByLabelText(name).props.accessible).toBe(own);
    await view.unmount();
  }
});

it('the share sign is spoken where it has a name, and is an ornament where its button has one', async () => {
  await render(<><PortavaShareIcon accessibilityLabel="Share" testID="named" /><PortavaShareIcon testID="ornament" /></>);
  expect(screen.getByTestId('named').props.accessible).toBe(true);
  expect(screen.getByTestId('ornament', { includeHiddenElements: true }).props.accessible).toBeFalsy();
});
