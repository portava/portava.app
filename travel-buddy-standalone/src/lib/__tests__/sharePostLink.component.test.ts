/** The link of a post goes to the phone's share sheet only after the server has just said that it may be shared. */
import { Alert, Share } from 'react-native';
import { sharePostLink } from '../sharePostLink.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const mockCheck = jest.fn();
const mockCurrent = jest.fn();
const mockCapture = jest.fn();
// NOTE: intentionally exhaustive — the service starts the login of the app; the check itself has its own tests.
jest.mock('../../services/posts.ts', () => ({ capturePostShare: (id: string) => mockCapture(id) }));

let share: jest.SpyInstance, said: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('me');
  mockCheck.mockReset().mockResolvedValue(true);
  mockCurrent.mockReset().mockReturnValue(true);
  mockCapture.mockReset().mockReturnValue({ check: mockCheck, isCurrent: mockCurrent });
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { share.mockRestore(); said.mockRestore(); });

it('asks first, then hands out the link', async () => {
  let answer!: (may: boolean) => void;
  mockCheck.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  const shared = sharePostLink('post-1', 'Look');
  expect(mockCapture).toHaveBeenCalledWith('post-1');
  expect(mockCheck).toHaveBeenCalledWith(false);
  expect(share).not.toHaveBeenCalled();
  answer(true);
  expect(await shared).toBe(true);
  expect(share.mock.calls).toEqual([[{ message: 'Look', url: expect.stringMatching(/^https:.+\/posts\/post-1$/) }]]);
  expect(said).not.toHaveBeenCalled();
});

it.each([
  ['the audience changed or the check failed', () => { mockCheck.mockResolvedValue(false); }],
  ['nobody is signed in', () => { mockCapture.mockReturnValue(null); }],
])('says that it cannot be shared when %s', async (_what, given) => {
  given();
  expect(await sharePostLink('post-1', 'Look')).toBe(false);
  expect(share).not.toHaveBeenCalled();
  expect(said.mock.calls.map(([title]) => title)).toEqual(['Sharing unavailable']);
});

it('does nothing for somebody who signed out during the check', async () => {
  mockCheck.mockImplementation(async () => { setDiscoveryViewerFromSession(null); mockCurrent.mockReturnValue(false); return false; });
  expect(await sharePostLink('post-1', 'Look')).toBe(false);
  expect(share).not.toHaveBeenCalled();
  expect(said).not.toHaveBeenCalled();
});

it('waits for the check that is running when it is pressed again for the same post', async () => {
  const answers: Array<(may: boolean) => void> = [];
  mockCheck.mockImplementation(() => new Promise((r) => { answers.push(r); }));
  const presses = Array.from({ length: 8 }, () => sharePostLink('post-1', 'Look'));
  answers.forEach((answer, i) => answer(i === 0)); // a later answer would have been a no
  expect((await Promise.all(presses)).filter(Boolean)).toHaveLength(1); // counted as one share
  expect(mockCapture).toHaveBeenCalledTimes(1);
  expect(share).toHaveBeenCalledTimes(1);
  expect(said).not.toHaveBeenCalled();
});

it('asks again for a press after the answer', async () => {
  mockCheck.mockResolvedValueOnce(false);
  expect(await sharePostLink('post-1', 'Look')).toBe(false);
  expect(await sharePostLink('post-1', 'Look')).toBe(true);
  expect(mockCheck).toHaveBeenCalledTimes(2);
});

it('does not wait for the check of an account that has left', async () => {
  let old!: (may: boolean) => void;
  mockCapture.mockReturnValueOnce({ check: () => new Promise((r) => { old = r; }), isCurrent: () => false });
  const before = sharePostLink('post-1', 'Look');
  setDiscoveryViewerFromSession('other');
  expect(await sharePostLink('post-1', 'Look')).toBe(true);
  old(true);
  expect(await before).toBe(false);
  expect(share).toHaveBeenCalledTimes(1);
});

it('opens one share sheet when another post is pressed during the check: that of the last press', async () => {
  const both = [sharePostLink('post-1', 'Look'), sharePostLink('post-2', 'Look')];
  expect(await Promise.all(both)).toEqual([false, true]);
  expect(share.mock.calls.map(([content]) => content.url)).toEqual([expect.stringMatching(/post-2$/)]);
});

it('a share sheet that was dismissed or did not open is not a share', async () => {
  share.mockResolvedValueOnce({ action: Share.dismissedAction });
  expect(await sharePostLink('post-1', 'Look')).toBe(false);
  share.mockRejectedValueOnce(new Error('cancelled'));
  expect(await sharePostLink('post-1', 'Look')).toBe(false);
  expect(said).not.toHaveBeenCalled();
});
