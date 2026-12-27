import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useSyncExternalStore } from 'react';
import { useAccountKey } from './useAccountKey.ts';
import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import { cleanDistrict, readStyle, type StampStyle } from '../lib/cityStamps/personal.ts';
import type { PassportStamp } from '../types/models.ts';

interface Snapshot {
  style: StampStyle | null;
  status: 'loading' | 'ready' | 'saving' | 'error';
}
const pending: Snapshot = { style: null, status: 'loading' };
interface Entry {
  state: Snapshot;
  listeners: Set<() => void>;
}
const entries = new Map<string, Entry>();

function publish(entry: Entry, state: Snapshot) {
  entry.state = state;
  for (const notify of entry.listeners) notify();
}

// One load per visible award, shared by the grid, passport rail and editor.
// A late response can update only the exact subscription that requested it.
function subscribe(key: string, notify: () => void) {
  let entry = entries.get(key);
  if (!entry) {
    const fresh: Entry = { state: pending, listeners: new Set() };
    entry = fresh;
    entries.set(key, fresh);
    AsyncStorage.getItem(key).then(value => {
      publish(fresh, { style: readStyle(value), status: 'ready' });
    }).catch(() => publish(fresh, { style: null, status: 'error' }));
  }
  entry.listeners.add(notify);
  return () => {
    entry.listeners.delete(notify);
    if (!entry.listeners.size && entry.state.status !== 'saving') entries.delete(key);
  };
}

export function decorate(stamp: PassportStamp, style: StampStyle): PassportStamp {
  // A custom print replaces the catalog image only on the owner's device.
  return { ...stamp, personalStyle: style, universalArtworkUrl: undefined, chipArtwork: undefined };
}

export function useStampStyle(stamp: PassportStamp, isOwner = false) {
  const account = useAccountKey();
  const key = isOwner && account?.startsWith('u:') && stamp.id && cityDesign(stamp)
    ? `rumazi:stamp-style:v1:${encodeURIComponent(account)}:${encodeURIComponent(stamp.id)}` : '';
  const listen = useCallback((notify: () => void) => key ? subscribe(key, notify) : () => {}, [key]);
  const snapshot = useCallback(() => entries.get(key)?.state ?? pending, [key]);
  const { style, status } = useSyncExternalStore(listen, snapshot);

  async function save(value: StampStyle | null) {
    const entry = entries.get(key);
    if (!entry || currentAccountKey() !== account || entry.state.status !== 'ready') return false;
    const previous = entry.state;
    const next = value ? { ...value, district: cleanDistrict(value.district) } : null;
    publish(entry, { ...previous, status: 'saving' });
    try {
      if (next) await AsyncStorage.setItem(key, JSON.stringify(next));
      else await AsyncStorage.removeItem(key);
      publish(entry, { style: next, status: 'ready' });
      return currentAccountKey() === account;
    } catch {
      publish(entry, previous);
      return false;
    } finally {
      if (!entry.listeners.size) entries.delete(key);
    }
  }

  return { key, status, save, style, stamp: style ? decorate(stamp, style) : stamp };
}
