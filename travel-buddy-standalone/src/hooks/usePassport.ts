/**
 * usePassport — loads the owner's full passport data.
 * Calls GET /api/me/profile + GET /api/me/passport/postcards + GET /api/stamps/me
 * + GET /api/me/passport/memories + GET /api/me/passport/suggestions in parallel.
 *
 * Stamps: a SINGLE paginated pipeline (GET /api/stamps/me) feeds every stamp
 * consumer on the passport screen — the Stamps grid (v2 shape with artwork),
 * the stamp-collection preview and full view (legacy shape via toLegacyStamp),
 * and the Destinations grouping. This replaces the old dual pipeline where
 * usePassport paged /api/me/passport/stamps while StampsTab separately paged
 * /api/stamps/me, downloading the same stamps twice.
 *
 * Falls back to mock data if backend is not configured.
 */
import { useState, useEffect, useCallback, useRef, type MutableRefObject } from 'react';
import type { OwnProfile, PassportPostcard, PassportStamp } from '../types/models.ts';
import type { PassportMemory, PassportStampNew } from '../services/passportStamps.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSession } from '../context/SessionContext.tsx';
import { useSnapshotCache } from './useSnapshotCache.ts'; import { recordScreen } from '../lib/perf/deviceTiming.ts';
import { _clearSnapshot } from './snapshotCacheUtils.ts';
import { getMyProfile, getMyPassportPostcards } from '../services/profile.ts';
import { getMyPassportMemories, getMyPassportSuggestions, getMyPassportStamps } from '../services/passportStamps.ts';
import { toLegacyStamp } from '../services/passportStampMappers.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { mockPassport } from '../data/passport.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { inTime, staysOpen, unanswered } from '../services/ownPassportAsk.ts';

/**
 * QA round 2, bug 8 — cross-screen profile staleness signal.
 *
 * Saving the identity editor DID persist the new bio (reopening the editor showed
 * it), but the passport header kept the old one because the focus refetch in
 * app/(tabs)/passport.tsx is suppressed while the data is younger than
 * FEED_FOCUS_TTL_MS (5 minutes) — a deliberate anti-scroll-jump guard.
 *
 * There is no query cache to invalidate here (@tanstack/react-query is listed in
 * package.json but has no non-test importer; all state is useState inside bespoke
 * hooks), so this follows the pub/sub convention the codebase already uses for
 * exactly this problem: src/lib/commentCountStore.ts.
 */
let profileStaleAt = 0;

/** Call after any write that changes what the passport header renders. */
export function markProfileStale(): void {
  profileStaleAt = Date.now();
}

/** True when a stale mark landed after the given load timestamp. */
export function isProfileStaleSince(loadedAt: number): boolean {
  return profileStaleAt > loadedAt;
}

export interface PassportState {
  profile: OwnProfile | null;
  postcards: PassportPostcard[];
  /** Legacy-shaped stamps derived from stampsNew (single fetch pipeline). */
  stamps: PassportStamp[];
  /** v2 stamps (with definitions/artwork) — the canonical fetched list. */
  stampsNew: PassportStampNew[];
  memories: PassportMemory[];
  /**
   * §28.11. TRUE when the Memories read FAILED, so the empty `memories` above
   * is "we could not find out", not "you have no Memories".
   *
   * Without this the two are the same value and the screen has no way to tell
   * a person that their own history could not be loaded — which is the worst
   * lie this app can tell, because it is about them.
   */
  memoriesUnreadable: boolean; postcardsUnreadable: boolean; // the same for Postcards: a failed read, shown as "didn't load"
  suggestions: PassportMemory[];
  loading: boolean;
  sectionLoading: { postcards: boolean; stamps: boolean; memories: boolean };
  /** Set when the Passport cannot be shown: nothing was read for this account, or the server said no. */
  error: string | null;
  /** What is here was read for this account, and a later read of it, or of a part of it, was not answered: it may be old. */
  notRefreshed: boolean;
  /** True while the server is being asked, also when that shows nowhere else. */
  reading: boolean;
  /** Server-reported total stamp count — the pagination sentinel. */
  stampsTotal: number;
  /** True while a next-page stamps fetch is in flight. */
  loadingMoreStamps: boolean;
  stampsError?: 'initial' | 'more' | null;
  /** Fetch the next page of stamps (no-op when all loaded or already fetching). */
  loadMoreStamps: () => void;
  /** Replace one stamp in the shared list (e.g. after a visibility change). */
  updateStamp: (updated: PassportStampNew) => void;
  reload: () => void;
  /** Ref stamped with Date.now() only after a successful fetch. Stays 0 until
   *  the first successful load. Screens use this for focus-TTL guards so that
   *  a failed reload does NOT silence subsequent retry attempts. */
  lastLoadedAt: MutableRefObject<number>;
}

