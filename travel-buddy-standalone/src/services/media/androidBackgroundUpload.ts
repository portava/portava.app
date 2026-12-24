import type { FsLike, FsUploadResult } from './backgroundTransfer.ts';
import type { UploadLifetime } from './uploadLifetime.ts'; import { tr } from '../../i18n/index.ts';

type Progress = { id: string; totalBytesSent: number; totalBytesExpectedToSend: number };
export interface AndroidUploadModule {
  bindAsync(owner: string, origin: string): Promise<void>;
  wasCancelledAsync(owner: string): Promise<boolean>;
  cancelOwnerAsync(owner: string): Promise<void>;
  clearAsync(owner: string): Promise<void>;
  cancelAsync(id: string, owner: string): Promise<void>;
  uploadAsync(id: string, owner: string, url: string, uri: string, mime: string): Promise<FsUploadResult>;
  /** The language of the notice (src/lib/androidTexts.ts). Absent in builds from before the app had languages. */
  setLanguageAsync?(language: string): Promise<void>;
  addListener(event: 'onUploadProgress', listener: (p: Progress) => void): { remove(): void };
  addListener(event: 'onUploadCancelled', listener: (p: { owner: string }) => void): { remove(): void };
}
let serial = 0;
/** Native bridge adapter is pure/injectable so races are exercised without RN. */
export async function androidUploadTasks(native: AndroidUploadModule, lifetime: UploadLifetime, storageOrigin: string): Promise<FsLike['createUploadTask']> {
  const assertCurrent = () => {
    if (!lifetime.isCurrent() || lifetime.signal.aborted) throw new Error(tr('media.uploadSessionChanged'));
  };
  assertCurrent();
  const cancelled = native.addListener('onUploadCancelled', (p) => { if (p.owner === lifetime.key) lifetime.cancel(); });
  let cleared = false;
  const clear = () => {
    if (cleared) return;
    cleared = true;
    cancelled.remove();
    const stop = lifetime.endedBy() === 'user' ? native.cancelOwnerAsync(lifetime.key) : native.clearAsync(lifetime.key);
    void stop.catch(() => {});
  };
  lifetime.signal.addEventListener('abort', clear);
  try {
    if (await native.wasCancelledAsync(lifetime.key)) { lifetime.cancel(); throw new Error(tr('media.uploadCancelled2')); }
    assertCurrent();
    await native.bindAsync(lifetime.key, new URL(storageOrigin).origin);
    // An earlier abort can have cleared the engine before this bind actually ran.
    if (cleared) await native.clearAsync(lifetime.key).catch(() => {});
    assertCurrent();
    // A tap during binding can persist its receipt before the bridge has an owner.
    if (await native.wasCancelledAsync(lifetime.key)) { lifetime.cancel(); throw new Error(tr('media.uploadCancelled2')); }
    assertCurrent();
  } catch (error) {
    lifetime.signal.removeEventListener('abort', clear);
    clear();
    throw error;
  }
  return (url, uri, options, callback) => {
    const id = `put_${Date.now().toString(36)}_${++serial}`;
    let started = false;
    return {
      async uploadAsync() {
        if (started) throw new Error('Upload task already started'); // i18n-ignore: a mistake in our own code, no person sees it
        started = true;
        assertCurrent();
        const subscription = native.addListener('onUploadProgress', (p) => {
          if (p.id === id && lifetime.isCurrent() && !lifetime.signal.aborted) callback?.(p);
        });
        try {
          const result = await native.uploadAsync(id, lifetime.key, url, uri, options.headers['Content-Type'] ?? 'application/octet-stream');
          assertCurrent();
          return result;
        } finally { subscription.remove(); }
      },
      cancelAsync: () => native.cancelAsync(id, lifetime.key),
    };
  };
}
