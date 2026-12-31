/**
 * One request that signs with the current token and does not wait for ever: the sign-in, the request and its answer share
 * one limit, ten seconds as in fetchOwnedApi. React Native on Android sets none at all.
 *
 * When the time is up before the request has left the phone, it never leaves. Such an error answers true to
 * requestNotSent(); after any other error nobody knows whether the server carried the request out. Nor does it leave when
 * another account has signed in while the token was fetched: it would go out in that person's name.
 */
import { requestDeadline } from '../lib/requestDeadline.ts';
import { currentAccountKey } from './observedOwnerSnapshot.ts';
import { RequestNotSentError } from './ownedApiRequest.ts';

const ANSWER_MS = 10_000;

export type AnsweredRequest = Pick<Response, 'ok' | 'status' | 'json'>;

export async function answeredRequest(token: () => Promise<string | null>, url: string, init: RequestInit = {}, limitMs = ANSWER_MS): Promise<AnsweredRequest> {
  const limit = requestDeadline(limitMs), account = currentAccountKey();
  let left = false;
  try {
    const bearer = await limit.wait(token);
    if (account !== undefined && currentAccountKey() !== account) throw new Error('The signed-in account changed.');
    const answer = await limit.wait(() => {
      left = true;
      return fetch(url, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(init.headers as Record<string, string> | undefined ?? {}) },
        signal: limit.signal,
      });
    });
    return { ok: answer.ok, status: answer.status, json: () => limit.wait(() => answer.json()).finally(limit.dispose) };
  } catch (error) {
    limit.dispose();
    throw left ? error : new RequestNotSentError(error instanceof Error ? error.message : 'Request failed.');
  }
}
