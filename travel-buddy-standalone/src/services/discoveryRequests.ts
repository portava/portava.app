import { requestDeadline } from '../lib/requestDeadline.ts';

// A visible first page takes priority over badge reads, including during a
// destination change. Native fetch may ignore abort, so release in finally.
const visible = new Set<Promise<void>>();

export function beginVisiblePage() {
  let finish!: () => void;
  const settled = new Promise<void>(resolve => { finish = resolve; });
  visible.add(settled);
  return () => { visible.delete(settled); finish(); };
}

// Two background reads leave room for a tab switch on the three-slot fallback.
export async function readBadges<T>(
  categories: readonly T[], active: () => boolean, read: (category: T) => Promise<void>,
) {
  let next = 0;
  async function worker() {
    while (next < categories.length && active()) {
      if (visible.size) { await Promise.all(visible); continue; }
      const category = categories[next++];
      try { await read(category); } catch { /* A failed badge stays absent. */ }
    }
  }
  await Promise.all([worker(), worker()]);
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
