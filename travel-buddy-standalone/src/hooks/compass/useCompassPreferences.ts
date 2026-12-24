/**
 * Reads and saves the signed-in person's Compass preferences.
 *
 * `prefs` stays null until they were read. Only what was changed is sent: one
 * switch, or one entry in or out of a list.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  fetchCompassPreferences,
  patchCompassPreferences,
  putCompassBoostVisibility,
  type CompassListKey,
  type CompassPreferences,
  type CompassPreferencesPatch,
} from '../../services/compass.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';

interface UseCompassPreferencesResult {
  prefs:   CompassPreferences | null;
  loading: boolean;
  saving:  boolean;
  /** Resolves to false when the change was not confirmed. */
  update:  (patch: CompassPreferencesPatch) => Promise<boolean>;
  reload:  () => void;
  /** Reads again without a spinner, for a change that was made on another screen. */
  refresh: () => void;
}

const SWITCHES = ['notification_preferences', 'visibility_sub_controls'] as const;

/** What is stored after `patch`, as the server puts it together. */
export function withPatch(prefs: CompassPreferences, { list_changes, ...patch }: CompassPreferencesPatch): CompassPreferences {
  const next: CompassPreferences = { ...prefs, ...patch };
  for (const key of SWITCHES) if (patch[key]) next[key] = { ...prefs[key], ...patch[key] };
  for (const [key, { add = [], remove = [] } = {}] of Object.entries(list_changes ?? {})) {
    const list = key as CompassListKey;
    next[list] = [...(next[list] ?? []).filter((one) => !remove.includes(one) && !add.includes(one)), ...add];
  }
  return next;
}

/** One instance per account: the caller mounts a new one when the account changes. */
export function useCompassPreferences(): UseCompassPreferencesResult {
  const [owner] = useState(captureMessagingOwnerRequest);
  const [prefs, setPrefs]     = useState<CompassPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);
  const stored = useRef<CompassPreferences>({});
  const newest = useRef(0);
  const queue  = useRef<Promise<unknown>>(Promise.resolve());

  const reload = useCallback(async () => {
    setLoading(true);
    const r = owner ? await fetchCompassPreferences(owner) : null;
    if (r?.ok && r.data) {
      stored.current = r.data;
      setPrefs(r.data);
    }
    setLoading(false);
  }, [owner]);

  useEffect(() => { void reload(); }, [reload]);

  const refresh = useCallback(async () => {
    // A save on its way would be read as it was before.
    await queue.current;
    const at = newest.current;
    const r = owner ? await fetchCompassPreferences(owner) : null;
    // A tap that came meanwhile has its own answer.
    if (!r?.ok || !r.data || at !== newest.current) return;
    stored.current = r.data;
    setPrefs(r.data);
  }, [owner]);

  const update = useCallback(async (patch: CompassPreferencesPatch): Promise<boolean> => {
    if (!owner) return false;
    const mine = ++newest.current;
    setSaving(true);
    setPrefs((prev) => withPatch(prev ?? {}, patch));
    // One save after the other: the last tap has to arrive last.
    const save = queue.current.then(async () => {
      // The visibility switch is stored once, where the ranking reads it, and has its own request.
      const { boost_visibility_enabled: boost, ...rest } = patch;
      if (boost === undefined || (await putCompassBoostVisibility(boost, owner)).ok) {
        const r = Object.keys(rest).length > 0 ? await patchCompassPreferences(rest, owner) : { ok: true, data: undefined };
        if (r.ok) {
          // Without a read-back the server answers with only what was sent.
          stored.current = withPatch(withPatch(stored.current, patch), r.data ?? {});
          return true;
        }
      }
      const now = await fetchCompassPreferences(owner);
      if (now.ok && now.data) stored.current = now.data;
      return false;
    }).catch(() => false);
    queue.current = save;
    const confirmed = await save;
    if (mine === newest.current) {
      setPrefs(stored.current);
      setSaving(false);
    }
    return confirmed;
  }, [owner]);

  return { prefs, loading, saving, update, reload, refresh };
}
