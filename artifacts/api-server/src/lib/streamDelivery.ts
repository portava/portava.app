/** Each snapshot is authorized after it forms. Events arriving during a
 * decision belong to the next snapshot, even for the same connection. */
export type StreamVerdict = "ok" | "refused" | "unanswered" | "expired";

export function streamDelivery(options: {
  check: () => Promise<StreamVerdict>;
  closed: () => boolean;
  write: (wire: string) => void;
  end: (reason: Exclude<StreamVerdict, "ok">) => void;
  bufferedBytes: () => number;
}) {
  type Entry = { wire: string; finish: (ok: boolean) => void };
  // A timestamp replay may contain 200 metadata frames. Count the batch
  // under review, arrivals during that review and Node's socket queue.
  const limit = 512 * 1024;
  let bytes = 0;
  let pending: Entry[] = [];
  let checking: Entry[] = [];
  let busy = false;
  let stopped = false;

  function cancel() {
    stopped = true;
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
        if (options.closed()) return cancel();
        checking = pending;
        pending = [];
        const verdict = await options.check();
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

  function enqueue(wire: string): Promise<boolean> {
    if (stopped || options.closed()) return Promise.resolve(false);
    bytes += Buffer.byteLength(wire);
    if (bytes + options.bufferedBytes() > limit) {
      stop("unanswered");
      return Promise.resolve(false);
    }
    const result = new Promise<boolean>(finish => pending.push({ wire, finish }));
    if (!busy) {
      busy = true;
      queueMicrotask(() => { void drain(); });
    }
    return result;
  }
  return { enqueue, cancel };
}
