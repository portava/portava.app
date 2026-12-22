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

/** Only local failures before fetch can prove that no request went out. */
export class RequestNotSentError extends Error {}
export const requestNotSent = (error: unknown) => error instanceof RequestNotSentError;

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
  let dispatchedAt: number | undefined;
  let endpoint: URL;
  let response: Response;
  try {
    current();
    endpoint = ownedApiEndpoint(path);
    const token = await bounded(() => messagingOwnerToken(owner!));
    if (!token) throw new Error('Sign in again to continue.');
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
    throw new RequestNotSentError(error instanceof Error ? error.message : 'Request failed.');
  }
  // React Native's URL constructor appends '/' when parsing an absolute URL
  // without a query. Re-parsing response.url rejects successful responses when
  // that implementation is installed. Compare the transport's final URL directly
  // with the exact URL we sent; a changed destination still fails closed.
  const timeToHeadersMs = Date.now() - dispatchedAt!;
  if (response.redirected || response.url && response.url !== endpoint.href) throw new Error('API request redirected.');
  return { ok: response.ok, status: response.status, headers: response.headers, timeToHeadersMs, json: () => bounded(() => response.json()) };
}
