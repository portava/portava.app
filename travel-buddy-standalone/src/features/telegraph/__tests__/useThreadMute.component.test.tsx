/** The mute switch of a conversation starts from what the server keeps, whatever the way in said. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';


jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (run: () => void | (() => void)) => { require('react').useEffect(() => run(), [run]); },
}));
const mockToken = jest.fn(async (): Promise<string | null> => 'token');
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: () => mockToken() }));
jest.mock('../../../lib/supabase.ts', () => ({ ...jest.requireActual('../../../lib/supabase.ts'), isSupabaseConfigured: true }));

import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';
import { setThreadNotificationPolicy } from '../settings/threadNotificationApi.ts';
import { useThreadMute } from '../settings/useThreadMute.ts';

const answers: Array<{ url: string; give: (level: string | null) => Promise<void> }> = [];
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  answers.length = 0;
  mockToken.mockImplementation(async () => 'token');
  global.fetch = jest.fn((url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
    answers.push({ url, give: (level) => act(async () => { resolve({ ok: level !== null, status: level === null ? 503 : 200, json: async () => (level === null ? { error: 'db_error' } : { level }) } as Response); }) });
  })) as unknown as typeof fetch;
});

function Switch({ id, hint }: { id?: string; hint?: boolean }) {
  const [muted, confirmed, read] = useThreadMute(id, hint);
  return <><Text>{muted ? 'muted' : 'not muted'}</Text><Pressable onPress={() => confirmed(!muted)}><Text>press</Text></Pressable><Pressable onPress={read}><Text>read</Text></Pressable></>;
}

it('a muted conversation is muted, also where the way in did not say so', async () => {
  await render(<Switch id="t1" />);
  expect(screen.getByText('not muted')).toBeTruthy();
  await waitFor(() => expect(answers).toHaveLength(1));
  expect(answers[0].url).toBe('https://api.test/api/threads/t1/notification-policy');
  await answers[0].give('MUTED');
  expect(screen.getByText('muted')).toBeTruthy();
});

it('without an answer it stays what the way in said, and never what another conversation was', async () => {
  const view = await render(<Switch id="t1" hint />);
  await waitFor(() => expect(answers).toHaveLength(1));
  await answers[0].give(null);
  expect(screen.getByText('muted')).toBeTruthy();
  await view.rerender(<Switch id="t2" hint={false} />);
  expect(screen.getByText('not muted')).toBeTruthy();
});

it('a change that was confirmed counts more than a read before it', async () => {
  await render(<Switch id="t1" />);
  await waitFor(() => expect(answers).toHaveLength(1));
  await act(async () => { fireEvent.press(screen.getByText('press')); });
  await answers[0].give('ALL');
  expect(screen.getByText('muted')).toBeTruthy();
});

it('a change without an answer is not called undone, one that never left is', async () => {
  const words = (r: Awaited<ReturnType<typeof setThreadNotificationPolicy>>) => (r.ok ? '' : errorCopy(r.message, 'Nothing was changed.', UNCONFIRMED_CHANGE));
  global.fetch = jest.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
  expect(words(await setThreadNotificationPolicy('t1', 'MUTED'))).toBe(UNCONFIRMED_CHANGE);
  mockToken.mockImplementation(async () => { throw new TypeError('Network request failed'); });
  expect(words(await setThreadNotificationPolicy('t1', 'MUTED'))).toBe('Nothing was changed.');
  mockToken.mockImplementation(async () => null);
  expect(await setThreadNotificationPolicy('t1', 'MUTED')).toEqual({ ok: false, error: 'unauthenticated' });
});

it('gives up after ten seconds', async () => {
  jest.useFakeTimers();
  try {
    const asked = setThreadNotificationPolicy('t1', 'MUTED');
    await act(async () => { await jest.advanceTimersByTimeAsync(10_001); });
    const r = await asked;
    expect(r.ok).toBe(false);
    expect(errorCopy(r.ok ? '' : r.message, 'Nothing was changed.', UNCONFIRMED_CHANGE)).toBe(UNCONFIRMED_CHANGE);
  } finally { jest.useRealTimers(); }
});
