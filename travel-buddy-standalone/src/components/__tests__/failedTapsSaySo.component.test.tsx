/** A tap whose change the server refused goes back, and says so: a mark that only flips back looks like a missed tap. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TravelerRow } from '../TravelerRow.tsx';
import { PrivateEventCard } from '../privacy/PrivateEventCard.tsx';
import { StampAdmireBlock } from '../stamps/StampAdmireBlock.tsx';
import { requestToJoinEvent } from '../../services/events.ts';
import { followUser } from '../../services/follows.ts';
import { admireStamp, getAdmirers } from '../../services/stampAdmire.ts';
import type { TravelerSearchResult } from '../../services/follows.ts';

jest.mock('../../services/follows.ts', () => ({ ...jest.requireActual('../../services/follows.ts'), followUser: jest.fn(), unfollowUser: jest.fn() }));
jest.mock('../../services/events', () => ({ ...jest.requireActual('../../services/events'), requestToJoinEvent: jest.fn() }));
jest.mock('../../services/stampAdmire.ts', () => ({ ...jest.requireActual('../../services/stampAdmire.ts'), getAdmirers: jest.fn(), admireStamp: jest.fn(), unadmireStamp: jest.fn() }));
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ ...jest.requireActual('../../hooks/useHighlightRingState.ts'), useHighlightRingState: () => null }));
jest.mock('../HighlightViewer.tsx', () => ({ ...jest.requireActual('../HighlightViewer.tsx'), HighlightViewer: () => null }));
jest.mock('../SaveButton.tsx', () => ({ ...jest.requireActual('../SaveButton.tsx'), SaveButton: () => null }));
jest.mock('../stamps/StampAdmirersSheet.tsx', () => ({ ...jest.requireActual('../stamps/StampAdmirersSheet.tsx'), StampAdmirersSheet: () => null }));
jest.mock('../interaction/UserOverflowMenu.tsx', () => ({ ...jest.requireActual('../interaction/UserOverflowMenu.tsx'), UserOverflowMenu: () => null }));

const refused = { ok: false, data: null, errorKind: 'network_unreachable' } as never;
const traveler = { id: 'traveler-1', displayName: 'Ana', username: 'ana', avatarUrl: null, followerCount: 3, isFollowing: false, isPrivate: false } as TravelerSearchResult;
let said: jest.SpyInstance;
beforeEach(() => { jest.clearAllMocks(); said = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { said.mockRestore(); });
const says = (title: string) => waitFor(() => expect(said.mock.calls.map(([t]) => t)).toEqual([title]));

it('following somebody in a list', async () => {
  jest.mocked(followUser).mockResolvedValue(refused);
  await render(<TravelerRow user={traveler} />);
  await fireEvent.press(screen.getByText('Follow'));
  await says('Could not follow');
  expect(screen.getByText('Follow')).toBeTruthy();
});

it('asking to join a private event', async () => {
  jest.mocked(requestToJoinEvent).mockResolvedValue(refused);
  await render(<PrivateEventCard event={{ isPrivate: true, id: 'e', title: 'Dinner', coverImageUrl: null, hostDisplayName: 'Jo', hostHandle: 'jo', hostId: 'h', myJoinRequestStatus: null }} />);
  await fireEvent.press(screen.getByText('Request to Join'));
  await says('Could not send this request');
  expect(screen.getByText('Request to Join')).toBeTruthy();
});

it('admiring a stamp', async () => {
  jest.mocked(getAdmirers).mockResolvedValue({ count: 2, admiredByMe: false, admirers: [] } as never);
  jest.mocked(admireStamp).mockResolvedValue(false as never);
  await render(<StampAdmireBlock userStampId="s" isOwner={false} />);
  await fireEvent.press(await screen.findByLabelText('Admire this stamp'));
  await says('Could not admire this stamp');
  expect(screen.getByLabelText('Admire this stamp')).toBeTruthy();
});

it('says nothing when the change was made', async () => {
  jest.mocked(followUser).mockResolvedValue({ ok: true, data: { following: true } });
  await render(<TravelerRow user={traveler} />);
  await fireEvent.press(screen.getByText('Follow'));
  await screen.findByText('Following');
  await act(async () => {});
  expect(said).not.toHaveBeenCalled();
});
