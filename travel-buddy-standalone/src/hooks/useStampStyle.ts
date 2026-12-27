import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useAccountKey } from './useAccountKey.ts';
import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import { cleanDistrict, readStyle, savedFront, type SavedFront, type StampStyle } from '../lib/cityStamps/personal.ts';
import type { PassportStamp } from '../types/models.ts';

// Loading the transport starts the auth observer. Only the open editor needs it.
function stampTransport(): typeof import('../services/stampStyleSync.ts') {
  return require('../services/stampStyleSync.ts');
}

interface Snapshot {
  front: SavedFront | null;
  legacy: StampStyle | null;
  status: 'loading' | 'ready' | 'saving';
}
const pending: Snapshot = { front: null, legacy: null, status: 'loading' };
interface Entry {
  state: Snapshot;
  listeners: Set<() => void>;
}
const entries = new Map<string, Entry>();
// Only persisted user_stamps IDs can be read or edited through the account API.
const awardId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publish(entry: Entry, state: Snapshot) {
  entry.state = state;
  for (const notify of entry.listeners) notify();
}

function latest(a: SavedFront | null, b: SavedFront | null) {
  return (b?.styleVersion ?? -1) > (a?.styleVersion ?? -1) ? b : a;
}

// One subscription per visible award. Only account receipts are eligible
// for sharing. V1 styles stay private until the traveler chooses to save.
function subscribe(key: string, notify: () => void) {
  let entry = entries.get(key);
  if (!entry) {
    const fresh: Entry = { state: pending, listeners: new Set() };
    entry = fresh;
    entries.set(key, fresh);
    AsyncStorage.getItem(key).then(value => {
      const receipt = value ? savedFront(JSON.parse(value)) : null;
      const front = latest(fresh.state.front, receipt);
      publish(fresh, { front, status: 'ready', legacy: !front?.styleVersion ? readStyle(value) : null });
    }).catch(() => publish(fresh, { ...fresh.state, status: 'ready' }));
  }
  entry.listeners.add(notify);
  return () => {
    entry.listeners.delete(notify);
    if (!entry.listeners.size && entry.state.status !== 'saving') entries.delete(key);
  };
}

function merge(entry: Entry, front: SavedFront | null) {
  if (!front || latest(entry.state.front, front) === entry.state.front) return;
  publish(entry, { ...entry.state, front, legacy: front.styleVersion ? null : entry.state.legacy });
}

export function decorate(stamp: PassportStamp, style: StampStyle): PassportStamp {
  return { ...stamp, personalStyle: style, universalArtworkUrl: undefined, chipArtwork: undefined };
}

export function useStampStyle(stamp: PassportStamp, isOwner = false, detail = false) {
  const account = useAccountKey();
  const id = stamp.id;
  const key = isOwner && account?.startsWith('u:') && id && awardId.test(id) && cityDesign(stamp)
    ? `rumazi:stamp-style:v1:${encodeURIComponent(account)}:${encodeURIComponent(id)}` : '';
  const listen = useCallback((notify: () => void) => key ? subscribe(key, notify) : () => {}, [key]);
  const snapshot = useCallback(() => entries.get(key)?.state ?? pending, [key]);
  const state = useSyncExternalStore(listen, snapshot);
  const server = savedFront(stamp);
  const acknowledged = latest(server, state.front);
  const version = acknowledged?.styleVersion ?? 0;
  const active = acknowledged ? acknowledged.personalStyle : stamp.personalStyle ?? null;
  const legacy = !version && !active ? state.legacy : null;
  const style = active ?? legacy;

  useLayoutEffect(() => {
    const entry = entries.get(key);
    if (entry) merge(entry, savedFront(stamp));
  }, [key, stamp.styleVersion, stamp.personalStyle, state.status]);

  useEffect(() => {
    if (!key || !detail || !account) return;
    let alive = true;
    async function refresh() {
      const front = await stampTransport().refreshStampStyle(account!, id).catch(() => null);
      const entry = entries.get(key);
      if (alive && entry && currentAccountKey() === account) merge(entry, front);
    }
    void refresh();
    const sub = AppState.addEventListener('change', phase => { if (phase === 'active') void refresh(); });
    return () => { alive = false; sub.remove(); };
  }, [account, id, key, detail]);

  async function save(value: StampStyle | null, expected: number) {
    const entry = entries.get(key);
    if (!entry || !account || currentAccountKey() !== account || entry.state.status !== 'ready') return 'failed';
    if ((entry.state.front?.styleVersion ?? version) !== expected) return 'conflict';
    const next = value ? { ...value, district: cleanDistrict(value.district) } : null;
    publish(entry, { ...entry.state, status: 'saving' });
    try {
      const result = await stampTransport().syncStampStyle(account, id, next, expected);
      if (currentAccountKey() !== account || result.status === 'failed') return 'failed';
      merge(entry, result.front);
      const confirmed = entry.state.front!;
      // Persistence here is just a cache. A cache failure cannot undo a
      // confirmed remote write. A reset also replaces the old private copy.
      await AsyncStorage.setItem(key, JSON.stringify(confirmed)).catch(() => {});
      return confirmed.styleVersion === result.front.styleVersion ? result.status : 'conflict';
    } catch { return 'failed'; }
    finally {
      publish(entry, { ...entry.state, status: 'ready' });
      if (!entry.listeners.size) entries.delete(key);
    }
  }

  const sharedStamp = active ? decorate(stamp, active) : stamp.personalStyle ? { ...stamp, personalStyle: null } : stamp;
  return { key, status: state.status, save, version, style, legacy: !!legacy, sharedStamp,
    stamp: legacy ? decorate(stamp, legacy) : sharedStamp };
}
