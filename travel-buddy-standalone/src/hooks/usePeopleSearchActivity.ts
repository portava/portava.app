import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { SuggestGroup } from '../services/discovery.ts';
import type { InputSuggestion } from '../platform/input-assistance/types/inputSuggestion.ts';

/** People can withdraw from Discovery after an answer was served. */
export function isPeopleSearchType(type?: string): boolean {
  return type === 'user' || type === 'traveler' || type === 'travelers' || type === 'buddy' || type === 'buddies';
}

export function isPeopleSuggestion(row: InputSuggestion): boolean {
  return isPeopleSearchType(row.entityType) || isPeopleSearchType(row.destination?.entityType)
    || (row.action?.type === 'open_entity' && isPeopleSearchType(row.action.entityType));
}

export function withoutPeopleGroups(groups: SuggestGroup[]): SuggestGroup[] {
  if (!groups.some(group => isPeopleSearchType(group.type) || group.items.some(item => isPeopleSearchType(item.type)))) return groups;
  return groups.flatMap(group => {
    if (isPeopleSearchType(group.type)) return [];
    const items = group.items.filter(item => !isPeopleSearchType(item.type));
    return items.length === group.items.length ? [group] : items.length ? [{ ...group, items }] : [];
  });
}

/** Re-read a mounted people-capable query on return or reconnect. The low-rate
 * foreground check also recovers native connections without a network event. */
export function usePeopleSearchActivity(watch: boolean) {
  const [view, setView] = useState({ available: true, generation: 0 });
  useEffect(() => {
    if (!watch) return;
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let online = globalThis.navigator?.onLine !== false;
    function update() { setView(v => ({ ...v, available: foreground && online, generation: v.generation + 1 })); }
    setView(v => v.available === (foreground && online) ? v : { ...v, available: foreground && online, generation: v.generation + 1 });
    const app = AppState.addEventListener('change', state => {
      const next = state === 'active';
      if (foreground !== next) { foreground = next; update(); }
    });
    const connected = () => { online = true; update(); };
    const disconnected = () => { online = false; update(); };
    globalThis.addEventListener?.('online', connected); globalThis.addEventListener?.('offline', disconnected);
    const timer = setInterval(() => {
      if (foreground && online) setView(v => ({ ...v, generation: v.generation + 1 }));
    }, 20_000);
    return () => {
      clearInterval(timer); app.remove();
      globalThis.removeEventListener?.('online', connected); globalThis.removeEventListener?.('offline', disconnected);
    };
  }, [watch]);
  return view;
}
