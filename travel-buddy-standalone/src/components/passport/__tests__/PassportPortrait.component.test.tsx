/** The photograph of a passport: the initials when it cannot be loaded, and no "Retry" under the stamp and the camera. */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { PassportPortrait } from '../PassportPortrait.tsx';
import type { PublicProfile } from '../../../types/models.ts';

const mockPicture = jest.fn();
// The image primitive has tests of its own. Here it matters what it is asked for, and what is done with its answer.
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({
  ...jest.requireActual('../../ui/DisplayMediaImage.tsx'),
  DisplayMediaImage: (props: { uri: string | null; fallback: React.ReactNode }) => { mockPicture(props); return props.uri ? null : props.fallback; },
}));

const asked = () => mockPicture.mock.calls.at(-1)![0] as { uri: string | null; thumbnailWidth?: number; onError: () => void };
const portrait = (avatarUrl: string | null) => (
  <PassportPortrait profile={{ id: 'p1', displayName: 'Maya Chen', avatarUrl } as PublicProfile} width={130} height={164} hasActive={false} allViewed={false} ringLabel="" />
);

it('asks for a picture of about its own size', async () => {
  await render(portrait('avatars/maya.jpg'));
  expect(asked().uri).toBe('avatars/maya.jpg');
  expect(asked().thumbnailWidth).toBeLessThan(600);
});

it('shows the initials once the picture has failed, and tries another picture afresh', async () => {
  const view = await render(portrait('avatars/maya.jpg'));
  expect(screen.queryByText('MC')).toBeNull();
  await act(async () => { asked().onError(); });
  // Without an address the primitive draws the fallback alone, and offers no "Retry".
  expect(asked().uri).toBeNull();
  expect(screen.getByText('MC')).toBeTruthy();
  await view.rerender(portrait('avatars/maya-2.jpg'));
  expect(asked().uri).toBe('avatars/maya-2.jpg');
});

it('never hands an outside host to an image loader', async () => {
  await render(portrait('https://elsewhere.example/me.jpg'));
  expect(asked().uri).toBeNull();
  expect(screen.getByText('MC')).toBeTruthy();
});
