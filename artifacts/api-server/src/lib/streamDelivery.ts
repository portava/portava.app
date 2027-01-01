/** Each snapshot is authorized after it forms. Events arriving during a
 * decision belong to the next snapshot, even for the same connection.
 * So a connection has one open question at a time, and everything that
 * waits shares the next one. */
export type StreamVerdict = "ok" | "refused" | "unanswered" | "expired";

/** No answer says nothing about the person. What waits is kept, and asked for
 * again this often, before the stream closes. The time in between is random, so
 * that the streams of a whole group do not ask, or come back, together. */
export const ASK_AGAIN = 2;
const AGAIN_MIN_MS = 300;
const AGAIN_MAX_MS = 2_000;
/** Signals alone (typing, read marks) ask at most this often. */
export const SIGNALS_ASK_EVERY_MS = 1_000;

export function streamDelivery(options: {
  check: () => Promise<StreamVerdict>;
  closed: () => boolean;
  write: (wire: string) => void;
  end: (reason: Exclude<StreamVerdict, "ok">) => void;
  bufferedBytes: () => number;
}) {
  type Entry = { wire: string; signal: boolean; finish: (ok: boolean) => void };
  // A timestamp replay may contain 200 metadata frames. Count the batch
  // under review, arrivals during that review and Node's socket queue.
  const limit = 512 * 1024;
  let bytes = 0;
  let pending: Entry[] = [];
  let checking: Entry[] = [];
  let busy = false;
  let stopped = false;
  let askedAt = -Infinity;
  let timer: NodeJS.Timeout | undefined;
  /** Ends the pause now. Only while signals wait for their turn: a pause after a missing answer is never cut short. */
  let hurry: (() => void) | undefined;
  let wake: (() => void) | undefined;

  function pause(ms: number): Promise<void> {
    return new Promise(done => {
      wake = () => { clearTimeout(timer); wake = hurry = undefined; done(); };
      timer = setTimeout(wake, ms);
      timer.unref?.();
    });
  }
  function cancel() {
    stopped = true;
    wake?.();
    for (const item of checking) item.finish(false);
    for (const item of pending) item.finish(false);
    checking = [];
    pending = [];
    bytes = 0;
  }
  function stop(reason: Exclude<StreamVerdict, "ok">) {
    if (stopped) return;
    cancel();
    if (!options.closed()) options.end(reason);
  }

  async function drain() {
    try {
      while (pending.length && !stopped) {
        const early = Math.min(SIGNALS_ASK_EVERY_MS, askedAt + SIGNALS_ASK_EVERY_MS - Date.now());
        if (early > 0 && pending.every(item => item.signal)) {
          const waited = pause(early);
          hurry = wake;
          await waited;
        }
        let verdict: StreamVerdict = "unanswered";
        for (let missed = 0; verdict === "unanswered" && missed <= ASK_AGAIN; missed++) {
          if (missed) await pause(AGAIN_MIN_MS + Math.random() * (AGAIN_MAX_MS - AGAIN_MIN_MS));
          if (stopped || options.closed()) return cancel();
          // What arrived during the pause was there before this question, so it may share the answer.
          checking = checking.concat(pending);
          pending = [];
          askedAt = Date.now();
          verdict = await options.check();
        }
        if (stopped || options.closed()) return cancel();
        if (verdict !== "ok") return stop(verdict);
        for (const item of checking) {
          if (stopped || options.closed()) return cancel();
          options.write(item.wire);
          item.finish(true);
          bytes -= Buffer.byteLength(item.wire);
        }
        checking = [];
      }
    } catch {
      stop("unanswered");
    } finally {
      busy = false;
    }
  }

  /** `signal`: nobody misses it when it comes a moment later. It keeps its place in the order. */
  function enqueue(wire: string, signal = false): Promise<boolean> {
    if (stopped || options.closed()) return Promise.resolve(false);
    bytes += Buffer.byteLength(wire);
    if (bytes + options.bufferedBytes() > limit) {
      stop("unanswered");
      return Promise.resolve(false);
    }
    const result = new Promise<boolean>(finish => pending.push({ wire, signal, finish }));
    if (!signal) hurry?.();
    if (!busy) {
      busy = true;
      queueMicrotask(() => { void drain(); });
    }
    return result;
  }
  return { enqueue, cancel };
}
