/** What the archive says before it deletes a story: a story saved as a highlight ends alone, and the highlight stays. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import StoryArchive from '../story-archive.tsx';
import { getStoryArchive } from '../../src/services/storyArchive.ts';

jest.mock('../../src/services/storyArchive.ts', () => ({
  ...jest.requireActual('../../src/services/storyArchive.ts'),
  getStoryArchive: jest.fn(),
}));
jest.mock('../../src/services/storyRetentionPolicy.ts', () => ({
  ...jest.requireActual('../../src/services/storyRetentionPolicy.ts'),
  fetchStoryRetentionPolicy: jest.fn(async () => ({ status: 'unavailable', reason: 'network' })),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() } }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));

const retention = { audienceEndedAt: null, engagementPurgeAt: null, purgeAt: null, recoverableUntil: null, recoverable: false, purgeImminent: false };
const story = (saved_to_highlight_id: string | null) => ({
  id: 's1', owner_id: 'me', media_url: 'post-media/me/a.jpg', media_type: 'image/jpeg', caption: 'Evening', state: saved_to_highlight_id ? 'saved' : 'expired',
  expires_at: '2026-12-01T00:00:00Z', deleted_at: null, saved_to_highlight_id, created_at: '2026-11-30T00:00:00Z', retention,
});

const askedBeforeDeleting = async (saved: string | null): Promise<string> => {
  jest.mocked(getStoryArchive).mockResolvedValue({ ok: true, stories: [story(saved)] });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<StoryArchive />);
  await fireEvent.press(await screen.findByLabelText('Delete this story'));
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0]![0]).toBe('Delete this story?');
  return String(alert.mock.calls[0]![1]);
};
beforeEach(() => { jest.restoreAllMocks(); });

it('a story that was saved as a highlight: the highlight stays', async () => {
  expect(await askedBeforeDeleting('h1')).toMatch(/Deleting the story does not delete the highlight\. If it is still up, it stays/);
});

it('any other story: nothing about a highlight', async () => {
  const text = await askedBeforeDeleting(null);
  expect(text).toMatch(/permanently deleted/);
  expect(text).not.toMatch(/highlight/i);
});

// ── The answer to the deletion ──
const deleted = async (answer: { status: number; body?: unknown }): Promise<jest.SpyInstance> => {
  jest.mocked(getStoryArchive).mockResolvedValue({ ok: true, stories: [story(null)] });
  const sent = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ status: answer.status, ok: answer.status < 300, json: async () => { if (answer.body === undefined) throw new SyntaxError('no body'); return answer.body; } } as Response);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<StoryArchive />);
  await fireEvent.press(await screen.findByLabelText('Delete this story'));
  const buttons = alert.mock.calls[0]![2]!;
  await act(async () => { await buttons.find((b) => b.style === 'destructive')!.onPress!(); });
  expect(sent).toHaveBeenCalledWith(expect.stringMatching(/\/api\/stories\/s1$/), expect.objectContaining({ method: 'DELETE' }));
  return alert;
};

it('a story the server refuses to delete: its reason is said, and the story stays in the list', async () => {
  const reason = 'This story was removed and can no longer be changed';
  const alert = await deleted({ status: 403, body: { error: 'forbidden', message: reason } });
  expect(alert.mock.calls.slice(1)).toEqual([['Could not delete it', reason]]);
  expect(screen.queryByLabelText('Delete this story')).not.toBeNull();
});

it('a refusal without a reason: please try again', async () => {
  const alert = await deleted({ status: 502 });
  expect(alert.mock.calls.slice(1)).toEqual([['Could not delete it', expect.stringMatching(/try again/i)]]);
  expect(screen.queryByLabelText('Delete this story')).not.toBeNull();
});

it('a deleted story leaves the list without a further word', async () => {
  const alert = await deleted({ status: 204 });
  expect(alert).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('Delete this story')).toBeNull();
});
