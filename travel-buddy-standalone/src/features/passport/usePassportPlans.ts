/**
 * usePassportPlans — data hook for the Plans surface (spec §16).
 *
 * Reads the ONE Passport projection (GET /api/passport/:userId/projection). The
 * server has ALREADY applied per-plan visibility (§16 / TABLE 24: "Plans:
 * private/followers by default") and returns only the plans this viewer may see
 * plus the server-projected action flags (§30). This hook never re-derives that
 * policy — it renders what the projection returns.
 *
 * When viewing ANOTHER passport it also loads the VIEWER's own plans (self
 * projection) so it can compute Trip overlap ("You'll both be in Bangkok Sep
 * 14–17", §16). Overlap is computed on the CLIENT from the two permitted plan
 * lists — nothing extra is fetched or exposed. The "Connect for {city}" action
 * is gated on the server flag `capabilities.actions.can_make_plan`.
 *
 * `computeTripOverlap` and `formatTripDateRange` are pure and exported for
 * direct unit/component testing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPassportProjection,
  type PassportProjectionView,
  type PassportProjectionIdentity,
  type PlanProjection,
} from '../../services/passportProjection.ts';
import { updateTrip } from '../../services/trips.ts';
import type { TripVisibility } from '../../types/models.ts'; import { formatDateRange, tr } from '../../i18n/index.ts';

// ── Days of the calendar, without a time zone ─────────────────────────────────

interface Ymd {
  y: number;
  m: number;
  d: number;
}

/** Parse the `YYYY-MM-DD` prefix of an ISO date, or null. */
function parseYmd(s: string | null): Ymd | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** `YYYY-MM-DD` day key (lexicographically comparable), or null. */
function dayKey(s: string | null): string | null {
  const m = parseYmd(s);
  return m ? `${m.y.toString().padStart(4, '0')}-${m.m.toString().padStart(2, '0')}-${m.d.toString().padStart(2, '0')}` : null;
}

/** Human date range: "Sep 14–17" / "Sep 28 – Oct 2" / single day. */
export function formatTripDateRange(startISO: string | null, endISO: string | null): string {
  const a = parseYmd(startISO);
  const b = parseYmd(endISO) ?? a;
  if (!a || !b) return '';
  const [from, to] = [a, b].map((day) => Date.UTC(day.y, day.m - 1, day.d));
  // The year is said only when the trip runs into another one.
  const year = a.y === b.y ? undefined : 'numeric';
  return formatDateRange(from, to, { month: 'short', day: 'numeric', year, timeZone: 'UTC' });
}

function normCity(s: string | null): string {
  return typeof s === 'string' ? s.trim().toLowerCase() : '';
}

/** A computed overlap between the viewer's plans and the owner's plans. */
export interface TripOverlap {
  city: string;
  country: string | null;
  /** Intersection window (null when either side hid exact dates). */
  startDate: string | null;
  endDate: string | null;
  /** e.g. "You'll both be in Bangkok Sep 14–17", or "You both have a trip to Bangkok" when no common day is known. */
  label: string;
  /** The owner's trip id for this overlap. */
  tripId: string;
}

/**
 * Compute Trip overlap between the viewer's own plans and the owner's plans.
 * Matches by (coarse) city; when both sides expose dates, reports the
 * intersecting window. Pure — no I/O.
 */
export function computeTripOverlap(myPlans: PlanProjection[], theirPlans: PlanProjection[]): TripOverlap[] {
  const out: TripOverlap[] = [];
  const met = new Set<string>(), undated = new Map<string, number>(); // cities with a common day that is known; where the card of a city without one stands

  for (const tp of theirPlans) {
    const key = normCity(tp.destinationCity);
    if (!key || met.has(key)) continue;
    const mine = myPlans.filter((mp) => normCity(mp.destinationCity) === key);
    if (mine.length === 0) continue;
    let start: string | null = null;
    let end: string | null = null;
    for (const mp of mine) {
      const sa = dayKey(tp.startDate);
      const ea = dayKey(tp.endDate);
      const sb = dayKey(mp.startDate);
      const eb = dayKey(mp.endDate);
      if (sa && ea && sb && eb) {
        const s = sa > sb ? sa : sb;
        const e = ea < eb ? ea : eb;
        if (s <= e) {
          start = s;
          end = e;
          break;
        }
      }
    }

    const dateStr = start ? formatTripDateRange(start, end) : '';
    const card: TripOverlap = {
      city: tp.destinationCity as string,
      country: tp.destinationCountry,
      startDate: start,
      endDate: end,
      label: dateStr ? tr('passport.youllBothBeInOn', { destinationCity: tp.destinationCity ?? '', dates: dateStr }) : tr('passport.youBothHaveTripTo', { destinationCity: tp.destinationCity ?? '' }), // without the dates, or on other days, nobody knows that they meet
      tripId: tp.tripId,
    };
    const at = undated.get(key); // one card for a city: a trip on which they meet stands before one without known days
    if (start) { met.add(key); if (at === undefined) out.push(card); else out[at] = card; } else if (at === undefined) { undated.set(key, out.length); out.push(card); }
  }
  return out;
}

