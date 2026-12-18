import { useCallback, useRef } from 'react';

/**
 * Runs one write at a time. A second tap can arrive before a busy state is drawn, so state alone does not stop it:
 * while a write is on its way another is dropped, and when it ends, however it ends, the next may go.
 */
export function useOneAtATime() {
  const busy = useRef(false);
  return useCallback(async (write: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    try { await write(); } finally { busy.current = false; }
  }, []);
}
