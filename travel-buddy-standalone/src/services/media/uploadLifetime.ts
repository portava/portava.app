import type { MessagingOwnerRequest } from '../observedOwnerSnapshot.ts';

export type UploadLifetimeEnd = 'user' | 'session' | 'disposed';
/** One job's lifetime. Account changes pause recovery; explicit cancellation is terminal. */
export interface UploadLifetime {
  readonly owner: MessagingOwnerRequest;
  readonly signal: AbortSignal;
  readonly key: string;
  /** Why it ended, or null while live. Never read `signal.reason`: React Native's AbortController drops the argument. */
  endedBy(): UploadLifetimeEnd | null;
  isCurrent(): boolean;
  cancel(): void;
  dispose(): void;
}
let sequence = 0;
export function createUploadLifetime(owner: MessagingOwnerRequest, observe?: (check: () => void) => () => void, jobId?: string): UploadLifetime {
  const controller = new AbortController();
  let ended: UploadLifetimeEnd | null = null;
  // Recorded before aborting: abort listeners run synchronously and read it.
  const end = (by: UploadLifetimeEnd) => {
    if (ended !== null) return;
    ended = by;
    controller.abort(by);
  };
  const check = () => { if (!owner.isCurrent()) end('session'); };
  const unsubscribe = observe?.(check);
  // Session and scope subscriptions invoke check; stage boundaries also verify
  // the owner. Never run an idle polling timer for an upload lifetime.
  check();
  return {
    owner, signal: controller.signal,
    key: jobId ? `upload_${jobId}` : `upload_${Date.now().toString(36)}_${++sequence}`,
    endedBy: () => ended,
    isCurrent: () => owner.isCurrent(),
    cancel: () => end(owner.isCurrent() ? 'user' : 'session'),
    dispose: () => { unsubscribe?.(); end('disposed'); },
  };
}
