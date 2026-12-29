import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { HighlightComposer } from '../HighlightComposer.tsx';
import { uploadMedia } from '../../services/media.ts';
import { createHighlight } from '../../services/highlights.ts';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';

let mockPick: ((asset: unknown) => void) | undefined;
let mockCurrent = true;
const mockOwner = { ownerId: 'me', sessionId: 'session', isCurrent: () => mockCurrent, invalidate: jest.fn() };
// NOTE: the test mounts the full draft and controls only the device picker and network/session boundaries.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
jest.mock('../../hooks/usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => 'me:session' }));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner }));
// NOTE: delayed posting is off here; delayedPostingComposers.component.test.tsx has the other answers.
jest.mock('../../hooks/compass/useDelayedPosting.ts', () => ({ useDelayedPosting: () => 'off' }));
jest.mock('../../services/media.ts', () => ({ ...jest.requireActual('../../services/media.ts'), uploadMedia: jest.fn() }));
jest.mock('../../services/highlights.ts', () => ({ ...jest.requireActual('../../services/highlights.ts'), createHighlight: jest.fn() }));
// NOTE: replace the native source sheet so tests can return a particular camera clip without launching the camera.
jest.mock('../ui/MediaPickerButton.tsx', () => ({ MediaPickerButton: ({ composer }: any) => { mockPick = composer.onPickResult; return null; } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: lifetime catalog reads are outside the upload/publish retry fixture.
jest.mock('../../features/highlights/HighlightLifetimePicker.tsx', () => ({ HighlightLifetimePicker: () => null }));
// NOTE: the place search is a full-screen sheet with its own network reads; the stub reports whether it is open and hands back a place.
let mockPlace: { visible: boolean; onSelect: (p: any) => void } | undefined;
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (p: any) => { mockPlace = p; return null; } }));
const receipt = { ok: true, url: 'post-media/me/video.mov', mediaType: 'video/quicktime', thumbnailUrl: 'post-media/me/video.poster.jpg', durationSeconds: 7 };
const asset = { uri: 'file:///video.mov', type: 'video', mimeType: 'video/quicktime', duration: null, fileSize: 100 };
beforeEach(() => { jest.clearAllMocks(); mockCurrent = true; mockPick = undefined; });
async function pick() { await act(async () => mockPick!(asset)); }
it('publishes with verified duration and poster and retries the same publish without uploading the file again', async () => {
 const saved = jest.fn();
 jest.mocked(uploadMedia).mockResolvedValue(receipt);
 jest.mocked(createHighlight).mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' })
  .mockResolvedValueOnce({ ok: true, data: { id: 'highlight' } as any });
 await render(<HighlightComposer visible onClose={jest.fn()} onSuccess={saved} />);
 await pick(); await fireEvent.press(screen.getByText('Share Highlight'));
 await screen.findByText(/Upload complete. Couldn’t publish/);
 await fireEvent.press(screen.getByText('Share Highlight'));
 await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
 const calls = jest.mocked(createHighlight).mock.calls;
 expect(calls[0][0]).toMatchObject({ mediaUrl: receipt.url, mediaThumbnailUrl: receipt.thumbnailUrl, videoDurationSeconds: 7, mediaDurationSeconds: 7, operationId: expect.any(String) });
 expect(calls[1][0]).toEqual(calls[0][0]); expect(calls[0][1]).toBe(mockOwner);
 expect(uploadMedia).toHaveBeenCalledTimes(1);
});
it('never publishes after the picker owner is replaced during an upload', async () => {
 jest.mocked(uploadMedia).mockImplementationOnce(async () => { mockCurrent = false; return receipt; });
 await render(<HighlightComposer visible onClose={jest.fn()} />); await pick();
 await fireEvent.press(screen.getByText('Share Highlight'));
 expect(createHighlight).not.toHaveBeenCalled();
});
it('closing while it is shared stops that at once, without a question; before, a caption is asked about', async () => {
 const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
 let release!: (r: typeof receipt) => void;
 jest.mocked(uploadMedia).mockImplementationOnce((() => new Promise((done) => { release = done; })) as never);
 const onClose = jest.fn();
 await render(<HighlightComposer visible onClose={onClose} />); await pick();
 await fireEvent.changeText(screen.getByPlaceholderText('Add a caption…'), 'Sunset');
 await fireEvent.press(screen.getByLabelText('Close new highlight'));
 expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
 expect(onClose).not.toHaveBeenCalled();
 await act(async () => { alert.mock.calls[0]![2]![0]!.onPress!(); });
 await act(async () => { void fireEvent.press(screen.getByText('Share Highlight')); });
 await fireEvent.press(screen.getByLabelText('Close new highlight'));
 expect(alert).toHaveBeenCalledTimes(1);
 expect(onClose).toHaveBeenCalledTimes(1);
 await act(async () => { release(receipt); });
 expect(createHighlight).not.toHaveBeenCalled();
 alert.mockRestore();
});

// ── Close, Remove, Choose location and Clear location are four separate named actions ──────────────
// Close, Remove and Clear were unnamed icons, and Clear sat inside the location button, where a screen reader treats
// the outer button as one stop and never reaches what is inside it. Clear also ignored `submitting`.
describe('HighlightComposer — named controls', () => {
  const button = (name: string | RegExp) => screen.getByRole('button', { name });
  const place = { source: 'manual', name: 'An Bang', city: 'Hoi An', country: 'Vietnam' };
  const openComposer = async (onClose = jest.fn()) => { await render(<HighlightComposer visible onClose={onClose} />); return onClose; };
  const choosePlace = async () => { await act(async () => mockPlace!.onSelect(place)); };

  it('Close is named and dismisses once', async () => {
    const onClose = await openComposer();
    expectSeparateAction(button('Close new highlight'));
    await fireEvent.press(button('Close new highlight'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the tap-away area still closes but is not a second, unnamed stop', async () => {
    const onClose = await openComposer();
    const away = pressTargets().filter((n) => !spokenName(n));
    expect(away).toHaveLength(1);
    expect(away[0].props.accessible).toBe(false);
    expect(away[0].props.importantForAccessibility).toBe('no');
    await fireEvent.press(away[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Remove is named and takes the media out', async () => {
    await openComposer(); await pick();
    expectSeparateAction(button('Remove selected media'));
    await fireEvent.press(button('Remove selected media'));
    expect(screen.queryByRole('button', { name: 'Remove selected media' })).toBeNull();
    await fireEvent.press(screen.getByText('Share Highlight'));
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('choosing and clearing a location are separate, and clearing never opens the picker', async () => {
    await openComposer();
    expect(screen.queryByRole('button', { name: 'Clear location' })).toBeNull();
    await fireEvent.press(button('Add a location'));
    expect(mockPlace!.visible).toBe(true);
    await choosePlace();
    expect(mockPlace!.visible).toBe(false);
    expectSeparateAction(button('Change location, An Bang · Manual'));
    expectSeparateAction(button('Clear location'));
    await fireEvent.press(button('Clear location'));
    expect(mockPlace!.visible).toBe(false);
    expect(button('Add a location')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear location' })).toBeNull();
  });

  it('a submission in progress holds the media and the location, and its retry is the same publish', async () => {
    let finish!: (v: unknown) => void;
    jest.mocked(uploadMedia).mockImplementationOnce(() => new Promise<any>((r) => { finish = r; }));
    jest.mocked(createHighlight).mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' })
      .mockResolvedValueOnce({ ok: true, data: { id: 'highlight' } as any });
    await openComposer(); await pick(); await choosePlace();
    void fireEvent.press(screen.getByText('Share Highlight')); // not awaited: the upload it starts is still open
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    for (const name of ['Remove selected media', 'Change location, An Bang · Manual', 'Clear location']) {
      expect(screen.getByRole('button', { name, disabled: true })).toBeTruthy();
      await fireEvent.press(button(name));
    }
    expect(mockPlace!.visible).toBe(false);
    expect(button('Clear location')).toBeTruthy();
    await act(async () => { finish(receipt); });
    await screen.findByText(/Upload complete. Couldn’t publish/);
    expect(screen.getByRole('button', { name: 'Clear location', disabled: false })).toBeTruthy();
    await fireEvent.press(screen.getByText('Share Highlight'));
    await waitFor(() => expect(createHighlight).toHaveBeenCalledTimes(2));
    const calls = jest.mocked(createHighlight).mock.calls;
    expect(calls[0][0]).toMatchObject({ locationName: 'An Bang' });
    expect(calls[1][0]).toEqual(calls[0][0]);
    expect(uploadMedia).toHaveBeenCalledTimes(1);
  });

  it('a location cleared after a failed publish is a new publish of the same upload', async () => {
    jest.mocked(uploadMedia).mockResolvedValue(receipt);
    jest.mocked(createHighlight).mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' })
      .mockResolvedValueOnce({ ok: true, data: { id: 'highlight' } as any });
    await openComposer(); await pick(); await choosePlace();
    await fireEvent.press(screen.getByText('Share Highlight'));
    await screen.findByText(/Upload complete. Couldn’t publish/);
    await fireEvent.press(button('Clear location'));
    await fireEvent.press(screen.getByText('Share Highlight'));
    await waitFor(() => expect(createHighlight).toHaveBeenCalledTimes(2));
    const [first, second] = jest.mocked(createHighlight).mock.calls.map((c) => c[0]);
    expect(second).toMatchObject({ locationName: null, mediaUrl: first.mediaUrl });
    expect(second.operationId).not.toBe(first.operationId);
    expect(uploadMedia).toHaveBeenCalledTimes(1);
  });

  it('Close during a submission abandons it without publishing', async () => {
    let finish!: (v: unknown) => void;
    jest.mocked(uploadMedia).mockImplementationOnce(() => new Promise<any>((r) => { finish = r; }));
    const onClose = await openComposer(); await pick();
    void fireEvent.press(screen.getByText('Share Highlight'));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    await fireEvent.press(button('Close new highlight'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { finish(receipt); });
    expect(createHighlight).not.toHaveBeenCalled();
  });
});
/** Every host press target in the sheet, reachable by assistive technology or not. */
function pressTargets(): any[] {
  const found: any[] = [];
  const visit = (n: any) => { if (!n || typeof n !== 'object') return; if (n.props?.onResponderGrant && n.props.onClick) found.push(n); for (const c of n.children ?? []) visit(c); };
  visit(screen.root);
  return found;
}
function spokenName(n: any): string {
  if (typeof n === 'string') return n;
  return n.props?.accessibilityLabel ?? (n.children ?? []).map(spokenName).join('');
}
