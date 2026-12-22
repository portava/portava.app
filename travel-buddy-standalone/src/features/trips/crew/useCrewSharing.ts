import { useCallback, useEffect, useRef, useState } from 'react';
import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import {
  getCrewPreferences, getActiveLiveShares, stopLiveShare, enableGhostMode, disableGhostMode, updateCrewPreferences,
  type CrewPreferences, type ActiveLiveShare,
} from './tripCrewLocation.ts';

export function useCrewSharing(tripId: string) {
  const [prefs, setPrefs] = useState<CrewPreferences | null>(null);
  const [own, setOwn] = useState<ActiveLiveShare[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [warning, setWarning] = useState('');
  const current = useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  const reads = useRef(0); const settled = useRef(0); // the last read that began before a settings change ended
  const writing = useRef(false);
  const stopPending = useRef(false);

  const reload = useCallback(() => {
    const owner = current.current;
    if (!owner?.isCurrent()) { setLoading(false); return; }
    const id = ++reads.current;
    const valid = () => id === reads.current && owner.isCurrent();
    setLoading(true);
    const settings = getCrewPreferences(tripId).then(result => {
      if (valid() && !writing.current && id > settled.current) setPrefs(result.ok && typeof result.data?.ghostModeEnabled === 'boolean'
        && ['hidden','city_only','neighborhood','nearby','arrived_only'].includes(result.data.defaultVisibility) ? result.data : null);
    });
    const sessions = getActiveLiveShares(tripId).then(result => {
      if (!valid() || stopPending.current) return;
      if (!result.ok || !Array.isArray(result.data?.liveShares)) return setOwn(null);
      setOwn(result.data.liveShares.filter(s => s.userId === owner.ownerId));
    });
    void Promise.allSettled([settings, sessions]).then(() => { if (valid()) setLoading(false); });
  }, [tripId]);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    current.current = owner;
    reload();
    return () => {
      owner?.invalidate();
      current.current = null;
      reads.current++;
      writing.current = stopPending.current = false;
      setOwn(null); setPrefs(null); setSaving(false); setStopping(false); setWarning('');
    };
  }, [reload]));

  useEffect(() => {
    if (!own?.length) return;
    const remaining = Math.min(...own.map(s => Date.parse(s.expiresAt))) - Date.now();
    // The server decides when sharing ends. A fast device clock must neither
    // hide Stop nor trigger an immediate loop of reads for a still-active share.
    const timer = setTimeout(reload, Number.isFinite(remaining)
      ? Math.max(15_000, Math.min(remaining, 2_147_483_647)) : 60_000);
    return () => clearTimeout(timer);
  }, [own, reload]);

  async function save(change: { ghostModeEnabled: boolean } | { defaultVisibility: CrewPreferences['defaultVisibility'] }) {
    const owner = current.current;
    if (!prefs || !owner?.isCurrent() || writing.current || loading) return;
    writing.current = true;
    setSaving(true); setWarning('');
    const result = 'ghostModeEnabled' in change
      ? await (change.ghostModeEnabled ? enableGhostMode(tripId) : disableGhostMode(tripId))
      : await updateCrewPreferences(tripId, change);
    if (!owner.isCurrent()) return;
    writing.current = false; settled.current = reads.current;
    setSaving(false);
    if (result.ok && result.data?.ok === true) setPrefs({ ...prefs, ...change });
    else { setWarning('Could not confirm the change. Check your location settings again.'); reload(); } // it may have been saved
  }

  async function stop() {
    const owner = current.current;
    if (!owner?.isCurrent() || stopPending.current) return;
    stopPending.current = true;
    setStopping(true); setWarning('');
    const result = await stopLiveShare(tripId);
    if (!owner.isCurrent()) return;
    stopPending.current = false;
    setStopping(false);
    if (result.ok && result.data?.ok === true) {
      setOwn([]);
      reload();
    } else setWarning('Could not confirm that sharing stopped. Try again.');
  }

  function started(share: ActiveLiveShare) {
    if (!current.current?.isCurrent()) return;
    setOwn([share]); setWarning('');
    reload();
  }
  return { prefs, own, loading, saving, stopping, warning, save, stop, started, reload };
}
