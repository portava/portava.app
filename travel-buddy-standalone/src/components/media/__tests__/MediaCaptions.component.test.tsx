import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react-native';
import { TimedCaptionOverlay } from '../TimedCaptionOverlay.tsx';
import { MediaCaptionControls } from '../MediaCaptionControls.tsx';
import { CaptionAuthoringSheet } from '../CaptionAuthoringSheet.tsx';
import { SharedVideoPlayer } from '../../ui/SharedVideoPlayer.tsx';
import { WatchVideoCell } from '../WatchVideoCell.tsx'; import { WatchControls } from '../WatchVideoControls.tsx';
import * as captions from '../../../services/media/captions.ts';

let mockEnabled = true;
let mockViewer: string | null = 'owner';
let mockPlayback: (status: any) => void;
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ ...jest.requireActual('../../../context/FeatureFlagsContext.tsx'), useFeatureFlags: () => ({ isEnabled: () => mockEnabled }) }));
jest.mock('../../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../context/SessionContext.tsx'), useSession: () => ({ userId: mockViewer }) }));
jest.mock('../../../services/media/captions.ts', () => ({ ...jest.requireActual('../../../services/media/captions.ts'), resolveCaptionSource: jest.fn(), readCaptionTrack: jest.fn(), saveCaptionTrack: jest.fn(), deleteCaptionTrack: jest.fn(), readCaptionDraft: jest.fn(), publishCaptionDraft: jest.fn(), getCaptionAsrStatus: jest.fn(), revokeCaptionAsr: jest.fn() }));
jest.mock('../../../services/mediaUrl.ts', () => ({ ...jest.requireActual('../../../services/mediaUrl.ts'), useHydratedMedia: () => ({ resolved: {} }) }));
jest.mock('../../../hooks/useSmartVideoFit.ts', () => ({ ...jest.requireActual('../../../hooks/useSmartVideoFit.ts'), useSmartVideoFit: () => ({ resizeMode: 'cover', needsLetterbox: false, onReadyForDisplay: jest.fn() }) }));
jest.mock('../../ui/VideoBlurBackdrop.tsx', () => ({ ...jest.requireActual('../../ui/VideoBlurBackdrop.tsx'), VideoBlurBackdrop: () => null }));
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ ...jest.requireActual('../../ui/DisplayMediaImage.tsx'), DisplayMediaImage: () => null }));
jest.mock('../../CachedImage.tsx', () => ({ ...jest.requireActual('../../CachedImage.tsx'), CachedImage: () => null }));
jest.mock('expo-av', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { Video: React.forwardRef(({ onPlaybackStatusUpdate }: any, ref: any) => {
    mockPlayback = onPlaybackStatusUpdate;
    React.useImperativeHandle(ref, () => ({ playAsync: async () => {}, pauseAsync: async () => {}, setPositionAsync: async () => {} }), []);
    return <View testID="caption-video" />;
  }) };
});

const source = { assetId: 'asset', version: 2, revisionKey: '0'.repeat(64), durationMs: 3000, canEdit: true };
const cues = [{ startMs: 0, endMs: 1000, text: 'First cue' }, { startMs: 1000, endMs: 2000, text: 'Second cue' }];
const result = { assetId: 'asset', version: 2, revisionKey: '0'.repeat(64), cues, vtt: 'WEBVTT\n\n00:00.000 --> 00:01.000\nFirst cue' };

