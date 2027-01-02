import { deleteSecure, getSecure, setSecure } from "../../lib/secureStore.ts";

/** The receipt of the last backup application, so its result can still be
 * checked after the panel, the screen or the app was left. */
export interface LastFiling { token: string; party: number }

/** A receipt that can never be verified must not stay for good. */
const KEPT_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** One slot per account: another account on this phone never reads it. */
const slot = (owner: string) => "portava.roam_last_filing." + owner.replace(/[^A-Za-z0-9._-]/g, "_");

// Serialize each slot's read and delete with writes, including expiry cleanup.
// Queue entries carry only completion signals and are dropped when idle.
const pending = new Map<string, Promise<void>>();

async function inOrder<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const key = slot(owner);
  const result = (pending.get(key) ?? Promise.resolve()).then(work);
  const done = result.then(() => {}, () => {});
  pending.set(key, done);
  try { return await result; }
  finally { if (pending.get(key) === done) pending.delete(key); }
}

export function rememberFiling(owner: string, { token, party }: LastFiling): Promise<void> {
  return inOrder(owner, async () => {
    try { await setSecure(slot(owner), JSON.stringify({ owner, token, party, at: Date.now() })); }
    catch { /* Storage availability never determines the outcome of the application. */ }
  });
}

export function forgetFiling(owner: string, token: string): Promise<void> {
  return inOrder(owner, async () => {
    if ((await readStored(owner))?.token === token) await deleteSecure(slot(owner)).catch(() => {});
  });
}

export function readFiling(owner: string): Promise<LastFiling | null> {
  return inOrder(owner, () => readStored(owner));
}

async function readStored(owner: string): Promise<LastFiling | null> {
  try {
    const saved = JSON.parse((await getSecure(slot(owner))) ?? "null");
    if (!saved || saved.owner !== owner || typeof saved.token !== "string" || !saved.token ||
        !Number.isSafeInteger(saved.party) || saved.party < 1) return null;
    if (!(Date.now() - saved.at < KEPT_FOR_MS)) {
      await deleteSecure(slot(owner));
      return null;
    }
    return { token: saved.token, party: saved.party };
  } catch {
    return null;
  }
}
