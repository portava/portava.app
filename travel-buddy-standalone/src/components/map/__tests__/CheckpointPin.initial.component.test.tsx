/** The letter that stands for a member of the trip on the map. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { MemberPresenceMarker } from '../CheckpointPin.tsx';
import type { LocateMemberState } from '../../../features/map/presence/locateFriends.ts';

it.each([['ana', 'A'], ['เสาวลักษณ์', 'ส'], ['김민준', '김']])('is for %s the one that the name begins with', async (displayName, letter) => {
  const member = { memberId: 'm', displayName, avatarUrl: null, identityVisible: true, degraded: false, resolved: { privacyClass: 'approximate', freshness: 'live' } } as unknown as LocateMemberState;
  await render(<MemberPresenceMarker member={member} />);
  expect(screen.getByText(letter)).toBeTruthy();
});
