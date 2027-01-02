import { requestDeadline } from '../lib/requestDeadline.ts';

/**
 * Which place searches go first. Every category badge costs a search of its own, and the directory
 * behind them answers only a few at a time. Badges asked together can take the places of the page the
 * traveller is looking at. So the badges wait for the page on screen, and then go two at a time.
 */
export const BACKGROUND_READS = 2;

const onScreen = new Set<Promise<void>>();

/** The page on screen starts to load. Call the answer once, when that read is over in any way. */
export function beginVisiblePage(): () => void {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  onScreen.add(settled);
  return () => { onScreen.delete(settled); settle(); };
}

/** Resolves when no page on screen is loading, also when another one began in the meantime. */
export async function visiblePagesSettled(): Promise<void> {
  while (onScreen.size > 0) await Promise.all(onScreen);
}

/** Read each item behind the page on screen, a few at a time, and stop as soon as `wanted` says no. */
export async function readInBackground<T>(
  items: readonly T[], wanted: () => boolean, read: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      await visiblePagesSettled();
      if (next >= items.length || !wanted()) return;
      const item = items[next++];
      try { await read(item); } catch { /* a badge that could not be read stays absent */ }
    }
  }
  await Promise.all(Array.from({ length: BACKGROUND_READS }, worker));
}

type Deadline = ReturnType<typeof requestDeadline>;

// Reserve part of the original deadline for one recovery read. Never retry
// badge requests, later pages, valid empty results or permission failures.
export async function readFirstPage<T>(
  deadline: Deadline, read: (budget: Deadline) => Promise<T>,
  transient: (result: T) => boolean, current: () => boolean,
): Promise<T> {
  const first = requestDeadline(10_000, deadline.signal);
  try {
    const result = await read(first);
    if (!transient(result) || !current()) return result;
  } catch (error) {
    if (!first.signal.aborted || deadline.signal.aborted || !current()) throw error;
  } finally {
    first.dispose();
  }
  return read(deadline);
}