beforeEach(() => {
  jest.clearAllMocks();
  mockEnabled = true;
  mockViewer = 'owner';
  jest.mocked(captions.resolveCaptionSource).mockResolvedValue(source);
  jest.mocked(captions.readCaptionTrack).mockResolvedValue(result);
  jest.mocked(captions.saveCaptionTrack).mockResolvedValue({ ...result, revisionKey: 'a'.repeat(64) });
  jest.mocked(captions.deleteCaptionTrack).mockResolvedValue({ ...result, revisionKey: 'a'.repeat(64), cues: [], vtt: null });
  jest.mocked(captions.readCaptionDraft).mockResolvedValue({ ...result, cues: [], sourceKind: 'asr', language: 'en', draftId: 'draft-id', aiLabel: 'AI transcription · needs creator review' });
  jest.mocked(captions.publishCaptionDraft).mockResolvedValue({ ...result, revisionKey: 'a'.repeat(64), sourceKind: 'asr', aiLabel: 'AI transcription · creator reviewed' });
  jest.mocked(captions.getCaptionAsrStatus).mockResolvedValue({ enabled: false, languages: [], sourceVersion: source.version, revisionKey: source.revisionKey, consentEpoch: 'a'.repeat(64), state: 'not_requested', canRevoke: false, current: true });
  jest.mocked(captions.revokeCaptionAsr).mockResolvedValue({ revoked: true, cleanupPending: false });
});

it('renders start-inclusive/end-exclusive cues, overlapping text, backward seek and unloaded silence', async () => {
  const mounted = await render(<TimedCaptionOverlay cues={cues} status={{ isLoaded: true, positionMillis: 0 }} />);
  expect(screen.getByText('First cue')).toBeTruthy();
  await mounted.rerender(<TimedCaptionOverlay cues={cues} status={{ isLoaded: true, positionMillis: 1000 }} />);
  expect(screen.queryByText('First cue')).toBeNull();
  expect(screen.getByText('Second cue')).toBeTruthy();
  await mounted.rerender(<TimedCaptionOverlay cues={cues} status={{ isLoaded: true, positionMillis: 2000 }} />);
  expect(screen.queryByTestId('timed-caption')).toBeNull();
  await mounted.rerender(<TimedCaptionOverlay cues={cues} status={{ isLoaded: true, positionMillis: 500 }} />);
  expect(screen.getByText('First cue')).toBeTruthy();
  await mounted.rerender(<TimedCaptionOverlay cues={[...cues, { startMs: 400, endMs: 800, text: 'Overlap' }]} status={{ isLoaded: true, positionMillis: 500 }} />);
  expect(screen.getByText('First cue\nOverlap')).toBeTruthy();
  await mounted.rerender(<TimedCaptionOverlay cues={cues} status={{ isLoaded: false }} />);
  expect(screen.queryByTestId('timed-caption')).toBeNull();
});

it('stands low over the video in every other player, and where it is put on Watch', async () => {
  const at = { isLoaded: true, positionMillis: 500 }, panel = () => screen.getByTestId('timed-caption').parent!;
  const mounted = await render(<View testID="player"><TimedCaptionOverlay cues={cues} status={at} /></View>);
  expect(StyleSheet.flatten(panel().parent!.props.style)).toMatchObject({ position: 'absolute', bottom: 76 });
  await mounted.rerender(<View testID="player"><TimedCaptionOverlay cues={cues} status={at} placed /></View>);
  expect(panel().parent!.props.testID).toBe('player');
  expect(StyleSheet.flatten(panel().props.style)).not.toHaveProperty('position');
  // It is never cut: somebody who reads it needs all of it.
  expect(screen.getByTestId('timed-caption').props.numberOfLines).toBeUndefined();
});

it('keeps paused captions at reported position instead of advancing with wall clock', async () => {
  await render(<TimedCaptionOverlay cues={cues} status={{ isLoaded: true, positionMillis: 500 }} />);
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
  expect(screen.getByText('First cue')).toBeTruthy();
  now.mockRestore();
});

it('default OFF and signed-out players do not resolve or fetch captions', async () => {
  mockEnabled = false;
  const mounted = await render(<MediaCaptionControls source="video" status={null} />);
  expect(captions.resolveCaptionSource).not.toHaveBeenCalled();
  mockEnabled = true;
  mockViewer = null;
  await mounted.rerender(<MediaCaptionControls source="video" status={null} />);
  expect(captions.resolveCaptionSource).not.toHaveBeenCalled();
});

