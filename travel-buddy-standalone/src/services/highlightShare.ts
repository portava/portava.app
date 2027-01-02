/**
 * Shares the file of somebody else's highlight.
 *
 * A share sheet takes a file on the device, and a highlight only has an address. So the file is fetched and looked at
 * first, and then handed over under a neutral name. Until it is whole and checked it is only in memory: a refusal, a
 * broken connection or a change of mind leaves nothing in the cache.
 *
 * What a phone and a browser do differently is passed in (highlightShareDevice.ts), so all of this runs in a test.
 */
import { answeredElsewhere } from '../lib/answerAddress.ts';
import { keepPictureAndSound, mediaKindOf, type MediaKind } from '../lib/media/mediaBytes.ts';
import { requestDeadline } from '../lib/requestDeadline.ts';
import type { MediaRequestSource } from './mediaRequestSource.ts';

export type HighlightShareProblem =
  | 'no_sharing' | 'browser' | 'gone' | 'offline' | 'too_slow' | 'unusable' | 'location' | 'not_saved' | 'sheet';

export class NotShared extends Error {
  problem: HighlightShareProblem;
  constructor(problem: HighlightShareProblem) {
    super(problem);
    this.problem = problem;
  }
}

export type HighlightShareResult =
  /** The share sheet was open and has closed. Whether something was sent is not known. */
  | { state: 'closed' }
  | { state: 'cancelled' }
  | { state: 'failed'; problem: HighlightShareProblem }
  /** Ready, but the browser opens its share sheet only shortly after a press. To be called in one. */
  | { state: 'press_again'; open: () => Promise<HighlightShareResult> };

export interface ShareableFile {
  /** Settles when the share sheet has closed. An iPhone does not always say so. */
  open(): Promise<'closed' | 'press_again'>;
  remove(): Promise<void>;
}

/** Everything here may reject with NotShared and the reason. */
export interface HighlightShareDevice {
  ready(video: boolean): Promise<void>;
  /** The address the viewer reads the file from. `again`: the last one was refused. */
  source(mediaUrl: string, again: boolean): Promise<MediaRequestSource>;
  /** Has to obey `redirect: 'error'`. */
  fetch(uri: string, init: RequestInit): Promise<Response>;
  /** Puts it where the share sheet can take it. A picture is written anew, without what it says about place and camera. */
  save(bytes: Uint8Array, kind: MediaKind): Promise<ShareableFile>;
  /** Resolves once the app is in front. */
  inFront(signal: AbortSignal): Promise<void>;
  /** Removes files of earlier shares that nobody can still be reading. */
  sweep(): Promise<void>;
}

/** From the press until the share sheet opens. */
export const HIGHLIGHT_SHARE_LIMIT_MS = 60_000;
/** The server stores nothing larger (lib/mediaPipeline.ts there). */
const LARGEST = 100 * 1024 * 1024;
/** What a server says when an address or a login has run out, and also when there is no right. */
const MAY_HAVE_RUN_OUT = [400, 401, 403, 410];

type Budget = ReturnType<typeof requestDeadline>;
const online = <T>(budget: Budget, work: () => Promise<T>): Promise<T> =>
  budget.wait(() => work().catch(() => { throw new NotShared('offline'); }));

async function download(mediaUrl: string, device: HighlightShareDevice, budget: Budget): Promise<Uint8Array> {
  for (const again of [false, true]) {
    const source = await budget.wait(() => device.source(mediaUrl, again));
    const response = await online(budget, () => device.fetch(source.uri, {
      // The login goes along only to our own server, and a redirect could take it elsewhere.
      headers: source.headers, redirect: source.headers ? 'error' : 'follow',
      credentials: 'omit', cache: 'no-store', signal: budget.signal,
    }));
    if (source.headers && answeredElsewhere(response, source.uri)) throw new NotShared('unusable');
    if (response.status === 200) return read(response, budget);
    void response.body?.cancel().catch(() => {});
    if (!MAY_HAVE_RUN_OUT.includes(response.status)) throw new NotShared(response.status === 404 ? 'gone' : 'unusable');
  }
  throw new NotShared('gone');
}

