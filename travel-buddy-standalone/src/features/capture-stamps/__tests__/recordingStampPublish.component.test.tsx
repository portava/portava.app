import { checks, disk, keychain } from '../../../services/media/__tests__/storyStorageFixture.ts';
import React from 'react';
import { act, render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react-native';
import { Alert, Dimensions } from 'react-native'; import AsyncStorage from '@react-native-async-storage/async-storage';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { StoryComposer } from '../../../components/StoryComposer.tsx';
import { UnifiedPostComposer } from '../../../components/PulseCreate.tsx';
import { bindCameraRecording, issueRecordingStamp, readRecordingStamp, retryUploadedStoryStamp } from '../recordingStamp.ts';
import { uploadMedia } from '../../../services/media.ts';
import { createStory, uploadStoryMedia, confirmStoryPublication } from '../../../services/stories.ts';

jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner,
}));
import { listMyTrips } from '../../../services/trips.ts';
jest.mock('../../../services/trips.ts', () => ({ ...jest.requireActual('../../../services/trips.ts'), listMyTrips: jest.fn() }));
let mockAsset: any;
const mockPostCreate = jest.fn();
const mockOwner = { ownerId: 'creator', sessionId: 's', isCurrent: () => true, invalidate: jest.fn() };
// NOTE: SDK boundary only. The actual owner observer and local draft store run.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; },
  } } };
});
// NOTE: intentionally exhaustive authenticated session boundary for the composers.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'creator', signOut: jest.fn() }) }));
// NOTE: native file copying is covered separately; recovery keeps the live recording URI.
jest.mock('../../../services/composerDraftAsset.ts', () => ({
  preserveDraftAsset: async (uri: string) => uri, restoreDraftAsset: async (uri: string) => uri,
  discardDraftAsset: async () => {}, releaseDraftPreview: () => {},
}));
// NOTE: these are the device picker, auth and publication boundaries. Both actual composers run the publication and retry logic.
jest.mock('../../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'creator:s' }));
jest.mock('../../../hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: async () => [mockAsset] }) }));
jest.mock('../../../hooks/usePosts.ts', () => ({ ...jest.requireActual('../../../hooks/usePosts.ts'), usePostActions: () => ({ create: mockPostCreate, submitting: false }) }));
jest.mock('../../../components/ui/MediaPickerButton.tsx', () => ({
  MediaPickerButton: ({ composer }: any) => require('react').createElement(require('react-native').Pressable, {
    testID: 'test-device-picker', onPress: () => composer.onPickResult(mockAsset) }),
}));
jest.mock('../../../components/ui/SharedVideoPlayer.tsx', () => ({ ...jest.requireActual('../../../components/ui/SharedVideoPlayer.tsx'), SharedVideoPlayer: () => null }));
jest.mock('../../../services/media.ts', () => ({ ...jest.requireActual('../../../services/media.ts'), uploadMedia: jest.fn() }));
jest.mock('../../../services/stories.ts', () => ({ ...jest.requireActual('../../../services/stories.ts'), createStory: jest.fn(), uploadStoryMedia: jest.fn(), confirmStoryPublication: jest.fn() }));
jest.mock('../recordingStamp.ts', () => ({ ...jest.requireActual('../recordingStamp.ts'), issueRecordingStamp: jest.fn(), readRecordingStamp: jest.fn(), retryUploadedStoryStamp: jest.fn() }));
jest.mock('../../../services/storyRetentionPolicy.ts', () => ({ ...jest.requireActual('../../../services/storyRetentionPolicy.ts'),
  fetchStoryRetentionPolicy: async () => ({ status: 'ok', policy: {} }), composerRetentionLine: () => 'Story retention available' }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const stamp = { kind: 'portava_recording' as const, code: 'PV-UNIQUE', id: 'stamp', issuedAt: new Date().toISOString(), targetType: 'post' as const, targetId: 'post' };
beforeEach(async () => {
  await AsyncStorage.clear();
  setDiscoveryViewerFromSession('creator');
  seedObservedOwnerSession('creator', 's');
  jest.clearAllMocks(); Object.assign(mockOwner, { ownerId: 'creator', sessionId: 's' }); mockOwner.isCurrent = () => true; mockAsset = { uri: 'file:///clip.mov', type: 'video', mimeType: 'video/quicktime', duration: 4000, fileSize: 400 };
  jest.mocked(uploadMedia).mockResolvedValue({ ok: true, url: 'post-media/creator/clip.mov', mediaType: 'video/quicktime', captureAccepted: true });
  mockPostCreate.mockResolvedValue({ ok: true, data: { id: 'post' } });
  jest.mocked(createStory).mockResolvedValue({ ok: true, story: { id: 'story' } as any });
  jest.mocked(issueRecordingStamp).mockResolvedValue(stamp);
});
afterEach(async () => { await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
function tagCameraResult() {
  bindCameraRecording({ captureToken: 'opaque', expiresAt: new Date(Date.now() + 60000).toISOString(), owner: mockOwner }, mockAsset, mockAsset);
}
it('offers the creator an optional stamp for a camera Story and issues only after an accepted upload and publication', async () => {
 tagCameraResult();
 const posted = jest.fn();
 await render(<StoryComposer visible onPosted={posted} onClose={jest.fn()} />);
 await fireEvent.press(screen.getByTestId('test-device-picker'));
 const option = screen.getByRole('checkbox');
 expect(option.props.accessibilityState.checked).toBe(false);
 await fireEvent.press(option);
 await fireEvent.press(screen.getByText('Share'));
 await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
 expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ uri: mockAsset.uri }), expect.objectContaining({ recording: expect.objectContaining({ uri: mockAsset.uri }) }), mockOwner);
 expect(createStory).toHaveBeenCalledWith(expect.objectContaining({ mediaUrl: 'post-media/creator/clip.mov' }), mockOwner, expect.any(String));
 expect(issueRecordingStamp).toHaveBeenCalledWith(expect.any(Object), 'story', 'story');
 expect(uploadStoryMedia).not.toHaveBeenCalled();
});
it('keeps gallery videos eligible for ordinary sharing without offering a recording stamp', async () => {
 jest.mocked(uploadStoryMedia).mockResolvedValue('post-media/creator/gallery.mov');
 await render(<StoryComposer visible onClose={jest.fn()} />);
 await fireEvent.press(screen.getByTestId('test-device-picker'));
 expect(screen.queryByRole('checkbox')).toBeNull();
 await fireEvent.press(screen.getByText('Share'));
 await waitFor(() => expect(createStory).toHaveBeenCalled());
 expect(issueRecordingStamp).not.toHaveBeenCalled();
});
const scrolled = (text: string) => { for (let at: any = screen.getByText(text); at; at = at.parent) if (/ScrollView/.test(String(at.type))) return true; return false; };
it('says how long a story is kept beside Share, and never only further down the page', async () => {
 await render(<StoryComposer visible onClose={jest.fn()} />);
 expect(await screen.findByText('Story retention available')).toBeTruthy();
 expect(scrolled('Hide viewer list')).toBe(true);
 expect(scrolled('Story retention available')).toBe(false);
 expect(scrolled('Share')).toBe(false);
});
it('on a screen too low for all of it, the words give way and the audience and Share stay', async () => {
 const usual = Dimensions.get('window');
 await act(async () => { Dimensions.set({ window: { width: 320, height: 430, scale: 2, fontScale: 1 } }); });
 await render(<StoryComposer visible onClose={jest.fn()} />);
 expect(await screen.findByText('Story retention available')).toBeTruthy();
 expect([scrolled('Story retention available'), scrolled('Public'), scrolled('Share')]).toEqual([true, false, false]);
 await act(async () => { Dimensions.set({ window: usual }); });
});

it('lets a screen reader replace or remove an attachment independently without opening the picker on removal', async () => {
  tagCameraResult();
  await render(<UnifiedPostComposer onClose={jest.fn()} initialText="New clip" />);
  const button = (name: string) => screen.getByRole('button', { name });
  await fireEvent.press(button('Add photo or video'));
  const replace = button('Replace attached video');
  const remove = button('Remove video');
  expect(replace).not.toContainElement(remove);
  expect(screen.getByRole('checkbox')).toBeTruthy();
  await fireEvent.press(remove);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove video' })).toBeNull();
  expect(button('Add photo or video')).toBeTruthy();
  expect(uploadMedia).not.toHaveBeenCalled();
  expect(mockPostCreate).not.toHaveBeenCalled();
});

it.each(['Rumazi trip', ''])('retries only stamp issuance after the Media post has been published (prefill %j)', async initialText => {
 tagCameraResult(); jest.mocked(issueRecordingStamp).mockRejectedValueOnce(new Error('offline'));
 const done = jest.fn();
 await render(<UnifiedPostComposer onClose={done} initialText={initialText} />);
 if (!initialText) await fireEvent.press(screen.getByText('Post Update'));
 await fireEvent.press(screen.getByText('Camera · Library'));
 await fireEvent.press(screen.getByRole('checkbox'));
 await fireEvent.press(screen.getAllByText('Post Update').slice(-1)[0]!);
 await screen.findByText(/Published. Recording stamp not confirmed/);
 expect(mockPostCreate).toHaveBeenCalledTimes(1);
 expect(issueRecordingStamp).toHaveBeenCalledWith(expect.any(Object), 'post', 'post');
 // This owner clears the submitted draft after the post receipt. Only the
 // stamp can be retried. Recover it even when that clear resets the type.
 expect(screen.queryByRole('button', { name: 'Remove video' })).toBeNull();
 expect(screen.queryByRole('button', { name: 'Replace attached video' })).toBeNull();
 expect(screen.queryByRole('button', { name: 'Add photo or video' })).toBeNull();
 expect(screen.queryByText('Post Update')).toBeNull();
 expect(done).not.toHaveBeenCalled();
 await fireEvent.press(screen.getByRole('button', { name: 'Retry recording stamp' }));
 await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
 expect(uploadMedia).toHaveBeenCalledTimes(1);
 expect(mockPostCreate).toHaveBeenCalledTimes(1);
 expect(issueRecordingStamp).toHaveBeenCalledTimes(2);
 expect(issueRecordingStamp).toHaveBeenLastCalledWith(expect.any(Object), 'post', 'post');
 expect(done).toHaveBeenCalledTimes(1);
});

it.each(['done', 'unmount'])('closes a confirmed post once or ignores a later stamp result after %s', async mode => {
  tagCameraResult();
  const onClose = jest.fn();
  const onSuccess = jest.fn();
  jest.mocked(issueRecordingStamp).mockRejectedValueOnce(new Error('offline'));
  const view = await render(<UnifiedPostComposer onClose={onClose} onSuccess={onSuccess} />);
  await fireEvent.press(screen.getByText('Post Update'));
  await fireEvent.press(screen.getByRole('button', { name: 'Add photo or video' }));
  await fireEvent.press(screen.getByRole('checkbox'));
  await fireEvent.press(screen.getAllByText('Post Update').slice(-1)[0]!);
  const retry = await screen.findByRole('button', {name: 'Retry recording stamp'});
  if (mode === 'done') {
    const done = screen.getByRole('button', {name: 'Done'});
    await act(async () => { void fireEvent.press(done); void fireEvent.press(done); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(issueRecordingStamp).toHaveBeenCalledTimes(1);
  } else {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    jest.mocked(issueRecordingStamp).mockImplementationOnce(async () => { await pending; return stamp; });
    await act(async () => { void fireEvent.press(retry); void fireEvent.press(retry); });
    expect(issueRecordingStamp).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', {name: 'Retry recording stamp'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Done'})).toBeNull();
    await view.unmount();
    await act(async () => { release(); await pending; });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  }
  expect(uploadMedia).toHaveBeenCalledTimes(1);
  expect(mockPostCreate).toHaveBeenCalledTimes(1);
});

it('checks a lost publication reply without re-uploading, reposting or issuing a stamp early', async () => {
  tagCameraResult();
  const posted = jest.fn();
  const close = jest.fn();
  jest.mocked(createStory).mockResolvedValueOnce({ ok: false, uncertain: true, message: 'offline' } as any);
  await render(<StoryComposer visible onPosted={posted} onClose={close} />);
  await fireEvent.press(screen.getByTestId('test-device-picker'));
  await fireEvent.press(screen.getByRole('checkbox'));
  await fireEvent.press(screen.getByText('Share'));
  expect(issueRecordingStamp).not.toHaveBeenCalled();
  expect(posted).not.toHaveBeenCalled();
  expect(screen.queryByText('Share')).toBeNull();
  jest.mocked(confirmStoryPublication).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'original' } as any);
  await fireEvent.press(screen.getByText('Check status'));
  expect(posted).not.toHaveBeenCalled();
  expect(issueRecordingStamp).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Check status'));
  expect(confirmStoryPublication).toHaveBeenCalledWith(jest.mocked(createStory).mock.calls[0][0], mockOwner);
  expect(uploadMedia).toHaveBeenCalledTimes(1);
  expect(createStory).toHaveBeenCalledTimes(1);
  expect(issueRecordingStamp).toHaveBeenCalledWith(expect.any(Object), 'story', 'original');
  expect(posted).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
it('a changed session during a gallery upload never posts under a new account', async () => {
  jest.mocked(uploadStoryMedia).mockImplementationOnce(async () => {
    mockOwner.isCurrent = () => false;
    return 'post-media/creator-gallery/clip.mov';
  });
  await render(<StoryComposer visible onClose={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('test-device-picker'));
  await fireEvent.press(screen.getByText('Share'));
  expect(uploadStoryMedia).toHaveBeenCalled();
  expect(createStory).not.toHaveBeenCalled();
});

it('uses the explicitly selected crew after a failed trip read, with the same draft', async () => {
  jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
  jest.mocked(listMyTrips).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([
    { id: 'first', title: 'First trip' }, { id: 'second', title: 'Second trip', startDate: '2026-12-31' },
  ] as any);
  await render(<StoryComposer visible onClose={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('test-device-picker'));
  expect(listMyTrips).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Public'));
  await fireEvent.press(screen.getByText('Trip Crew'));
  expect(createStory).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Could not load trips. Try again'));
  await fireEvent.press(screen.getByText('Second trip'));
  expect(screen.getByText('Second trip · 2026-12-31')).toBeTruthy();
  await fireEvent.press(screen.getByText('Share'));
  expect(createStory).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'trip_crew', tripId: 'second' }), mockOwner, expect.any(String));
});

describe('Story confirmation after reopening', () => {
  async function interrupt(camera = false) {
    if (camera) tagCameraResult();
    else jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
    jest.mocked(createStory).mockResolvedValueOnce({ok:false,uncertain:true,message:'lost'});
    const view = await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    if (camera) await fireEvent.press(screen.getByRole('checkbox'));
    await fireEvent.press(screen.getByText('Share'));
    expect(screen.getByText('Check status')).toBeTruthy();
    await view.unmount();
  }

  it('can finish a sealed upload after interruption with explicit consent and recover a lost stamp reply', async () => {
    const id = 'c52da031-10c9-445d-866c-e5daa4d38ae0';
    const proof = id + '.' + 'x'.repeat(43);
    const url = 'post-media/creator/capture-stamps/' + id + '.mov';
    bindCameraRecording({captureToken: proof, expiresAt: new Date(Date.now()+60000).toISOString(), owner: mockOwner}, mockAsset, mockAsset);
    jest.mocked(uploadMedia).mockResolvedValueOnce({ok:true, url, mediaType:'video/quicktime', captureAccepted:true});
    jest.mocked(createStory).mockResolvedValueOnce({ok:false, uncertain:true, message:'lost'});
    const first = await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    await fireEvent.press(screen.getByRole('checkbox'));
    await fireEvent.press(screen.getByText('Share'));
    await first.unmount();
    const posted = jest.fn();
    const second = await render(<StoryComposer visible onClose={jest.fn()} onPosted={posted} />);
    jest.mocked(confirmStoryPublication).mockResolvedValue({id:'story'} as any);
    jest.mocked(readRecordingStamp).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({...stamp,targetType:'story',targetId:'story'});
    jest.mocked(retryUploadedStoryStamp).mockRejectedValueOnce(new Error('offline'));
    await fireEvent.press(await screen.findByText('Check status'));
    expect(retryUploadedStoryStamp).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByText('Retry stamp'));
    expect(retryUploadedStoryStamp).toHaveBeenCalledWith(mockOwner,url,'story',proof);
    expect(posted).not.toHaveBeenCalled();
    await second.unmount();
    await render(<StoryComposer visible onClose={jest.fn()} onPosted={posted} />);
    await fireEvent.press(await screen.findByText('Check status'));
    expect(retryUploadedStoryStamp).toHaveBeenCalledTimes(1);
    expect(issueRecordingStamp).not.toHaveBeenCalled();
    expect(uploadMedia).toHaveBeenCalledTimes(1);
    expect(createStory).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenCalledTimes(1);
    expect(checks()).toHaveLength(0);
  });

  it('keeps the original checkpoint if the session ends during a status read', async () => {
    await interrupt();
    const posted = jest.fn();
    await render(<StoryComposer visible onClose={jest.fn()} onPosted={posted} />);
    jest.mocked(confirmStoryPublication).mockImplementationOnce(async () => {
      mockOwner.isCurrent = () => false;
      return {id:'original'} as any;
    });
    await fireEvent.press(await screen.findByText('Check status'));
    expect(posted).not.toHaveBeenCalled();
    expect(checks()).toHaveLength(1);
  });

  it('a second open editor checks the first uncertain share before uploading anything else', async () => {
    jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
    jest.mocked(createStory).mockResolvedValueOnce({ok:false, uncertain:true, message:'lost'});
    await render(<><StoryComposer visible onClose={jest.fn()} /><StoryComposer visible onClose={jest.fn()} /></>);
    const [one,two] = screen.getAllByTestId('test-device-picker');
    await fireEvent.press(one!);
    await fireEvent.press(two!);
    await fireEvent.press(screen.getAllByText('Share')[0]!);
    await fireEvent.press(screen.getByText('Share'));
    expect(screen.getAllByText('Check status')).toHaveLength(2);
    expect(uploadStoryMedia).toHaveBeenCalledTimes(1);
    expect(createStory).toHaveBeenCalledTimes(1);
    expect(checks()).toHaveLength(1);
  });

  it('restores editing after an authoritative refusal and clears the check', async () => {
    jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
    jest.mocked(createStory).mockResolvedValueOnce({ok:false, message:'refused'});
    await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    await fireEvent.press(screen.getByText('Share'));
    expect(createStory).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Share')).toBeTruthy();
    expect(checks()).toHaveLength(0);
  });

  it('writes the original audience before submitting and only reads after a remount', async () => {
    jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
    let stored = false;
    jest.mocked(createStory).mockImplementationOnce(async () => {
      stored = checks().length === 1;
      return {ok:false,uncertain:true,message:'offline'};
    });
    const first = await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    await fireEvent.press(screen.getByText('Public'));
    await fireEvent.press(screen.getByText('Close Friends'));
    await fireEvent.press(screen.getByText('Hide viewer list'));
    await fireEvent.press(screen.getByText('Share'));
    expect(stored).toBe(true);
    const original = jest.mocked(createStory).mock.calls[0][0];
    expect(original).toMatchObject({closeFriendsOnly:true,hideViewerList:true});
    expect(JSON.stringify(checks()[0])).not.toMatch(/file:|https?:|access_token|captureToken/);
    await first.unmount();
    const posted = jest.fn();
    await render(<StoryComposer visible onPosted={posted} onClose={jest.fn()} />);
    expect(screen.queryByText('Share')).toBeNull();
    expect(screen.queryByTestId('test-device-picker')).toBeNull();
    expect(confirmStoryPublication).not.toHaveBeenCalled();
    jest.mocked(confirmStoryPublication).mockResolvedValueOnce(null).mockResolvedValueOnce({id:'original'} as any);
    await fireEvent.press(await screen.findByText('Check status'));
    expect(posted).not.toHaveBeenCalled();
    expect(checks()).toHaveLength(1);
    await fireEvent.press(screen.getByText('Check status'));
    expect(confirmStoryPublication).toHaveBeenCalledWith(original,mockOwner);
    expect(uploadStoryMedia).toHaveBeenCalledTimes(1);
    expect(createStory).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenCalledTimes(1);
    expect(checks()).toHaveLength(0);
  });

  it('restores the warning when the same account signs in again, and never for another account', async () => {
    await interrupt();
    const original = mockOwner.ownerId;
    Object.assign(mockOwner, { ownerId: 'other', sessionId: 'other-login' });
    const other = await render(<StoryComposer visible onClose={jest.fn()} />);
    expect(await screen.findByText('Share')).toBeTruthy();
    expect(screen.queryByText('Check status')).toBeNull();
    await other.unmount();
    Object.assign(mockOwner, { ownerId: original, sessionId: 'next' });
    await render(<StoryComposer visible onClose={jest.fn()} />);
    expect(await screen.findByText('Check status')).toBeTruthy();
    expect(screen.queryByText('Share')).toBeNull();
    // Restoring only reads the device. The server is asked after an explicit choice.
    expect(confirmStoryPublication).not.toHaveBeenCalled();
    expect(checks()).toHaveLength(1);
  });

  it('retains unreadable progress and offers a read retry before allowing a new publication', async () => {
    await interrupt();
    keychain.getItemAsync.mockRejectedValueOnce(new Error('locked'));
    await render(<StoryComposer visible onClose={jest.fn()} />);
    expect(screen.queryByText('Share')).toBeNull();
    await fireEvent.press(await screen.findByText('Retry saved check'));
    expect(await screen.findByText('Check status')).toBeTruthy();
    expect(createStory).toHaveBeenCalledTimes(1);
  });

  it('does not submit if saving the pending check fails', async () => {
    disk.failSql = 'INSERT';
    jest.mocked(uploadStoryMedia).mockResolvedValueOnce('post-media/creator/gallery.mov');
    await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    await fireEvent.press(screen.getByText('Share'));
    expect(createStory).not.toHaveBeenCalled();
    expect(screen.getByText('Share')).toBeTruthy();
  });

  it('after an unconfirmed stamp, rechecks only the original story and reads the issued stamp before retry', async () => {
    tagCameraResult();
    jest.mocked(issueRecordingStamp).mockRejectedValueOnce(new Error('offline'));
    const view = await render(<StoryComposer visible onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('test-device-picker'));
    await fireEvent.press(screen.getByRole('checkbox'));
    await fireEvent.press(screen.getByText('Share'));
    expect(screen.getByText('Retry stamp')).toBeTruthy();
    await view.unmount();
    const posted = jest.fn();
    await render(<StoryComposer visible onPosted={posted} onClose={jest.fn()} />);
    jest.mocked(confirmStoryPublication).mockResolvedValueOnce({id:'wrong'} as any).mockResolvedValueOnce({id:'story'} as any);
    jest.mocked(readRecordingStamp).mockResolvedValueOnce({...stamp,targetType:'story',targetId:'story'});
    await fireEvent.press(await screen.findByText('Check status'));
    expect(readRecordingStamp).not.toHaveBeenCalled();
    expect(posted).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Check status'));
    expect(readRecordingStamp).toHaveBeenCalledWith(mockOwner,'story','story');
    expect(retryUploadedStoryStamp).not.toHaveBeenCalled();
    expect(posted).toHaveBeenCalledTimes(1);
    expect(issueRecordingStamp).toHaveBeenCalledTimes(1);
    expect(createStory).toHaveBeenCalledTimes(1);
  });
});

