import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';

export interface OwnedApiContext {
  owner?: MessagingOwnerRequest;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}

export function ownedApiEndpoint(path:string){
  const raw = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  if (!raw || /[\s\\?#@]/.test(raw)) throw new Error('A secure API origin is required.');
  const base = new URL(raw);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || !path.startsWith('/api/')) throw new Error('Invalid API endpoint.');
  const endpoint = new URL(path, base);
  if (endpoint.origin !== base.origin || endpoint.hash || /[\\]/.test(path)) throw new Error('Invalid API endpoint.');
  return endpoint;
}

/** True only when the request failed before dispatch, so the server cannot have received it.
 *  False means unknown: read the record before saying what happened. */
export const requestNotSent = (error: unknown) => error instanceof Error && 'notSent' in error && error.notSent === true;

/** One initiating session and deadline for token, headers and body decoding. */
export async function fetchOwnedApi(path: string, options: OwnedApiContext & { method?: string; body?: object; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Pick<Response, 'ok' | 'status' | 'json'> & { headers?: Pick<Headers, 'get'>; timeToHeadersMs?: number }> {
  const owner = options.owner ?? captureMessagingOwnerRequest();
  const controller = new AbortController();
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  const current = () => {
    if (!owner?.isCurrent() || options.isCurrent?.() === false || options.signal?.aborted || controller.signal.aborted || Date.now() >= deadline) {
      controller.abort();
      throw new Error('This request ended. Reopen the item and try again.');
    }
  };
  async function bounded<T>(work: () => Promise<T>): Promise<T> {
    current();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectCancelled: (reason: Error) => void = () => {};
    const cancel = () => { controller.abort(); rejectCancelled(new Error('Request cancelled.')); };
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectCancelled = reject;
        options.signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => { controller.abort(); reject(new Error('Request timed out. Try again.')); }, Math.max(1, deadline - Date.now()));
      });
      const result = await Promise.race([cancelled, work()]);
      current();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }
  }
  const { endpoint, token } = await (async () => {
    current();
    const endpoint = ownedApiEndpoint(path);
    const token = await bounded(() => messagingOwnerToken(owner!));
    if (!token) throw new Error('Sign in again to continue.');
    return { endpoint, token };
  })().catch((error: unknown) => { throw Object.assign(error instanceof Error ? error : new Error('Request failed.'), { notSent: true }); });
  // The deadline also covers session preparation. The network sample starts
  // at dispatch and ends when fetch returns, before decoding the response.
  const dispatchedAt = Date.now();
  const response = await bounded(() => fetch(endpoint.href, {
    method: options.method ?? 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal,
    headers: { ...options.headers, Authorization: `Bearer ${token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }));
  // React Native's URL constructor appends '/' when parsing an absolute URL
  // without a query. Re-parsing response.url rejects successful responses when
  // that implementation is installed. Compare the transport's final URL directly
  // with the exact URL we sent; a changed destination still fails closed.
  const timeToHeadersMs = Date.now() - dispatchedAt;
  if (response.redirected || response.url && response.url !== endpoint.href) throw new Error('API request redirected.');
  return { ok: response.ok, status: response.status, headers: response.headers, timeToHeadersMs, json: () => bounded(() => response.json()) };
}
