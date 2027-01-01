import { useCallback, useEffect, useRef, useState } from 'react';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { describeGateRefusal, isGateRefusal, type GateRefusal } from '../../services/rentABuddyGates.ts';
import { listBuddies, searchBuddies, type BuddyCategory, type BuddyProfile } from '../../services/rentABuddy.ts';

/** Whole rows of the wall: 1 + 2 + 2 + 2 + 2 + 1 + 2. */
export const PEOPLE_PER_PAGE = 12;

export interface People {
  buddies: BuddyProfile[];
  /** As the server counted them, not how many are on the page. */
  total: number;
  state: 'idle' | 'loading' | 'ready' | 'unread' | 'refused';
  refusal: GateRefusal | null;
  /** There are more, and whether they are on the way or could not be read. */
  more: 'none' | 'some' | 'loading' | 'unread';
}

const NOBODY: People = { buddies: [], total: 0, state: 'idle', refusal: null, more: 'none' };

/**
 * All the Buddies of a city, page by page. An empty `city` is every city: the public list, which needs none.
 * `null` reads nothing.
 */
export function usePeople(city: string | null, category: BuddyCategory | undefined) {
  const [people, setPeople] = useState<People>(NOBODY);
  // Ignore a late response for the previous city or service.
  const generation = useRef(0);
  const page = useRef(0);

  const read = useCallback(async (next: number) => {
    if (city === null) return;
    const mine = ++generation.current;
    setPeople(old => (next === 1 ? { ...NOBODY, state: 'loading' } : { ...old, more: 'loading' }));
    let res: Awaited<ReturnType<typeof listBuddies>>;
    try {
      const wanted = { ...(category ? { category } : {}), page: next, perPage: PEOPLE_PER_PAGE };
      res = city ? await searchBuddies({ city, ...wanted }) : await listBuddies(wanted);
    } catch {
      res = { ok: false, error: 'network_error', transportFailed: true }; // a rejected promise must not leave the page waiting
    }
    if (mine !== generation.current) return;
    if (!res.ok) {
      const refused = isGateRefusal(res.error);
      setPeople(old => (next > 1 ? { ...old, more: 'unread' }
        : refused && !isTemporaryFailure(res) ? { ...NOBODY, state: 'refused', refusal: describeGateRefusal(res.error, (res as { gate?: string }).gate) }
          : { ...NOBODY, state: 'unread' })); // unread is not "none in this city"
      return;
    }
    const { buddies, total } = res.data;
    page.current = next;
    setPeople(old => {
      const before = next === 1 ? [] : old.buddies, known = new Set(before.map(b => b.id));
      const all = [...before, ...buddies.filter(b => !known.has(b.id))];
      // An empty page is the end, whatever the count said: somebody may have been stopped or blocked since.
      return { buddies: all, total: Math.max(total ?? 0, all.length), state: 'ready', refusal: null, more: buddies.length > 0 && next * PEOPLE_PER_PAGE < (total ?? 0) ? 'some' : 'none' };
    });
  }, [city, category]);

  useEffect(() => {
    if (city === null) setPeople(NOBODY); else void read(1);
    return () => { generation.current += 1; };
  }, [city, read]);

  return { ...people, again: () => { void read(1); }, showMore: () => { void read(page.current + 1); } };
}
