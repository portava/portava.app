/**
 * Starting a live share. Why it did not start stands beside the button, outside the list that scrolls: with a long crew it
 * would otherwise be out of sight while somebody believes that they are sharing.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LiveShareSheet } from '../LiveShareSheet.tsx';

const member = (userId: string, name: string, over: Record<string, unknown> = {}) => ({ userId, name, handle: userId, avatarUrl: null, statusLabel: 'neighborhood', areaLabel: null, planCheckInStatus: null,
  safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: null, canReceiveLiveShare: true, ...over }) as any;
const crew = [member('a', 'Ana'), member('b', 'Ben'), member('c', 'Cara', { ghostMode: true })];
const inList = (node: any): boolean => { for (let up = node.parent; up; up = up.parent) if (/ScrollView/.test(String(up.type))) return true; return false; };

it('says beside the button that nobody was chosen, and sends nothing', async () => {
  const onStart = jest.fn();
  await render(<LiveShareSheet visible members={crew} onDismiss={jest.fn()} onStart={onStart} />);
  await fireEvent(screen.getByRole('switch'), 'valueChange', false);
  await fireEvent.press(screen.getByRole('button', { name: 'Start sharing' }));
  const why = screen.getByRole('alert');
  expect(why.props.children).toBe('Select at least one crew member');
  expect(inList(screen.getByText('How long'))).toBe(true);
  expect(inList(why)).toBe(false);
  expect(onStart).not.toHaveBeenCalled();
});

it('sends to the chosen person only, with the choices as they stand, and stays open with the reason when it failed', async () => {
  const onStart = jest.fn(async () => 'Sharing may not have started.'), onDismiss = jest.fn();
  await render(<LiveShareSheet visible members={crew} onDismiss={onDismiss} onStart={onStart} />);
  expect(screen.getByText('Share with all 2 crew members')).toBeTruthy(); // not Cara, who hides where she is
  await fireEvent(screen.getByRole('switch'), 'valueChange', false);
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Share with Ben' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Start sharing' }));
  expect(onStart).toHaveBeenCalledWith({ duration: '30m', visibilityLevel: 'neighborhood', allowedMemberIds: ['b'] }, 30 * 60_000);
  expect((await screen.findByRole('alert')).props.children).toBe('Sharing may not have started.');
  expect(onDismiss).not.toHaveBeenCalled();
});