export interface PlansViewModel {
  loading: boolean;
  error: string | null;
  /** True when the projection resolved to the owner's own (self) context. */
  isSelf: boolean;
  identity: PassportProjectionIdentity | null;
  plans: PlanProjection[];
  overlaps: TripOverlap[];
  /** Server-projected (§30): whether this viewer may start a plan with the owner. */
  canMakePlan: boolean;
  restricted: boolean;
}

export interface UsePassportPlansResult extends PlansViewModel {
  reload: () => void;
  /** Owner-only: change one plan's visibility (optimistic; reverts on failure). */
  updatePlanVisibility: (tripId: string, visibility: TripVisibility) => Promise<void>;
  /** Non-null after a failed visibility write. */
  mutationError: string | null;
}

const EMPTY: PlansViewModel = {
  loading: true,
  error: null,
  isSelf: false,
  identity: null,
  plans: [],
  overlaps: [],
  canMakePlan: false,
  restricted: false,
};

export interface UsePassportPlansArgs {
  /** The passport being viewed (UUID/@handle). null ⇒ the viewer's own plans. */
  targetUserId: string | null;
  /** The signed-in viewer's id (for self detection + overlap). */
  viewerUserId: string | null;
}

export function usePassportPlans({ targetUserId, viewerUserId }: UsePassportPlansArgs): UsePassportPlansResult {
  const [vm, setVm] = useState<PlansViewModel>(EMPTY);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const plansRef = useRef<PlanProjection[]>([]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    const ownerId = targetUserId ?? viewerUserId;
    setVm((s) => ({ ...s, loading: true, error: null }));

    if (!ownerId) {
      setVm({ ...EMPTY, loading: false, error: tr('passport.notSignedIn') });
      return () => {
        alive = false;
      };
    }

    (async () => {
      const res = await getPassportProjection(ownerId);
      if (!alive) return;
      if (!res.ok) {
        setVm({ ...EMPTY, loading: false, error: res.message });
        return;
      }
      const proj: PassportProjectionView = res.data;
      const isSelf = proj.viewerContext === 'self';

      let overlaps: TripOverlap[] = [];
      if (!isSelf && viewerUserId) {
        const mine = await getPassportProjection(viewerUserId);
        if (!alive) return;
        if (mine.ok) overlaps = computeTripOverlap(mine.data.upcomingPlans, proj.upcomingPlans);
      }

      plansRef.current = proj.upcomingPlans;
      setVm({
        loading: false,
        error: null,
        isSelf,
        identity: proj.identity,
        plans: proj.upcomingPlans,
        overlaps,
        canMakePlan: proj.actions.can_make_plan,
        restricted: proj.restricted,
      });
    })().catch(() => {
      if (alive) setVm({ ...EMPTY, loading: false, error: tr('passport.failedToLoadPlans') });
    });

    return () => {
      alive = false;
    };
  }, [targetUserId, viewerUserId, tick]);

  const updatePlanVisibility = useCallback(async (tripId: string, visibility: TripVisibility) => {
    setMutationError(null);
    const prev = plansRef.current;
    const next = prev.map((p) => (p.tripId === tripId ? { ...p, visibility } : p));
    plansRef.current = next;
    setVm((s) => ({ ...s, plans: next }));

    // Persist. updateTrip() returns null on an ok:false response, but a NETWORK
    // failure (offline) THROWS from fetch rather than returning null — so BOTH a
    // null result and a thrown error must revert the optimistic change and
    // surface the error (mirrors TravelIdentityScreen.applyState, which handles
    // the ok:false and the thrown-error cases alike). Catching here also means
    // this async writer never rejects, so the fire-and-forget caller
    // (PlansScreen's VisibilityControl onPress) can't leak an unhandled
    // rejection while the control still shows the un-saved value.
    let ok = false;
    try {
      ok = (await updateTrip(tripId, { visibility })) !== null;
    } catch {
      ok = false;
    }
    if (!ok) {
      // Revert on failure (null result OR thrown network error).
      plansRef.current = prev;
      setVm((s) => ({ ...s, plans: prev }));
      setMutationError(tr('passport.couldNotUpdateVisibility'));
    }
  }, []);

  return { ...vm, reload, updatePlanVisibility, mutationError };
}
