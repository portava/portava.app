import React, { createContext, useContext, useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from 'react';
import type { Availability, Weekday, TimeBlock, TripWindow } from '../types/models.ts';
import {
  getMyAvailability,
  patchMyAvailability,
  patchMyQuickStatus,
  type QuickStatus,
} from '../services/availability.ts';
import { useSession } from './SessionContext.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { askUntilRead } from '../lib/askUntilRead.ts';

interface AvailabilityContextValue {
  availability: Availability;
  /** The server has not answered yet for the account that is signed in. */
  loading: boolean;
  /** It could not be read. `availability` is then empty because nothing is known, not because nothing was set. */
  loadFailed: boolean;
  toggleBlock: (day: Weekday, block: TimeBlock) => void;
  applyWeekly: (days: Partial<Record<Weekday, TimeBlock[]>>) => void;
  clearWeekly: () => void;
  setOpenToMeet: (v: boolean) => void;
  addTripWindow: (w: TripWindow) => void;
  removeTripWindow: (id: string) => void;
  /**
   * Answers whether the server accepted the write (saveError carries why not).
   * The server replaces the whole week, so a week that was never read is not sent.
   */
  save: () => Promise<boolean>;
  /** Re-fetch availability from the backend — call on screen focus to stay fresh. */
  refresh: () => Promise<void>;
  saveError: string | null;
  saving: boolean;
  quickStatus: QuickStatus | null;
  quickStatusExpiresAt: string | null;
  /** Answers whether the server accepted the status. */
  setQuickStatus: (status: QuickStatus) => Promise<boolean>;
}

const AvailabilityContext = createContext<AvailabilityContextValue | null>(null);

/**
 * The pre-load value. Availability is user data: until the server has answered
 * we know nothing, and "nothing" must render as nothing.
 *
 * This used to seed from `mockAvailability` (src/__fixtures__/events.ts, a
 * fixture whose own header says "not live user data — do not use as primary
 * data source in authenticated flows"). Because this provider is mounted
 * app-wide in app/_layout.tsx, that seed was live for every viewer: anyone
 * signed out, or signed in but before the mount fetch resolved, saw a stranger's
 * fabricated week (Fri/Sat/Sun evening+late) and `openToMeet: true` — which
 * app/availability.tsx renders as "Open to meet — shown on your Passport."
 *
 * It was also writable: `save()` PATCHes whatever is in state, so a user who
 * toggled anything before the fetch landed would persist the fixture's blocks
 * onto their real account.
 *
 * EMPTY is the fail-closed value in both directions — nothing shown, nothing
 * claimed on the user's behalf.
 */
const EMPTY: Availability = { weekly: { days: {} }, trips: [], openToMeet: false };

export function AvailabilityProvider({ children }: { children: React.ReactNode }) {
  const { configured, isAuthed, userId } = useSession();
  // Whose week this is. Null: nobody is signed in, or there is no server behind the app.
  const account = configured && isAuthed ? userId : null;
  const [shownFor, setShownFor] = useState(account);
  const [availability, setAvailability] = useState<Availability>(EMPTY);
  const [known, setKnown] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [quickStatus, setQuickStatusState] = useState<QuickStatus | null>(null);
  const [quickStatusExpiresAt, setQuickStatusExpiresAt] = useState<string | null>(null);

  // Tracks the last value confirmed by the server so save() can roll back to it
  // on failure rather than to the current (already-toggled) optimistic value.
  // Seeded from EMPTY, not a fixture: before the server confirms anything the
  // last confirmed value is "not open to meet", so a failed save rolls back to
  // fail-closed rather than to a fabricated `true`.
  const confirmedOpenToMeet = useRef<boolean>(EMPTY.openToMeet);

  // The next person to sign in on this phone must not see the week of the one
  // before, and must not save it as their own.
  if (shownFor !== account) {
    setShownFor(account);
    setAvailability(EMPTY);
    setKnown(false);
    setLoadFailed(false);
    setSaving(false);
    setSaveError(null);
    setQuickStatusState(null);
    setQuickStatusExpiresAt(null);
  }

  // What an answer is compared with when it arrives: the account that is signed
  // in, whether its week was ever read, the newest read, and how often the
  // person changed or saved something here.
  const now = useRef({ account, known: false, read: 0, change: 0 });
  useLayoutEffect(() => {
    now.current = { account, known: false, read: now.current.read + 1, change: 0 };
    confirmedOpenToMeet.current = EMPTY.openToMeet;
  }, [account]);

  const toggleBlock = useCallback((day: Weekday, block: TimeBlock) => {
    now.current.change += 1;
    setAvailability((prev) => {
      const days = { ...(prev.weekly?.days ?? {}) };
      const cur = new Set(days[day] ?? []);
      if (cur.has(block)) cur.delete(block); else cur.add(block);
      days[day] = Array.from(cur) as TimeBlock[];
      return { ...prev, weekly: { days } };
    });
  }, []);

  const applyWeekly = useCallback((days: Partial<Record<Weekday, TimeBlock[]>>) => {
    now.current.change += 1;
    setAvailability((prev) => ({ ...prev, weekly: { days } }));
  }, []);

  const clearWeekly = useCallback(() => {
    now.current.change += 1;
    setAvailability((prev) => ({ ...prev, weekly: { days: {} } }));
  }, []);

  const setOpenToMeet = useCallback((v: boolean) => {
    now.current.change += 1;
    setAvailability((prev) => ({ ...prev, openToMeet: v }));
  }, []);

  const addTripWindow = useCallback((w: TripWindow) => {
    setAvailability((prev) => ({ ...prev, trips: [w, ...prev.trips.filter((t) => t.id !== w.id)] }));
  }, []);

  const removeTripWindow = useCallback((id: string) => {
    setAvailability((prev) => ({ ...prev, trips: prev.trips.filter((t) => t.id !== id) }));
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (account !== null && !now.current.known) {
      setSaveError('Your saved availability has not been loaded, so nothing was changed.');
      return false;
    }
    now.current.change += 1;
    setSaving(true);
    setSaveError(null);
    // Snapshot the last server-confirmed value so we can roll back to it if
    // the save fails. Using the ref (not the current optimistic state) is
    // critical: by the time save() is called the user has already toggled, so
    // availability.openToMeet already holds the new value — reverting to that
    // would be a no-op. The ref holds the last value the server accepted.
    const snapshotOpenToMeet = confirmedOpenToMeet.current;
    try {
      const res = await patchMyAvailability({
        weeklyDays: availability.weekly?.days,
        openToMeet: availability.openToMeet,
      });
      if (now.current.account !== account) return false;
      if (!res.ok) {
        setSaveError(errorCopy(res.message, 'Save failed'));
        // Revert in-memory state to the server-confirmed value so the chip stays honest.
        setAvailability((prev) => ({ ...prev, openToMeet: snapshotOpenToMeet }));
        return false;
      }
      // Save succeeded — advance the confirmed baseline. A read that began
      // while it was under way may still answer with the week before it.
      now.current.change += 1;
      confirmedOpenToMeet.current = availability.openToMeet;
      return true;
    } finally {
      if (now.current.account === account) setSaving(false);
    }
  }, [account, availability]);

  const setQuickStatus = useCallback(async (status: QuickStatus): Promise<boolean> => {
    const res = await patchMyQuickStatus(status);
    if (now.current.account !== account) return false;
    if (res.ok && res.data) {
      now.current.change += 1;
      setQuickStatusState(res.data.status as QuickStatus);
      setQuickStatusExpiresAt(res.data.expiresAt);
      return true;
    }
    return false;
  }, [account]);

  /** Read it from the server. Until that worked, what is shown stays: "loading" or "could not be loaded". */
  const load = useCallback(async () => {
    if (account === null) return;
    const read = (now.current.read += 1);
    const change = now.current.change;

    const res = await getMyAvailability().catch(() => null);
    const at = now.current;
    // A newer read is under way, or somebody else is signed in by now.
    if (at.account !== account || at.read !== read) return;
    // Something was changed or saved here meanwhile: that is newer than this answer.
    if (at.known && at.change !== change) return;
    if (!res?.ok) { setLoadFailed(!at.known); return; }
    at.known = true;
    setKnown(true); setLoadFailed(false);
    if (!res.data) return;
    const d = res.data;
    setAvailability({
      weekly: { days: d.weeklyDays as Partial<Record<Weekday, TimeBlock[]>> },
      trips: [],
      openToMeet: d.openToMeet,
    });
    confirmedOpenToMeet.current = d.openToMeet;
    setQuickStatusState((d.quickStatus?.status ?? null) as QuickStatus | null);
    setQuickStatusExpiresAt(d.quickStatus?.expiresAt ?? null);
  }, [account]); /** At a page's opening, or its Retry. */ const refresh = useCallback(() => { setLoadFailed(false); return load(); }, [load]);
  // At sign-in. City Pulse goes by it and never asks, so after a start without a server it is read again here.
  useEffect(() => (account === null ? undefined : askUntilRead(async () => { if (!now.current.known) await load(); return now.current.known; })), [account, load]);

  const loading = account !== null && !known && !loadFailed;
  const value = useMemo(
    () => ({
      availability, loading, loadFailed, toggleBlock, applyWeekly, clearWeekly, setOpenToMeet,
      addTripWindow, removeTripWindow, save, refresh, saveError, saving,
      quickStatus, quickStatusExpiresAt, setQuickStatus,
    }),
    [availability, loading, loadFailed, toggleBlock, applyWeekly, clearWeekly, setOpenToMeet,
     addTripWindow, removeTripWindow, save, refresh, saveError, saving,
     quickStatus, quickStatusExpiresAt, setQuickStatus],
  );

  return <AvailabilityContext.Provider value={value}>{children}</AvailabilityContext.Provider>;
}

/**
 * Read + edit availability. With no provider above it this returns an inert,
 * read-only store seeded from EMPTY — a missing provider must render as "no
 * availability known", never as a fixture's week.
 */
export function useAvailabilityStore(): AvailabilityContextValue {
  const ctx = useContext(AvailabilityContext);
  if (!ctx) {
    return {
      availability: EMPTY, loading: false, loadFailed: false,
      toggleBlock: () => {}, applyWeekly: () => {}, clearWeekly: () => {},
      setOpenToMeet: () => {}, addTripWindow: () => {}, removeTripWindow: () => {},
      save: async () => false, refresh: async () => {}, saveError: null, saving: false,
      quickStatus: null, quickStatusExpiresAt: null, setQuickStatus: async () => false,
    };
  }
  return ctx;
}