it('an accessible explicit CC toggle loads cues and hides them when toggled off', async () => {
  await render(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
  const button = await screen.findByLabelText('Show timed captions');
  expect(captions.readCaptionTrack).not.toHaveBeenCalled();
  await fireEvent.press(button);
  await screen.findByText('First cue');
  expect(screen.getByLabelText('Hide timed captions').props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getByLabelText('Hide timed captions'));
  expect(screen.queryByTestId('timed-caption')).toBeNull();
});

it('source and account changes discard prior captions and pending source responses', async () => {
  const mounted = await render(<MediaCaptionControls source="first" status={{ isLoaded: true, positionMillis: 500 }} />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await screen.findByText('First cue');
  let resolvePending!: (value: typeof source) => void;
  jest.mocked(captions.resolveCaptionSource).mockImplementationOnce(() => new Promise((resolve) => { resolvePending = resolve; }));
  await mounted.rerender(<MediaCaptionControls source="second" status={{ isLoaded: true, positionMillis: 500 }} />);
  expect(screen.queryByText('First cue')).toBeNull();
  mockViewer = 'different';
  await mounted.rerender(<MediaCaptionControls source="third" status={null} />);
  await act(async () => resolvePending({ ...source, assetId: 'stale' }));
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await waitFor(() => expect(captions.readCaptionTrack).toHaveBeenLastCalledWith(source, expect.anything(), undefined));
});

it('reader errors and inactive cells clear text rather than preserving a stale track', async () => {
  const mounted = await render(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await screen.findByText('First cue');
  await mounted.rerender(<MediaCaptionControls source="video" active={false} status={{ isLoaded: true, positionMillis: 500 }} />);
  expect(screen.queryByText('First cue')).toBeNull();
  jest.mocked(captions.readCaptionTrack).mockRejectedValueOnce(new Error('stale'));
  await mounted.rerender(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await screen.findByText('Captions unavailable. Try again.');
  expect(screen.queryByText('First cue')).toBeNull();
});

it('offers recovery after source resolution fails and prevents duplicate retries while loading', async () => {
  jest.mocked(captions.resolveCaptionSource).mockRejectedValueOnce(new Error('offline'));
  await render(<MediaCaptionControls source="video" status={null} />);
  await screen.findByLabelText('Captions unavailable. Show details');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('Retry captions')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Captions unavailable. Show details'));
  await screen.findByText('Captions unavailable. Try again.');
  let finish!: (value: typeof source) => void;
  jest.mocked(captions.resolveCaptionSource).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await fireEvent.press(screen.getByLabelText('Retry captions'));
  await screen.findByText('Loading captions…');
  expect(screen.getByLabelText('Retry captions').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByLabelText('Retry captions'));
  expect(captions.resolveCaptionSource).toHaveBeenCalledTimes(2);
  await act(async () => finish(source));
  await screen.findByLabelText('Show timed captions');
  expect(screen.queryByLabelText('Retry captions')).toBeNull();
  expect(captions.readCaptionTrack).not.toHaveBeenCalled();
});

it('re-resolves the current video generation when retrying a failed track and preserves CC intent', async () => {
  jest.mocked(captions.readCaptionTrack).mockRejectedValueOnce(new Error('generation changed'));
  await render(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await screen.findByText('Captions unavailable. Try again.');
  const replacement = { ...source, version: 3 };
  jest.mocked(captions.resolveCaptionSource).mockResolvedValueOnce(replacement);
  jest.mocked(captions.readCaptionTrack).mockResolvedValueOnce({ ...result, version: 3 });
  await fireEvent.press(screen.getByLabelText('Retry captions'));
  await screen.findByText('First cue');
  expect(captions.resolveCaptionSource).toHaveBeenCalledTimes(2);
  expect(captions.readCaptionTrack).toHaveBeenLastCalledWith(replacement, expect.anything(), undefined);
  expect(screen.getByLabelText('Hide timed captions').props.accessibilityState.selected).toBe(true);
});

it('keeps draft review intent when recovering a failed draft read', async () => {
  jest.mocked(captions.readCaptionDraft).mockRejectedValueOnce(new Error('offline'));
  await render(<MediaCaptionControls source="video" status={null} />);
  await fireEvent.press(await screen.findByLabelText('Review generated caption draft'));
  await fireEvent.press(await screen.findByLabelText('Retry captions'));
  await screen.findByText('AI transcription: review every cue before publishing. Language and speech accuracy are not guaranteed.');
  expect(captions.readCaptionDraft).toHaveBeenCalledTimes(2);
  expect(captions.readCaptionTrack).not.toHaveBeenCalled();
});

it('aborts a pending caption retry on account replacement and ignores its late failure', async () => {
  jest.mocked(captions.resolveCaptionSource).mockRejectedValueOnce(new Error('offline'));
  const mounted = await render(<MediaCaptionControls source="video" status={null} />);
  await fireEvent.press(await screen.findByLabelText('Captions unavailable. Show details'));
  let refuse!: (error: Error) => void;
  jest.mocked(captions.resolveCaptionSource).mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
  await fireEvent.press(await screen.findByLabelText('Retry captions'));
  const pendingSignal = jest.mocked(captions.resolveCaptionSource).mock.calls[1][1];
  mockViewer = 'another-account';
  await mounted.rerender(<MediaCaptionControls source="video" status={null} />);
  await screen.findByLabelText('Show timed captions');
  expect(pendingSignal?.aborted).toBe(true);
  await act(async () => refuse(new Error('old account failed')));
  expect(screen.queryByLabelText('Retry captions')).toBeNull();
  expect(screen.queryByText('Captions unavailable. Try again.')).toBeNull();
});

it('owner editor requires explicit consent, submits exact WebVTT and generation, no duplicate save', async () => {
  const onSaved = jest.fn();
  let finishSave!: (value: typeof result) => void;
  jest.mocked(captions.saveCaptionTrack).mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
  await render(<CaptionAuthoringSheet source={source} initialVtt={null} onClose={jest.fn()} onSaved={onSaved} />);
  await fireEvent.changeText(screen.getByLabelText('WebVTT timed captions'), result.vtt);
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  expect(captions.saveCaptionTrack).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("I have permission to share these captions with this video's audience"));
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  await act(async () => finishSave({ ...result, version: 3 }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(captions.saveCaptionTrack).toHaveBeenCalledTimes(1);
  expect(captions.saveCaptionTrack).toHaveBeenCalledWith(source, result.vtt, true, 'und', expect.anything());
});

it('delete requires confirmation and reports the cleared state', async () => {
  const onSaved = jest.fn();
  await render(<CaptionAuthoringSheet source={source} initialVtt={result.vtt} onClose={jest.fn()} onSaved={onSaved} />);
  await fireEvent.press(screen.getByLabelText('Delete captions'));
  expect(captions.deleteCaptionTrack).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Confirm delete captions'));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ cues: [], vtt: null, version: 2, revisionKey: 'a'.repeat(64) })));
});

it('non-owner controls do not expose authoring', async () => {
  jest.mocked(captions.resolveCaptionSource).mockResolvedValueOnce({ ...source, canEdit: false });
  await render(<MediaCaptionControls source="video" status={null} />);
  await screen.findByLabelText('Show timed captions');
  expect(screen.queryByLabelText('Edit timed captions')).toBeNull();
});

for (const player of ['shared', 'watch']) {
  it(`${player} player renders captions from actual playback callbacks including seek/unload`, async () => {
    await render(player === 'shared' ? <SharedVideoPlayer uri="https://media.test/video.mp4" captionSource="video" /> : <WatchVideoCell id="post" videoUrl="https://media.test/video.mp4" captionSource="video" posterUrl={null} isActive isMuted onProgress={jest.fn()} />);
    await fireEvent.press(await screen.findByLabelText('Show timed captions'));
    await act(async () => mockPlayback({ isLoaded: true, positionMillis: 1200, durationMillis: 3000, isPlaying: false }));
    await screen.findByText('Second cue');
    await act(async () => mockPlayback({ isLoaded: true, positionMillis: 200, durationMillis: 3000, isPlaying: false }));
    expect(screen.getByText('First cue')).toBeTruthy();
    await act(async () => mockPlayback({ isLoaded: false }));
    expect(screen.queryByTestId('timed-caption')).toBeNull();
  });
}

it('ASR review requires the creator to confirm consent before publishing the edited draft', async () => {
  await render(<MediaCaptionControls source="video" status={null} />);
  await fireEvent.press(await screen.findByLabelText('Review generated caption draft'));
  await screen.findByText('AI transcription: review every cue before publishing. Language and speech accuracy are not guaranteed.');
  await fireEvent.changeText(screen.getByLabelText('WebVTT timed captions'), 'Reviewed WebVTT');
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  expect(captions.publishCaptionDraft).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("I have permission to share these captions with this video's audience"));
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  await waitFor(() => expect(captions.publishCaptionDraft).toHaveBeenCalledWith(source, 'draft-id', 'Reviewed WebVTT', true, expect.anything()));
  expect(captions.saveCaptionTrack).not.toHaveBeenCalled();
});

it('caption language control requests a distinct track without mutating the original', async () => {
  jest.mocked(captions.readCaptionTrack).mockResolvedValue({ ...result, language: 'en', availableLanguages: ['en', 'fr'] });
  await render(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await fireEvent.press(await screen.findByLabelText('Caption language: en. Change language'));
  await waitFor(() => expect(captions.readCaptionTrack).toHaveBeenLastCalledWith(source, expect.anything(), 'fr'));
  expect(captions.saveCaptionTrack).not.toHaveBeenCalled();
});

it('on Watch the language of the captions is said by its name, and by its code where the app has no name for it', async () => {
  jest.mocked(captions.readCaptionTrack).mockImplementation(async (_source, _signal, language) => ({ ...result, language: language ?? 'ja', availableLanguages: ['ja', 'pt-BR'] }));
  await render(<><MediaCaptionControls source="video" watch="v1" status={{ isLoaded: true, positionMillis: 500 }} /><WatchControls id="v1" own={false} /></>);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  expect(await screen.findByText('Language: Japanese')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Caption language: Japanese. Change language'));
  expect(await screen.findByText('Language: pt-BR')).toBeTruthy();
});

it('expired authorization clears cues before an unresolved refresh', async () => {
  const original = global.setInterval;
  let expire: (() => void) | undefined;
  const timerSpy = jest.spyOn(global, 'setInterval').mockImplementation(((callback: () => void, interval: number) => {
    if (interval === 10000) expire = callback;
    return original(callback, interval);
  }) as typeof setInterval);
  try {
    await render(<MediaCaptionControls source="video" status={{ isLoaded: true, positionMillis: 500 }} />);
    await fireEvent.press(await screen.findByLabelText('Show timed captions'));
    await screen.findByText('First cue');
    jest.mocked(captions.readCaptionTrack).mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => expire?.());
    expect(screen.queryByText('First cue')).toBeNull();
  } finally { timerSpy.mockRestore(); }
});

it('late playback callbacks from a replaced source cannot render captions on its successor', async () => {
  const mounted = await render(<SharedVideoPlayer uri="https://media.test/first.mp4" captionSource="first" />);
  const staleCallback = mockPlayback;
  await mounted.rerender(<SharedVideoPlayer uri="https://media.test/second.mp4" captionSource="second" />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await act(async () => staleCallback({ isLoaded: true, positionMillis: 500, isPlaying: false }));
  expect(screen.queryByText('First cue')).toBeNull();
});

function InvalidationHarness() {
  const [invalidations, setInvalidations] = React.useState(0);
  return <><Text>{`Playback invalidations: ${invalidations}`}</Text><MediaCaptionControls source="video" status={null} onSourceChanged={() => setInvalidations((value) => value + 1)} /></>;
}

for (const action of ['save', 'delete', 'draft publish', 'ASR revoke']) {
  it(`immediately invalidates the parent playback descriptor after successful ${action}`, async () => {
    await render(<InvalidationHarness />);
    if (action === 'ASR revoke') {
      await fireEvent.press(await screen.findByLabelText('Manage local transcription'));
      await screen.findByText(/unavailable until its model/);
      await fireEvent.press(screen.getByLabelText('Stop transcription and delete drafts'));
      await fireEvent.press(screen.getByLabelText('Confirm stop transcription and delete drafts'));
    } else {
      await fireEvent.press(await screen.findByLabelText(action === 'draft publish' ? 'Review generated caption draft' : 'Edit timed captions'));
      await screen.findByLabelText('WebVTT timed captions');
      if (action === 'delete') {
        await fireEvent.press(screen.getByLabelText('Delete captions'));
        await fireEvent.press(screen.getByLabelText('Confirm delete captions'));
      } else {
        await fireEvent.press(screen.getByLabelText("I have permission to share these captions with this video's audience"));
        await fireEvent.press(screen.getByLabelText('Save timed captions'));
      }
    }
    await screen.findByText('Playback invalidations: 1');
  });
}

it('does not announce a successful manifest change after a failed caption save', async () => {
  jest.mocked(captions.saveCaptionTrack).mockRejectedValueOnce(new Error('Caption save refused'));
  await render(<InvalidationHarness />);
  await fireEvent.press(await screen.findByLabelText('Edit timed captions'));
  await screen.findByLabelText('WebVTT timed captions');
  await fireEvent.press(screen.getByLabelText("I have permission to share these captions with this video's audience"));
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  await screen.findByText('Caption save refused');
  expect(screen.getByText('Playback invalidations: 0')).toBeTruthy();
});

it('cancels a pending editor write on dismissal and ignores a late receipt', async () => {
  let finish!: (value: typeof result) => void;
  jest.mocked(captions.saveCaptionTrack).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const onSaved = jest.fn();
  const mounted = await render(<CaptionAuthoringSheet source={source} initialVtt={null} onClose={jest.fn()} onSaved={onSaved} />);
  await fireEvent.press(screen.getByLabelText("I have permission to share these captions with this video's audience"));
  await fireEvent.press(screen.getByLabelText('Save timed captions'));
  const signal = jest.mocked(captions.saveCaptionTrack).mock.calls[0][4];
  await mounted.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish(result));
  expect(onSaved).not.toHaveBeenCalled();
});

it('reveals a safe caption failure reason only on request and lets the viewer dismiss it', async () => {
 jest.mocked(captions.resolveCaptionSource).mockRejectedValueOnce(new captions.CaptionRequestError('Captions are not available for this video.'));
 await render(<MediaCaptionControls source="video" status={null} />);
 await fireEvent.press(await screen.findByLabelText('Captions unavailable. Show details'));
 expect(screen.getByRole('alert').props.children).toBe('Captions are not available for this video.');
 await fireEvent.press(screen.getByLabelText('Dismiss caption error'));
 expect(screen.queryByRole('alert')).toBeNull();
 expect(screen.queryByLabelText('Retry captions')).toBeNull();
 expect(screen.getByLabelText('Captions unavailable. Show details')).toBeTruthy();
});

it('offers no captions for a video that is still only on this phone, and does not ask for them', async () => {
  await render(<MediaCaptionControls source="file:///var/mobile/ImagePicker/private.mov" status={null} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(captions.resolveCaptionSource).not.toHaveBeenCalled();
});

it('in a stopped player neither the buttons nor the promise about AI captions lie on the play sign, and a press goes through the words', async () => {
  jest.mocked(captions.readCaptionTrack).mockResolvedValue({ ...result, aiLabel: 'Generated captions, not checked by a person', availableLanguages: ['en', 'ja'], language: 'en' });
  await render(<View testID="page"><SharedVideoPlayer uri="https://media.test/one.mp4" captionSource="one" /></View>);
  const size = (node: any, width: number, height: number) => fireEvent(node, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
  let player: any = screen.getByTestId('video-play-sign'); while (player.parent && player.parent.props.testID !== 'page') player = player.parent;
  await size(player, 320, 400);
  await act(async () => mockPlayback({ isLoaded: true, positionMillis: 500, isPlaying: false }));
  const top = () => { const { top: at, height } = StyleSheet.flatten(screen.getByTestId('video-play-sign').props.style); return { from: at, to: at + height }; };
  expect(top()).toEqual({ from: 172, to: 228 });
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  const note = await screen.findByText('Generated captions, not checked by a person');
  // The buttons are one row at the top, also the five of the owner. The note lies under it and takes no touch.
  const row = screen.getByTestId('player-caption-row');
  expect(row.props.horizontal).toBe(true);
  for (const name of ['Hide timed captions', 'Edit timed captions', 'Manage subtitle translation']) expect(within(row).getByLabelText(name)).toBeTruthy();
  expect(within(row).queryByText('Generated captions, not checked by a person')).toBeNull();
  const words = note.parent!;
  expect(words.props.pointerEvents).toBe('none');
  await size(row, 246, 44); await size(words, 296, 60); await size(screen.getByTestId('timed-caption').parent!.parent!, 288, 84);
  const from = StyleSheet.flatten(words.parent!.props.style).top;
  expect(top().from).toBeGreaterThanOrEqual(from + 60);
  expect(top().to).toBeLessThanOrEqual(400 - 76 - 84);
});

it('in a low player, such as a wide video on the Wall, the promise about AI captions is smaller, so that all of it is seen, and leaves the button for the sound free', async () => {
  jest.mocked(captions.readCaptionTrack).mockResolvedValue({ ...result, aiLabel: 'Generated captions, not checked by a person' });
  await render(<SharedVideoPlayer uri="https://media.test/one.mp4" captionSource="one" />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  const look = () => { const note = screen.getByText('Generated captions, not checked by a person'), box = note.parent!.parent!; return { box, size: StyleSheet.flatten(note.props.style), at: StyleSheet.flatten(box.props.style) }; };
  await screen.findByText('Generated captions, not checked by a person');
  const room = (height: number) => fireEvent(look().box, 'layout', { nativeEvent: { layout: { x: 12, y: 114, width: 264, height } } });
  await room(286); // a post
  expect(look().size.fontSize).toBe(15);
  await room(162 - 114); // the Wall, 320 wide
  const { size, at } = look();
  expect(at.top + 2 * size.lineHeight + 2 * size.paddingVertical).toBeLessThanOrEqual(162);
  expect(at.right).toBeGreaterThanOrEqual(42);
  expect(at.bottom).toBe(0);
});

it('when the captions fail, "Retry captions" is the second button of the row, also for the owner, whose tools fill the rest of it', async () => {
  jest.mocked(captions.readCaptionTrack).mockRejectedValueOnce(new Error('offline'));
  await render(<SharedVideoPlayer uri="https://media.test/one.mp4" captionSource="one" />);
  await fireEvent.press(await screen.findByLabelText('Show timed captions'));
  await screen.findByLabelText('Retry captions');
  const names = within(screen.getByTestId('player-caption-row')).getAllByRole('button').map(button => button.props.accessibilityLabel);
  expect(names.slice(0, 3)).toEqual(['Hide timed captions', 'Retry captions', 'Edit timed captions']);
  expect(names).toHaveLength(6);
});
