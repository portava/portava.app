/**
 * useWatchStamp — a double tap on a Watch video, and the rail's stamp button
 * (audit A0, 2027-01-02).
 *
 * Measured on the candidate before this change (393cb6b42b): a double tap on a
 * video the viewer had ALREADY stamped sent an unstamp request and took the
 * stamp away, while the "Stamped" ticket played in the middle of the video and
 * a second stamp flew to the middle of the window. Pinned here:
 *
 *   1. a double tap adds, once, and the fill and count change at the tap;
 *   2. a double tap on a stamped video removes nothing and sends nothing; it
 *      says "already", so the caller may show the mark without the haptic;
 *   3. a double tap while a removal is on its way does nothing and says "busy",
 *      so the caller shows no "Stamped" cue for a stamp that is being removed;
 *   4. two double taps in one frame are one stamp;
 *   5. the rail button toggles; only an add is felt, a removal is silent;
 *   6. a refused add goes back, and the hook needs no screen-level provider.
 *
 * Run with: pnpm test:component
 */
import { renderHook, act } from '@testing-library/react-native';
import { Alert } from 'react-native';

const mockPlayStamp = jest.fn();
const mockPlayUnstamp = jest.fn();
// NOTE: intentionally exhaustive — the animation hook is reanimated-only.
jest.mock('../useStampAnimation', () => ({
  useStampAnimation: () => ({ buttonStyle: {}, countStyle: {}, playStamp: mockPlayStamp, playUnstamp: mockPlayUnstamp }),
}));
const mockImpact = jest.fn();
// NOTE: intentionally exhaustive — there is no haptic engine under jest; the
// test counts the impacts asked for.
jest.mock('expo-haptics', () => ({
  impactAsync: (...a: unknown[]) => mockImpact(...a),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
}));
const mockStamp = jest.fn();
const mockUnstamp = jest.fn();
jest.mock('../../services/stamps.ts', () => ({
  ...jest.requireActual('../../services/stamps.ts'),
  stampEntity: (...a: unknown[]) => mockStamp(...a),
  unstampEntity: (...a: unknown[]) => mockUnstamp(...a),
}));

import { useWatchStamp } from '../useWatchStamp.ts';
import type { MediaFeedItem } from '../../types/media.ts';

function video(likedByMe: boolean, likeCount: number | null = 5): MediaFeedItem {
  return {
    id: 'v1', videoUrl: 'https://x/v.mp4', posterUrl: null, duration: null,
    creator: { id: 'u1', displayName: 'U', username: 'u', avatarUrl: null },
    caption: '', hashtags: [], place: null, linkedEntity: null, audioLabel: null,
    likeCount, commentCount: 0, saveCount: 0, likedByMe, savedByMe: false,
  };
}

const open = () => { let answer!: (v: unknown) => void; return { promise: new Promise((r) => { answer = r; }), answer: (v: unknown) => answer(v) }; };
const shown = (r: { current: ReturnType<typeof useWatchStamp> }) => [r.current.visualIsStamped, r.current.visualCount];

