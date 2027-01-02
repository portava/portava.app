import type { FsLike } from './backgroundTransfer.ts';
import type { UploadLifetime } from './uploadLifetime.ts';

type Task = ReturnType<FsLike['createUploadTask']>;

// iOS schedules a new background URLSession transfer started from a background
// callback at its discretion. Use a short part of that callback window to send
// replacement URLs on the default session. A slow or offline attempt must give
// the file back to the background session before we delete its staged copy.
const RENEWAL_WINDOW_MS = 10_000;

export function iosUploadTask(
  make: (immediate: boolean) => Task,
  immediate: boolean,
  lifetime?: UploadLifetime,
): Task {
  let task: Task | undefined;
  let cancelled = false;
  const cancelAsync = async () => {
    cancelled = true;
    await task?.cancelAsync?.();
  };
  const abort = () => { void cancelAsync().catch(() => {}); };
  const check = () => {
    if (cancelled || (lifetime && (!lifetime.isCurrent() || lifetime.signal.aborted))) {
      throw new Error('Upload session changed');
    }
  };

  return {
    cancelAsync,
    async uploadAsync() {
      check();
      lifetime?.signal.addEventListener('abort', abort);
      try {
        if (immediate) {
          const first = task = make(true);
          const timer = setTimeout(() => { void first.cancelAsync?.().catch(() => {}); }, RENEWAL_WINDOW_MS);
          try {
            // Wait for settlement even after timeout. Never race two writers to
            // the same part, and keep real HTTP outcomes for the retry policy.
            const response = await first.uploadAsync().catch(() => null);
            check();
            if (response) return response;
          } finally {
            clearTimeout(timer);
          }
        }
        check();
        task = make(false);
        return await task.uploadAsync();
      } finally {
        lifetime?.signal.removeEventListener('abort', abort);
      }
    },
  };
}