/** Shape stored in the AsyncStorage snapshot for stale-while-revalidate. */
type PassportSnapshot = {
  profile: OwnProfile;
  postcards: PassportPostcard[];
  /** v2 stamps — legacy shape is derived on apply. */
  stamps: PassportStampNew[];
  memories: PassportMemory[];
};

type Part = 'postcards' | 'stamps' | 'memories';
const NO_PART = { postcards: false, stamps: false, memories: false };
const EVERY_PART = { postcards: true, stamps: true, memories: true };

export function usePassport(): PassportState {
  const { userId } = useSession();
  const [sectionLoading, setSectionLoading] = useState(EVERY_PART);
  const [profile, setProfile] = useState<OwnProfile | null>(null);
  const [postcards, setPostcards] = useState<PassportPostcard[]>([]);
  const [stamps, setStamps] = useState<PassportStamp[]>([]);
  const [stampsNew, setStampsNew] = useState<PassportStampNew[]>([]);
  const [memories, setMemories] = useState<PassportMemory[]>([]);
  const [memoriesUnreadable, setMemoriesUnreadable] = useState(false); const [postcardsUnreadable, setPostcardsUnreadable] = useState(false);
  const [suggestions, setSuggestions] = useState<PassportMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message: string; refused: boolean } | null>(null);
  // Parts that stay from an earlier read because reading them again failed.
  const [behind, setBehind] = useState(NO_PART); const [reading, setReading] = useState(true);
  // Parts that were read for this account, now or in the saved copy. Only these can stay.
  const readParts = useRef({ ...NO_PART });
  // Parts whose last reading failed and left nothing. When the saved copy fills one of them, that is what it is: old.
  const missedParts = useRef({ ...NO_PART });
  const [stampsTotal, setStampsTotal] = useState(0);
  const [loadingMoreStamps, setLoadingMoreStamps] = useState(false);
  // Refs mirror stamps/total so loadMoreStamps has no stale closures and can
  // guard against concurrent fetches.
  const stampsRef = useRef<PassportStampNew[]>([]);
  const stampsTotalRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const [stampsError, setStampsError] = useState<PassportState['stampsError']>(null);
  // Only a successful first page establishes an offset for this generation.
  const stampPage = useRef<symbol | null>(null);
  const [tick, setTick] = useState(0); const openedAt = useRef(Date.now());
  // Ref tracks whether we already have data — always current, no stale closure.
  const hasDataRef = useRef(false);
  if (profile !== null) hasDataRef.current = true;
  // Ref tracks whether a previous fetch attempt ended in an error.
  // Once set, subsequent reload()s do NOT show the full-screen loading spinner —
  // the error-branch PassportContent stays mounted so useFocusEffect cannot
  // trigger an unmount→mount→focus cycle that would create an infinite loop.
  const hadErrorRef = useRef(false);
  // Stamped with Date.now() only after a successful profile fetch so focus-TTL
  // guards can't be silenced by a failed reload.
  const lastLoadedAt = useRef(0);

  // Another account, or none: everything of the last one goes before anything is drawn again.
  const [owner, setOwner] = useState(userId);
  if (owner !== userId) {
    setOwner(userId);
    setProfile(null); setFailure(null); setLoading(true); setSectionLoading(EVERY_PART); setBehind(NO_PART);
    setPostcards([]); setPostcardsUnreadable(false); setMemories([]); setMemoriesUnreadable(false); setSuggestions([]);
    setStamps([]); setStampsNew([]); setStampsTotal(0); setStampsError(null); setLoadingMoreStamps(false);
    stampsRef.current = []; stampsTotalRef.current = 0; stampPage.current = null; loadingMoreRef.current = false;
    readParts.current = { ...NO_PART }; missedParts.current = { ...NO_PART }; hasDataRef.current = false; hadErrorRef.current = false; lastLoadedAt.current = 0;
  }

  const reload = useCallback(() => {
    stampPage.current = null;
    setTick((t) => t + 1);
  }, []);

  /** Single place the stamp list is written — keeps the v2 list, the derived
   *  legacy list, and the pagination ref in lockstep. */
  const applyStamps = useCallback((list: PassportStampNew[]) => {
    stampsRef.current = list;
    setStampsNew(list);
    setStamps(list.map(toLegacyStamp));
  }, []);

  const updateStamp = useCallback((updated: PassportStampNew) => {
    applyStamps(stampsRef.current.map((s) => (s.id === updated.id ? updated : s)));
  }, [applyStamps]);

  const loadMoreStamps = useCallback(() => {
    const page = stampPage.current;
    if (!page || loadingMoreRef.current) return;
    const offset = stampsRef.current.length;
    if (offset >= stampsTotalRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMoreStamps(true);
    setStampsError(null);
    inTime(() => getMyPassportStamps({ offset }))
      .then((res) => {
        if (stampPage.current !== page) return;
        if (!res.ok) {
          setStampsError('more');
          return;
        }
        // The offset can overlap after an insertion. Keep any local edits on
        // rows that were already loaded, including a newly private stamp.
        const seen = new Set(stampsRef.current.map(stamp => stamp.id));
        const added = res.data.filter(stamp => {
          if (seen.has(stamp.id)) return false;
          seen.add(stamp.id);
          return true;
        });
        if (!added.length && (res.total ?? offset) > offset) {
          setStampsError('more');
          return;
        }
        if (added.length) applyStamps([...stampsRef.current, ...added]);
        const total = Math.max(stampsRef.current.length, res.total ?? 0);
        stampsTotalRef.current = total;
        setStampsTotal(total);
      })
      .catch(() => { if (stampPage.current === page) setStampsError('more'); })
      .finally(() => {
        if (stampPage.current !== page) return;
        loadingMoreRef.current = false;
        setLoadingMoreStamps(false);
      });
  }, [applyStamps]);

  // Stale-while-revalidate: pre-populate from AsyncStorage so the passport
  // content paints immediately on second+ opens before the network resolves.
  // Key bumped to passport-v2 when the snapshot's stamps switched to the v2
  // shape — old `passport` snapshots (legacy-shaped stamps) are ignored.
  const { snapshot: passportSnapshot, save: savePassportSnapshot } = useSnapshotCache<PassportSnapshot>('passport-v2');

  // One-time cleanup: delete the orphaned legacy `passport` snapshot for the
  // current user. It is never read anymore (key bumped to passport-v2) and
  // would otherwise sit in AsyncStorage forever (up to 128 KB per user).
  useEffect(() => {
    if (!userId) return;
    _clearSnapshot(AsyncStorage, 'passport', userId);
  }, [userId]);

  // Apply snapshot data the first time it arrives from AsyncStorage.
  // Skipped once real data has loaded (hasDataRef.current = true).
  useEffect(() => {
    if (!passportSnapshot || hasDataRef.current || failure?.refused) return;
    setProfile(passportSnapshot.profile);
    // The saved copy can come after a part of the first read: what was read stays, and what was not read is in the copy.
    const read = readParts.current;
    if (!read.postcards) { setPostcards(passportSnapshot.postcards); setPostcardsUnreadable(false); }
    if (!read.stamps) {
      applyStamps(passportSnapshot.stamps);
      stampsTotalRef.current = passportSnapshot.stamps.length;
      setStampsTotal(passportSnapshot.stamps.length); setStampsError(null);
    }
    if (!read.memories) { setMemories(passportSnapshot.memories); setMemoriesUnreadable(false); }
    readParts.current = { ...EVERY_PART };
    setBehind({ ...missedParts.current }); missedParts.current = { ...NO_PART };
    setSectionLoading({ postcards: false, stamps: false, memories: false });
    setLoading(false); recordScreen('Passport', 'cold', 'saved', openedAt.current);
  }, [passportSnapshot]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    stampPage.current = null;
    loadingMoreRef.current = false;
    setLoadingMoreStamps(false);
    setStampsError(null);
    if (!stampsRef.current.length) setSectionLoading(s => ({ ...s, stamps: true }));
    // Only show the full-screen spinner on the very first load attempt.
    // Subsequent reloads (focus events) and retries after an error refresh
    // silently in the background — PassportContent stays mounted throughout.
    // A failure stands until the server has answered, so that asking again does not look like being signed out.
    if (!hasDataRef.current && !hadErrorRef.current) setLoading(true);
    setReading(true);

    if (!isSupabaseConfigured) {
      // No backend: return mock data so UI still works.
      const mock = mockPassport;
      const mockProfile: OwnProfile = {
        id: mock.user.id,
        handle: mock.user.handle,
        name: mock.user.name,
        displayName: mock.user.name,
        username: mock.user.handle,
        bio: mock.user.bio ?? null,
        avatarUrl: mock.user.avatarUrl,
        homeCity: mock.user.homeCity,
        homeCountry: mock.user.homeCountry,
        currentCity: mock.user.currentCity ?? null,
        travelStyle: mock.user.travelStyle,
        interests: mock.user.interests,
        verified: mock.user.verified,
        verificationStatus: mock.user.verified ? 'verified' : 'unverified',
        verifiedAt: mock.user.verified ? '2026-06-01T00:00:00Z' : null,
        openToMeet: mock.user.openToMeet,
        isPrivate: mock.user.isPrivate,
        passportVisibility: 'public',
        coverPhotoUrl: null,
        usernameUpdatedAt: null,
        createdAt: '2024-05-01T00:00:00Z',
        spokenLanguages: [],
        defaultLanguage: null,
        travelStyles: [],
        travelPace: null,
        budgetStyle: null,
        travelGroupStyle: [],
        lookingFor: [],
        comfortLevel: null,
        availabilityTags: [],
        planningStyle: null,
        publicSocialLinks: {},
        preferredLanguage: null,
        dateOfBirth: null,
        dobVerified: false,
        // Mock-only: no backend available. Real score is computed server-side.
        trustScore: mock.user.verified ? 65 : 20,
        trustLabel: mock.user.verified ? 'Community Member' : 'New Explorer',
        verificationLevel: mock.user.verified ? 'trusted_traveler' : 'none',
        idVerifiedAt: mock.user.verified ? '2026-06-01T00:00:00Z' : null,
        selfieVerifiedAt: mock.user.verified ? '2026-06-01T00:00:00Z' : null,
        homeCountryVerifiedAt: mock.user.verified ? '2026-06-01T00:00:00Z' : null,
        safetyFlagsCount: 0,
        followersCount: 420,
        followingCount: 180,
        tripCount: 78,
        hostVerifiedAt: null,
        buddyVerifiedAt: null,
      };
      setTimeout(() => {
        if (alive) {
          setProfile(mockProfile);
          setPostcards([]);
          // Mock stamps are legacy-shaped; there is no v2 mock data.
          setStamps(mock.stamps ?? []);
          setStampsNew([]);
          stampsRef.current = [];
          stampsTotalRef.current = 0;
          setStampsTotal((mock.stamps ?? []).length);
          setMemories([]);
          setSuggestions([]);
          setSectionLoading({ postcards: false, stamps: false, memories: false });
          lastLoadedAt.current = Date.now();
          setLoading(false); setReading(false);
        }
      }, 0);
      return () => { alive = false; };
    }

    let refused = false; const stayed = new Set<Part>();
    const empty: Record<Part, () => void> = {
      postcards: () => { setPostcards([]); setPostcardsUnreadable(true); },
      memories: () => { setMemories([]); setMemoriesUnreadable(true); },
      stamps: () => { applyStamps([]); stampsTotalRef.current = 0; setStampsTotal(0); setStampsError('initial'); stampPage.current = null; },
    };
    /** A part that failed stays when it was read before; without that, or after a no, it is one that did not load. */
    const settle = (part: Part, ok: boolean) => {
      const stays = !ok && !refused && readParts.current[part];
      readParts.current[part] = ok || stays; missedParts.current[part] = !ok && !stays;
      setBehind((b) => (b[part] === stays ? b : { ...b, [part]: stays }));
      if (stays) stayed.add(part); else stayed.delete(part);
      if (!ok && !stays) empty[part]();
      setSectionLoading((s) => ({ ...s, [part]: false }));
    };

    // The profile controls the first paint. Slow sections and recommendations
    // must not hold the whole page behind a spinner.
    const profileRead = getMyProfile().catch((): Awaited<ReturnType<typeof getMyProfile>> => ({ ok: false, data: null, message: 'Failed to load passport' })).then((pRes) => {
      if (!alive) return pRes;
      if (pRes.ok && pRes.data) {
        hadErrorRef.current = false;
        lastLoadedAt.current = Date.now();
        setProfile(pRes.data as OwnProfile); setFailure(null);
      } else {
        hadErrorRef.current = true;
        refused = !unanswered(pRes);
        // Only a good answer takes a no back. Without that the connection could be cut to see the Passport again.
        const message = errorCopy(pRes.message, 'Could not load profile');
        setFailure((last) => ({ message, refused: refused || !!last?.refused }));
        // After a no, nothing is kept that this reading did not bring, nor the saved copy: it would open the Passport again without a connection.
        if (refused) { for (const part of [...stayed]) settle(part, false); if (userId) _clearSnapshot(AsyncStorage, 'passport-v2', userId); }
      }
      setLoading(false);
      return pRes;
    });
    const postcardsRead = getMyPassportPostcards().catch(() => ({ ok: false, data: null })).then((pcRes) => {
      if (!alive) return pcRes;
      if (pcRes.ok) { setPostcards(pcRes.data ?? []); setPostcardsUnreadable(false); }
      settle('postcards', pcRes.ok);
      return pcRes;
    });
    const stampsRead = inTime(() => getMyPassportStamps()).catch(() => ({ ok: false, data: null })).then((stRes) => {
      if (!alive) return stRes;
      // Stamps that stay are paged on from where they end.
      stampPage.current = Symbol();
      if (stRes.ok) {
        const firstPage = stRes.data ?? [];
        applyStamps(firstPage);
        const total = 'total' in stRes && typeof stRes.total === 'number' ? stRes.total : firstPage.length;
        stampsTotalRef.current = total;
        setStampsTotal(total);
      }
      settle('stamps', stRes.ok);
      return stRes;
    });
    const memoriesRead = inTime(() => getMyPassportMemories()).catch(() => ({ ok: false, data: null })).then((memRes) => {
      if (!alive) return memRes;
      if (memRes.ok) { setMemories(memRes.data ?? []); setMemoriesUnreadable(false); }
      settle('memories', memRes.ok);
      return memRes;
    });
    void inTime(() => getMyPassportSuggestions()).then((sugRes) => {
      if (alive && sugRes.ok) setSuggestions(sugRes.data);
    }).catch(() => { /* An extra: those that were read stay, and without any there is nothing to suggest. */ });

    Promise.all([profileRead, postcardsRead, stampsRead, memoriesRead]).then(([pRes, pcRes, stRes, memRes]) => {
      if (!alive) return;
      setReading(false);
      // Persist snapshot for stale-while-revalidate on next open.
      //
      // §28.11: ONLY when every section it stores was actually read. A failed
      // section read used to be written into this snapshot as an empty array,
      // and the snapshot is applied on the next open before any network call —
      // so one failed request erased the owner's own Memories (or postcards, or
      // stamps) from their own Passport for the snapshot's whole TTL, from a
      // lookup that never happened. A genuinely empty section is still stored:
      // the distinction here is read-and-empty versus not-read.
      const everySectionRead = pcRes.ok && stRes.ok && memRes.ok;
      if (pRes.ok && pRes.data && everySectionRead) {
        savePassportSnapshot({
          profile: pRes.data as OwnProfile,
          postcards: pcRes.data ?? [],
          stamps: stRes.data ?? [],
          memories: memRes.data ?? [],
        });
      }
    }).catch(() => {
      if (!alive) return;
      // Snapshot persistence is best-effort; the live sections already rendered.
    });

    return () => { alive = false; stampPage.current = null; };
  }, [tick, userId]);

  const stays = staysOpen(profile, userId, failure), error = stays ? null : failure?.message ?? null;
  const notRefreshed = !error && (stays || behind.postcards || behind.stamps || behind.memories);

  return { profile, postcards, postcardsUnreadable, stamps, stampsNew, memories, memoriesUnreadable, suggestions, loading, sectionLoading, error, notRefreshed, reading, stampsTotal, loadingMoreStamps, stampsError, loadMoreStamps, updateStamp, reload, lastLoadedAt };
}