let said: jest.SpyInstance;
beforeEach(() => {
  for (const m of [mockStamp, mockUnstamp, mockImpact, mockPlayStamp, mockPlayUnstamp]) m.mockReset();
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => said.mockRestore());

describe('useWatchStamp — a double tap only ever adds', () => {
  it('adds once, and the fill and the count change at the tap', async () => {
    const request = open();
    mockStamp.mockReturnValue(request.promise);
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.addFromDoubleTap(); });
    expect(outcome).toBe('added');
    expect(shown(result)).toEqual([true, 6]);
    expect(mockStamp.mock.calls).toEqual([['media', 'v1']]);
    expect(mockPlayStamp).toHaveBeenCalledTimes(1);
    await act(async () => { request.answer({ ok: true, data: { isStamped: true, count: 6 } }); });
    expect(shown(result)).toEqual([true, 6]);
  });

  it('on a video that is already stamped it removes nothing and sends nothing', async () => {
    const { result } = await renderHook(() => useWatchStamp(video(true)));
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.addFromDoubleTap(); });
    expect(outcome).toBe('already');
    expect(shown(result)).toEqual([true, 5]);
    expect(mockStamp).not.toHaveBeenCalled();
    expect(mockUnstamp).not.toHaveBeenCalled();
    expect(mockPlayStamp).not.toHaveBeenCalled();
    expect(mockPlayUnstamp).not.toHaveBeenCalled();
  });

  it('two double taps in one frame are one stamp', async () => {
    mockStamp.mockReturnValue(open().promise);
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    const outcomes: string[] = [];
    await act(async () => { outcomes.push(result.current.addFromDoubleTap(), result.current.addFromDoubleTap()); });
    expect(outcomes).toEqual(['added', 'already']);
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(shown(result)).toEqual([true, 6]);
  });

  it('while a removal is on its way it does nothing and says so', async () => {
    const removal = open();
    mockUnstamp.mockReturnValue(removal.promise);
    const { result } = await renderHook(() => useWatchStamp(video(true)));
    await act(async () => { result.current.handleStampPress(); });
    expect(shown(result)).toEqual([false, 4]);
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.addFromDoubleTap(); });
    expect(outcome).toBe('busy');
    expect(mockStamp).not.toHaveBeenCalled();
    expect(mockPlayStamp).not.toHaveBeenCalled();
    await act(async () => { removal.answer({ ok: true, data: { isStamped: false, count: 4 } }); });
    expect(shown(result)).toEqual([false, 4]);
  });

  it('a refused add goes back and says so once', async () => {
    mockStamp.mockResolvedValue({ ok: false, message: 'API 503' });
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    await act(async () => { result.current.addFromDoubleTap(); });
    expect(shown(result)).toEqual([false, 5]);
    expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not stamp this']);
  });
});

describe('useWatchStamp — the rail button toggles', () => {
  it('an add is felt once, at the button', async () => {
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 6 } });
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    await act(async () => { result.current.handleStampPress(); });
    expect(shown(result)).toEqual([true, 6]);
    expect(mockImpact).toHaveBeenCalledTimes(1);
    expect(mockPlayStamp).toHaveBeenCalledTimes(1);
  });

  it('a removal is quiet: no haptic, no stamp cue', async () => {
    mockUnstamp.mockResolvedValue({ ok: true, data: { isStamped: false, count: 4 } });
    const { result } = await renderHook(() => useWatchStamp(video(true)));
    await act(async () => { result.current.handleStampPress(); });
    expect(shown(result)).toEqual([false, 4]);
    expect(mockUnstamp.mock.calls).toEqual([['media', 'v1']]);
    expect(mockImpact).not.toHaveBeenCalled();
    expect(mockPlayStamp).not.toHaveBeenCalled();
    expect(mockPlayUnstamp).toHaveBeenCalledTimes(1);
  });

  it('two presses before the first render are one request and one haptic', async () => {
    mockStamp.mockReturnValue(open().promise);
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    await act(async () => { result.current.handleStampPress(); result.current.handleStampPress(); });
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(mockImpact).toHaveBeenCalledTimes(1);
    expect(shown(result)).toEqual([true, 6]);
  });

  it('works again after an answer: add, then remove', async () => {
    mockStamp.mockResolvedValue({ ok: true, data: { isStamped: true, count: 6 } });
    mockUnstamp.mockResolvedValue({ ok: true, data: { isStamped: false, count: 5 } });
    const { result } = await renderHook(() => useWatchStamp(video(false)));
    await act(async () => { result.current.handleStampPress(); });
    await act(async () => { result.current.handleStampPress(); });
    expect(shown(result)).toEqual([false, 5]);
    expect([mockStamp.mock.calls.length, mockUnstamp.mock.calls.length]).toEqual([1, 1]);
  });
});
