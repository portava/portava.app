import type { apiShutdown } from "./apiShutdown.js";

type Drain = Pick<typeof apiShutdown, "signal" | "job">;

/** Beta does not start the general reminder or award scheduler. One pass at a time.
 * The controller tracks admitted work until it settles, even if the timer is cancelled. */
export function scheduleInvitationRecovery(run: () => Promise<number>, drain: Drain) {
  if (drain.signal.aborted) return;
  let running = false;
  const tick = () => {
    if (running || drain.signal.aborted) return;
    drain.job(async () => {
      running = true;
      try { await run(); } finally { running = false; }
    });
  };
  const hourly = setInterval(tick, 60 * 60 * 1000);
  hourly.unref();
  drain.signal.addEventListener("abort", () => clearInterval(hourly), { once: true });
  tick();
}
