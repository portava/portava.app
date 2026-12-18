import type { MessagingOwnerRequest } from '../observedOwnerSnapshot.ts';

/** One job's lifetime. Account changes pause recovery; explicit cancellation is terminal. */
export interface UploadLifetime {
  readonly owner: MessagingOwnerRequest;
  readonly signal: AbortSignal;
  readonly key: string;
  readonly abortReason: 'user' | 'session' | 'disposed' | undefined;
  isCurrent(): boolean;
  cancel(): void;
  dispose(): void;
}
let sequence = 0;
export function createUploadLifetime(owner: MessagingOwnerRequest, observe?: (check: () => void) => () => void, jobId?: string): UploadLifetime {
  const controller = new AbortController();
  // Some React Native runtimes dispatch abort without exposing signal.reason.
  // Set the first cause before listeners run, even if dispose follows cancel.
  let abortReason: UploadLifetime['abortReason'];
  const abort = (reason: NonNullable<UploadLifetime['abortReason']>) => {
    if (abortReason !== undefined) return;
    abortReason = reason;
    controller.abort(reason);
  };
  const check = () => { if (!owner.isCurrent()) abort('session'); };
  const unsubscribe = observe?.(check);
  // Session and scope subscriptions invoke check; stage boundaries also verify
  // the owner. Never run an idle polling timer for an upload lifetime.
  check();
  return {
    owner, signal: controller.signal,
    get abortReason() { return abortReason; },
    key: jobId ? `upload_${jobId}` : `upload_${Date.now().toString(36)}_${++sequence}`,
    isCurrent: () => owner.isCurrent(),
    cancel: () => abort(owner.isCurrent() ? 'user' : 'session'),
    dispose: () => { unsubscribe?.(); abort('disposed'); },
  };
}
