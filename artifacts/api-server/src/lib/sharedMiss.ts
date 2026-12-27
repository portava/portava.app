/**
 * sharedMiss — callers that miss the same memory at the same moment wait for
 * the ONE read already in flight, instead of each making their own (PERF-005).
 *
 * NO ANSWER PASSES THROUGH HERE. A waiter only waits; it then looks in the
 * memory again, exactly as a caller arriving later would. So a read that
 * failed, threw, or was overtaken by an invalidation, none of which is ever
 * remembered, leaves the waiter to make its own read and reach its own failure
 * branch. One caller's error can never become another caller's answer.
 *
 * THE WAIT IS BOUNDED. A read that hangs costs a waiter SHARED_MISS_WAIT_MS at
 * most; the waiter then reads for itself, and nobody after it waits for that
 * read. One entry is held per read in flight.
 */

/** Longest a caller waits for somebody else's read before making its own. */
export const SHARED_MISS_WAIT_MS = 250;

export class SharedMisses {
  readonly #inFlight = new Map<string, Promise<void>>();

  /** Null when nobody is reading `key`. Otherwise resolves, never rejects, once that read has settled or the wait is over. */
  wait(key: string): Promise<void> | null {
    const read = this.#inFlight.get(key);
    if (!read) return null;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => { this.#forget(key, read); resolve(); }, SHARED_MISS_WAIT_MS);
      void read.then(() => { clearTimeout(timer); resolve(); });
    });
  }

  /**
   * Make the read others may wait for. `readAndRemember` must STORE a good
   * answer before it settles: waiters look for it as soon as it does.
   */
  async lead<T>(key: string, readAndRemember: () => Promise<T>): Promise<T> {
    let settle!: () => void;
    const read = new Promise<void>((resolve) => { settle = resolve; });
    this.#inFlight.set(key, read);
    try {
      return await readAndRemember();
    } finally {
      this.#forget(key, read);
      settle();
    }
  }

  /** Test-only: how many reads are being waited for. */
  get size(): number { return this.#inFlight.size; }

  /** Drop this read, unless a later one has taken its place. */
  #forget(key: string, read: Promise<void>): void {
    if (this.#inFlight.get(key) === read) this.#inFlight.delete(key);
  }
}
