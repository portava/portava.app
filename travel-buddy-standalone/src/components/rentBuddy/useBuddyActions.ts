import { useState, useSyncExternalStore } from 'react';
import { router } from 'expo-router';
import { notDone } from '../../lib/notDone.ts';
import { onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { saveBuddy, unsaveBuddy, type BuddyProfile } from '../../services/rentABuddy.ts';

export const openBuddy = (id: string) => router.push(`/(rent-a-buddy)/buddy/${id}` as any);
export const bookBuddy = (id: string) => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: id } });

/** What can be done with a Buddy wherever they are shown: the same as on BuddyCard. */
export function useBuddyActions(buddy: BuddyProfile) {
  const viewer = useSyncExternalStore(onDiscoveryScopeChange, currentAccountKey);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const toggleSaved = async () => {
    if (saving) return;
    setSaving(true);
    const next = !saved;
    setSaved(next);
    const res = next ? await saveBuddy(buddy.id) : await unsaveBuddy(buddy.id);
    if (!res.ok) { setSaved(!next); notDone(next ? 'save this buddy' : 'remove this buddy', res.error); }
    setSaving(false);
  };

  return {
    viewer, saved, toggleSaved,
    /** Nobody can book themselves. */
    mine: viewer === `u:${buddy.userId}`,
    open: () => openBuddy(buddy.id),
    book: () => bookBuddy(buddy.id),
  };
}