describe('a retry that is answered with a post that is gone by now', () => {
  it.each([
    ['deleted', { status: 'deleted' }, 'This post was deleted'],
    ['hidden', { status: 'hidden' }, 'This post is hidden'],
    ['cancelled', { status: 'active', postStatus: 'canceled' }, 'This post was cancelled'],
    ['taken down', { status: 'active', postStatus: 'private' }, 'This post was taken down'],
  ])('says that it was %s and asks for no recording stamp', async (_why, now, title) => {
    tagCameraResult();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const onClose = jest.fn();
    // The server refuses a stamp for a post that is not live.
    jest.mocked(issueRecordingStamp).mockRejectedValue(new Error('capture_refused'));
    mockPostCreate.mockResolvedValueOnce({ ok: false, errorKind: 'network_unreachable' })
      .mockResolvedValueOnce({ ok: true, data: { id: 'post', visibility: 'public', ...now } });
    try {
      await render(<UnifiedPostComposer onClose={onClose} initialText="New clip" />);
      await fireEvent.press(screen.getByRole('button', { name: 'Add photo or video' }));
      await fireEvent.press(screen.getByRole('checkbox'));
      const send = () => fireEvent.press(screen.getAllByText('Post Update').slice(-1)[0]!);
      await send();
      await screen.findByText('Network unavailable. Try again.');
      await send();
      await waitFor(() => expect(mockPostCreate).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(alert.mock.calls.map(([said]) => said)).toEqual([title]));
      expect(screen.queryByText(/Published/)).toBeNull();
      expect(issueRecordingStamp).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally { alert.mockRestore(); }
  });
});
