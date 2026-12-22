/**
 * MediaMoreMenu — a block, mute or unfollow the server did not accept is said,
 * and never treated as done.
 *
 * The three services resolve `ok: false` instead of throwing. Synthetic IDs;
 * nothing is sent.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { MediaMoreMenu } from '../MediaMoreMenu.tsx';
import { blockUser } from '../../../services/blocks.ts';
import { muteUser } from '../../../services/mutes.ts';
import { unfollowUser } from '../../../services/follows.ts';

jest.mock('../../../services/blocks.ts', () => ({ ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../../services/mutes.ts', () => ({ ...jest.requireActual('../../../services/mutes.ts'), muteUser: jest.fn() }));
jest.mock('../../../services/follows.ts', () => ({ ...jest.requireActual('../../../services/follows.ts'), unfollowUser: jest.fn() }));
// NOTE: intentionally exhaustive — the native safe-area provider is unavailable under jest-expo.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
const removed = jest.fn();
beforeEach(() => { alerts.mockClear(); removed.mockClear(); });
afterAll(() => alerts.mockRestore());

/** Open the action, press its confirmation, and forget the confirmation itself. */
async function confirm(row: string, button: string) {
  await render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} onItemRemoved={removed} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: row }));
  const choice = alerts.mock.calls[0]![2]!.find(option => option.text === button)!;
  alerts.mockClear();
  await act(async () => { await choice.onPress!(); });
}

const cases = [
  ['block', /^Block/, 'Block', blockUser, { ok: false, error: 'You are offline.' }, 'Could not block'],
  ['mute', /^Mute/, 'Mute', muteUser, { ok: false, error: 'You are offline.' }, 'Could not mute'],
  ['unfollow', /^Unfollow/, 'Unfollow', unfollowUser, { ok: false, data: null, errorKind: 'db_error', message: 'You are offline.' }, 'Could not unfollow'],
] as const;

it.each(cases)('says that a refused %s changed nothing, and keeps the item', async (_name, row, button, service, answer, title) => {
  jest.mocked(service as jest.Mock).mockResolvedValue(answer);
  await confirm(row as unknown as string, button);
  expect(service).toHaveBeenCalledTimes(1);
  expect(alerts).toHaveBeenCalledTimes(1);
  expect(alerts.mock.calls[0]![0]).toBe(title);
  expect(alerts.mock.calls[0]![1]).toContain('You are offline.');
  expect(removed).not.toHaveBeenCalled();
});

it.each(cases)('says so when the %s call itself fails, without a machine message', async (_name, row, button, service, _answer, title) => {
  jest.mocked(service as jest.Mock).mockRejectedValue(new Error('TypeError: undefined is not an object'));
  await confirm(row as unknown as string, button);
  expect(alerts.mock.calls.map(call => call[0])).toEqual([title]);
  expect(alerts.mock.calls[0]![1]).not.toContain('TypeError');
  expect(removed).not.toHaveBeenCalled();
});

it.each(cases)('a confirmed %s raises no error (control)', async (name, row, button, service) => {
  jest.mocked(service as jest.Mock).mockResolvedValue({ ok: true, data: null });
  await confirm(row as unknown as string, button);
  expect(alerts).not.toHaveBeenCalled();
  expect(removed.mock.calls).toEqual(name === 'block' ? [['media-1']] : []);
});
