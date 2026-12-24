import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts'; import { markSignInMissing, signInMissing } from './signInMissing.ts'; import { answeredElsewhere } from '../lib/answerAddress.ts'; import { tr } from '../i18n/index.ts';

export interface OwnedApiContext {
  owner?: MessagingOwnerRequest;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}

export function ownedApiEndpoint(path:string){
  const raw = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  if (!raw || /[\s\\?#@]/.test(raw)) throw new Error(tr('ui.aSecureApiOriginRequired'));
  const base = new URL(raw);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || !path.startsWith('/api/')) throw new Error(tr('ui.invalidApiEndpoint'));
  const endpoint = new URL(path, base);
  if (endpoint.origin !== base.origin || endpoint.hash || /[\\]/.test(path)) throw new Error(tr('ui.invalidApiEndpoint'));
  return endpoint;
}

/** Only local failures before fetch can prove that no request went out. */
export class RequestNotSentError extends Error {}
export const requestNotSent = (error: unknown) => error instanceof RequestNotSentError;

/** One initiating session and deadline for token, headers and body decoding. */
export async function fetchOwnedApi(path: string, options: OwnedApiContext & { method?: string; body?: object; headers?: Record<string, string>; timeoutMs?: number; /** Asked once, right before it leaves the phone; an answer to one that has left is still read. */ mayLeave?: () => boolean } = {}): Promise<Pick<Response, 'ok' | 'status' | 'json'> & { headers?: Pick<Headers, 'get'>; timeToHeadersMs?: number }> {
  const owner = options.owner ?? captureMessagingOwnerRequest();
  const controller = new AbortController();
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  const current = () => {
    if (!owner?.isCurrent() || options.isCurrent?.() === false || options.signal?.aborted || controller.signal.aborted || Date.now() >= deadline) {
      controller.abort();
      throw new Error(tr('ui.thisRequestEndedReopenItemTryAgain'));
    }
  };
  async function bounded<T>(work: () => Promise<T>): Promise<T> {
    current();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectCancelled: (reason: Error) => void = () => {};
    const cancel = () => { controller.abort(); rejectCancelled(new Error(tr('ui.requestCancelled'))); };
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectCancelled = reject;
        options.signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error(tr('ui.requestTimedOutTryAgain')), { name: 'TimeoutError' })); }, Math.max(1, deadline - Date.now()));
      });
      const result = await Promise.race([cancelled, work()]);
      current();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }
  }
  let dispatchedAt: number | undefined;
  let endpoint: URL;
  let response: Response;
  try {
    current();
    endpoint = ownedApiEndpoint(path);
    // Qualification only. Keep identifiers, URLs and token contents out of the trace.
    let started: number | undefined;
    if (typeof __DEV__ !== 'undefined' && __DEV__ && process.env.EXPO_PUBLIC_TRACE_TOKEN_WAIT === '1') {
      try { started = performance.now(); } catch { /* timing is optional */ }
    }
    let token: Awaited<ReturnType<typeof messagingOwnerToken>> | undefined;
    try {
      token = await bounded(() => messagingOwnerToken(owner!, { keepWithoutToken: true }));
    } finally {
      if (started !== undefined) {
        try {
          performance.measure(token ? 'rumazi.token.ready' : 'rumazi.token.unavailable', {
            start: started, end: performance.now(),
          });
        } catch { /* a missing or unsupported profiler cannot change dispatch */ }
      }
    }
    if (!token) throw markSignInMissing(new Error(tr('ui.signAgainContinue'))); if (options.mayLeave?.() === false) throw new Error(tr('ui.requestCancelled'));
    const init: RequestInit = {
      method: options.method ?? 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      headers: { ...options.headers, Authorization: `Bearer ${token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    };
    response = await bounded(() => {
      dispatchedAt = Date.now();
      return fetch(endpoint.href, init);
    });
  } catch (error) {
    if (dispatchedAt !== undefined) throw error;
    const unsent = new RequestNotSentError(error instanceof Error ? error.message : tr('ui.requestFailed')); if (error instanceof Error) unsent.name = error.name; // who asks whether it was a time-out looks at the name, not at the words
    throw signInMissing(error) ? markSignInMissing(unsent) : unsent;
  }
  // Compare the transport's final URL directly with the exact URL we sent; a
  // changed destination still fails closed. What a phone does to that URL, and
  // why response.url is never parsed again, stands with the shared check in
  // lib/answerAddress.ts.
  const timeToHeadersMs = Date.now() - dispatchedAt!;
  if (answeredElsewhere(response, endpoint.href)) throw new Error(tr('ui.apiRequestRedirected'));
  return { ok: response.ok, status: response.status, headers: response.headers, timeToHeadersMs, json: () => bounded(() => response.json()) };
}
