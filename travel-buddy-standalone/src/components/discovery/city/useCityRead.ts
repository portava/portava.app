import { useEffect, useRef, useState } from 'react';
import { useReturns } from '../../../hooks/useRefreshOnReturn.ts';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../../services/discoveryViewerScope.ts';

export interface CityRead<T> { status: 'loading' | 'ready' | 'failed'; data: T | null; again: () => void }

/**
 * One read of one section of the city page. `read` answers null when the server gave no usable answer, and that is only
 * this section's loss. It reads again after a pull (`refreshKey`), after a return to the page, after a block, a mute or
 * another account, and after `again`.
 */
export function useCityRead<T>(read: (signal: AbortSignal) => Promise<T | null>, refreshKey: number, carriesPosition = false): CityRead<T> {
  const [answer, setAnswer] = useState<Omit<CityRead<T>, 'again'>>({ status: 'loading', data: null });
  const [tries, setTries] = useState(0);
  const returns = useReturns(carriesPosition);
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  useEffect(() => {
    let last = currentDiscoveryScope();
    return onDiscoveryScopeChange(() => {
      const was = last;
      last = currentDiscoveryScope();
      if (was.viewer === undefined) return; // learned who is looking: nothing here was anybody else's
      if (was.viewer !== last.viewer) setAnswer({ status: 'loading', data: null });
      setTries(count => count + 1);
    });
  }, []);
  useEffect(() => {
    const asking = new AbortController();
    // What was read before stays until the answer is here, and goes when there is none: it may be over, closed, or from
    // somebody who was blocked meanwhile.
    const told = (data: T | null) => {
      if (!asking.signal.aborted) setAnswer({ status: data !== null ? 'ready' : 'failed', data });
    };
    setAnswer(last => (last.data !== null ? last : { status: 'loading', data: null }));
    latest.current(asking.signal).then(told, () => told(null));
    return () => asking.abort();
  }, [refreshKey, tries, returns]);
  return { ...answer, again: () => setTries(count => count + 1) };
}