async function read(response: Response, budget: Budget): Promise<Uint8Array> {
  const stated = Number(response.headers.get('content-encoding') ? 0 : response.headers.get('content-length'));
  if (!response.body || stated > LARGEST) throw new NotShared('unusable');
  const reader = response.body.getReader();
  // One block of the stated size. Kept in parts and then put together, a video would be in the memory twice.
  let whole = new Uint8Array(stated || 1_000_000), size = 0;
  try {
    for (;;) {
      const { done, value } = await online(budget, () => reader.read());
      if (done) break;
      if (size + value.length > LARGEST) throw new NotShared('unusable');
      if (size + value.length > whole.length) {
        const larger = new Uint8Array(2 * (size + value.length));
        larger.set(whole);
        whole = larger;
      }
      whole.set(value, size);
      size += value.length;
    }
  } finally { void reader.cancel().catch(() => {}); }
  // Android can report a connection that broke off as the end. Where no size was stated, as on some foreign servers, that stays unseen.
  if (stated && size !== stated) throw new NotShared('offline');
  return size === whole.length ? whole : whole.slice(0, size);
}

/** One run for one highlight. `signal` ends it. `onSheet` is told right before the share sheet is asked for. */
export async function shareHighlight(
  highlight: { mediaUrl: string; mediaType: string },
  { signal, onSheet }: { signal: AbortSignal; onSheet: () => void },
  device: HighlightShareDevice,
  limitMs = HIGHLIGHT_SHARE_LIMIT_MS,
): Promise<HighlightShareResult> {
  const ended = new AbortController();
  const end = () => ended.abort();
  if (signal.aborted) end(); else signal.addEventListener('abort', end);
  const budget = requestDeadline(limitMs, ended.signal);
  let saving: Promise<ShareableFile> | null = null;
  let file: ShareableFile;
  try {
    await budget.wait(() => device.ready((highlight.mediaType ?? '').startsWith('video')));
    void device.sweep().catch(() => {});
    const bytes = await download(highlight.mediaUrl, device, budget);
    const kind = mediaKindOf(bytes);
    if (!kind) throw new NotShared('unusable');
    if (kind.video && !keepPictureAndSound(bytes)) throw new NotShared('location');
    file = await budget.wait(() => (saving = device.save(bytes, kind)));
    await budget.wait(() => device.inFront(budget.signal));
    if (signal.aborted) throw new Error('ended'); // nothing waits between this look and the sheet
  } catch (error) {
    const late = budget.signal.aborted || (error as Error)?.name === 'TimeoutError';
    end(); // what is still on its way need not come any more
    // Also what is only just being written goes, as soon as it is there.
    void (saving as Promise<ShareableFile> | null)?.then((written) => written.remove()).catch(() => {});
    if (signal.aborted) return { state: 'cancelled' };
    return { state: 'failed', problem: late ? 'too_slow' : error instanceof NotShared ? error.problem : 'unusable' };
  } finally { budget.dispose(); signal.removeEventListener('abort', end); }
  onSheet();
  return openSheet(file, false);
}

/** From here on somebody else may be reading the file, so it stays until a later sweep(). */
async function openSheet(file: ShareableFile, again: boolean): Promise<HighlightShareResult> {
  try {
    if (await file.open() === 'closed') return { state: 'closed' };
    if (!again) return { state: 'press_again', open: () => openSheet(file, true) };
    throw new NotShared('browser');
  } catch (error) {
    await file.remove().catch(() => {}); // nobody got it
    return { state: 'failed', problem: error instanceof NotShared ? error.problem : 'sheet' };
  }
}

/** All words of this, in one place. */
export const HIGHLIGHT_SHARE_TEXTS: Readonly<Record<HighlightShareProblem | 'press_again', { title: string; message?: string }>> = {
  no_sharing: { title: 'Sharing not available on this device' },
  browser: { title: 'Could not share', message: 'This browser cannot share this photo or video. You can do it in the app on your phone.' },
  gone: { title: 'Could not share', message: 'This photo or video is not available.' },
  offline: { title: 'Could not share', message: 'Please check your connection and try again.' },
  too_slow: { title: 'Could not share', message: 'This took too long. Please check your connection and try again.' },
  unusable: { title: 'Could not share', message: 'This photo or video could not be loaded. Please try again later.' },
  location: { title: 'Could not share', message: 'This video may say where it was filmed, so it cannot be shared.' },
  not_saved: { title: 'Could not share', message: 'It could not be saved on this device. Please check that there is enough free space.' },
  sheet: { title: 'Could not share', message: 'Sharing did not open. Please try again.' },
  press_again: { title: 'Ready to share', message: 'Press Share once more to choose where to send it.' },
};
/** Only heard, by somebody who cannot see the turning sign. */
export const HIGHLIGHT_SHARE_STARTED = 'Getting it ready to share';
export const HIGHLIGHT_SHARE_BUTTONS = { cancel: 'Cancel', share: 'Share' } as const;
